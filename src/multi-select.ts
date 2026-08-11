import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { decodeKittyPrintable, matchesKey, type Keybindings } from "@earendil-works/pi-tui";

export interface MultiSelectItem {
  id: string;
  label: string;
}

export const MAX_VISIBLE = 12;
export const HINT = "Space: toggle  Enter: confirm  Esc: cancel";

export interface MultiSelectState {
  selected: Set<string>;
  cursor: number;
  filter: string;
  hint?: string;
}

export type MultiSelectAction =
  | { type: "up" }
  | { type: "down" }
  | { type: "pageUp" }
  | { type: "pageDown" }
  | { type: "confirm" }
  | { type: "cancel" }
  | { type: "toggle" }
  | { type: "backspace" }
  | { type: "filter"; char: string }
  | { type: "none" };

export type MultiSelectResult =
  | { kind: "confirm"; selected: string[] }
  | { kind: "cancel" }
  | { kind: "none" };

/**
 * Decode one raw terminal key event into a multi-select action.
 *
 * Component handleInput() receives RAW terminal bytes, never parsed key
 * names: space arrives as " " (or "\x1b[32u" when the Kitty keyboard
 * protocol is active in Windows Terminal), enter as "\r", escape as "\x1b",
 * up as "\x1b[A", backspace as "\x7f"/"\x08". Keybindings must be matched
 * with the same helper the rest of Pi's TUI uses.
 */
export function decodeMultiSelectKey(
  data: string,
  matches: (keybinding: keyof Keybindings) => boolean,
): MultiSelectAction {
  if (matches("tui.select.up")) return { type: "up" };
  if (matches("tui.select.down")) return { type: "down" };
  if (matches("tui.select.pageUp")) return { type: "pageUp" };
  if (matches("tui.select.pageDown")) return { type: "pageDown" };
  if (matches("tui.select.confirm")) return { type: "confirm" };
  if (matches("tui.select.cancel")) return { type: "cancel" };
  if (matchesKey(data, "space")) return { type: "toggle" };
  // Some Windows terminals report plain Backspace as \x08 and Windows
  // Terminal maps \x08 to ctrl+backspace; treat both as plain backspace.
  if (matchesKey(data, "backspace") || data === "\x08" || data === "\x7f") return { type: "backspace" };
  // Type-to-filter: plain printable characters arrive raw; Kitty terminals
  // encode them as CSI-u sequences (e.g. "\x1b[97u" for "a") that need decoding.
  const char = decodeKittyPrintable(data) ?? (data.length === 1 ? data : undefined);
  if (char && char !== " ") return { type: "filter", char };
  return { type: "none" };
}

export function filteredItems(filter: string, items: readonly MultiSelectItem[]): MultiSelectItem[] {
  const needle = filter.trim().toLowerCase();
  if (!needle) return [...items];
  return items.filter(
    (item) => item.id.toLowerCase().includes(needle) || item.label.toLowerCase().includes(needle),
  );
}

/** Apply a decoded action to the state. Mutates and returns the outcome. */
export function applyMultiSelectAction(
  state: MultiSelectState,
  items: readonly MultiSelectItem[],
  action: MultiSelectAction,
): MultiSelectResult {
  const list = filteredItems(state.filter, items);
  switch (action.type) {
    case "up":
      if (list.length) state.cursor = state.cursor <= 0 ? list.length - 1 : state.cursor - 1;
      break;
    case "down":
      if (list.length) state.cursor = (state.cursor + 1) % list.length;
      break;
    case "pageUp":
      state.cursor = Math.max(0, state.cursor - MAX_VISIBLE);
      break;
    case "pageDown":
      state.cursor = Math.min(Math.max(0, list.length - 1), state.cursor + MAX_VISIBLE);
      break;
    case "confirm":
      if (state.selected.size === 0) {
        state.hint = "Select at least one model.";
        return { kind: "none" };
      }
      return { kind: "confirm", selected: [...state.selected] };
    case "cancel":
      return { kind: "cancel" };
    case "toggle": {
      const item = list[Math.min(state.cursor, list.length - 1)];
      if (item) state.selected.has(item.id) ? state.selected.delete(item.id) : state.selected.add(item.id);
      break;
    }
    case "backspace":
      state.filter = state.filter.slice(0, -1);
      break;
    case "filter":
      state.filter += action.char;
      break;
    case "none":
      break;
  }
  state.hint = undefined;
  return { kind: "none" };
}

/**
 * Standard multi-select dialog: Space toggles the item under the cursor,
 * Enter confirms all selections at once, Esc cancels, and typing filters
 * the list. Returns the selected item IDs, or undefined when cancelled.
 */
export async function multiSelect(
  ctx: ExtensionCommandContext,
  title: string,
  items: MultiSelectItem[],
  preselected: ReadonlySet<string>,
): Promise<string[] | undefined> {
  return ctx.ui.custom<string[] | undefined>((tui, theme, keybindings, done) => {
    const state: MultiSelectState = {
      selected: new Set(preselected),
      cursor: 0,
      filter: "",
    };

    const component = {
      render(width: number): string[] {
        const list = filteredItems(state.filter, items);
        if (list.length === 0) {
          return [
            theme.bold(title),
            "",
            HINT,
            "",
            theme.fg("warning", `No models match "${state.filter}".`),
          ];
        }
        const cursorIndex = Math.min(state.cursor, list.length - 1);
        const page = Math.floor(cursorIndex / MAX_VISIBLE);
        const start = page * MAX_VISIBLE;
        const end = Math.min(start + MAX_VISIBLE, list.length);
        const lines: string[] = [
          theme.bold(title),
          "",
          `${HINT}  ${state.selected.size} selected` + (state.filter ? `  Filter: ${state.filter}` : ""),
          "",
        ];
        if (state.hint) lines.push(theme.fg("warning", state.hint), "");
        for (let i = start; i < end; i += 1) {
          const item = list[i];
          const mark = state.selected.has(item.id) ? "[x]" : "[ ]";
          const pointer = i === cursorIndex ? ">" : " ";
          const maxLabel = Math.max(1, width - 8);
          const label = item.label.length > maxLabel ? `${item.label.slice(0, maxLabel - 1)}…` : item.label;
          const line = `${pointer} ${mark} ${label}`;
          lines.push(i === cursorIndex ? theme.fg("accent", line) : line);
        }
        if (end < list.length) lines.push(theme.fg("dim", `↓ ${list.length - end} more`));
        return lines;
      },
      invalidate(): void {},
      handleInput(data: string): void {
        const action = decodeMultiSelectKey(data, (keybinding) => keybindings.matches(data, keybinding));
        const result = applyMultiSelectAction(state, items, action);
        if (result.kind === "confirm") {
          done(result.selected);
          return;
        }
        if (result.kind === "cancel") {
          done(undefined);
          return;
        }
        tui.requestRender();
      },
    };
    return component;
  });
}
