import { describe, expect, it } from "vitest";
import { getKeybindings, type Keybindings } from "@earendil-works/pi-tui";
import {
  applyMultiSelectAction,
  decodeMultiSelectKey,
  type MultiSelectItem,
  type MultiSelectState,
} from "../src/multi-select.js";

const ITEMS: MultiSelectItem[] = [
  { id: "model-a", label: "model-a" },
  { id: "model-b", label: "model-b" },
  { id: "model-c", label: "model-c" },
];

// The component receives RAW terminal bytes. Keybindings are matched with
// the same helper Pi's TUI uses (matchesKey), so this mirror of the default
// tui.select.* bindings is only for the reducer-level unit tests.
function matchesFor(data: string): (keybinding: keyof Keybindings) => boolean {
  const kb = getKeybindings();
  return (keybinding: keyof Keybindings) => kb.matches(data, keybinding);
}

function makeState(preselected: string[] = [], cursor = 0): MultiSelectState {
  return { selected: new Set(preselected), cursor, filter: "" };
}

describe("decodeMultiSelectKey (raw terminal input)", () => {
  it("toggles on a plain space byte (non-Kitty terminals)", () => {
    expect(decodeMultiSelectKey(" ", matchesFor(" "))).toEqual({ type: "toggle" });
  });

  it("toggles on the Kitty CSI-u encoding of space (Windows Terminal)", () => {
    expect(decodeMultiSelectKey("\x1b[32u", matchesFor("\x1b[32u"))).toEqual({ type: "toggle" });
  });

  it("maps navigation, confirm, and cancel raw sequences", () => {
    expect(decodeMultiSelectKey("\x1b[A", matchesFor("\x1b[A"))).toEqual({ type: "up" });
    expect(decodeMultiSelectKey("\x1b[B", matchesFor("\x1b[B"))).toEqual({ type: "down" });
    expect(decodeMultiSelectKey("\x1b[5~", matchesFor("\x1b[5~"))).toEqual({ type: "pageUp" });
    expect(decodeMultiSelectKey("\x1b[6~", matchesFor("\x1b[6~"))).toEqual({ type: "pageDown" });
    expect(decodeMultiSelectKey("\r", matchesFor("\r"))).toEqual({ type: "confirm" });
    expect(decodeMultiSelectKey("\x1b", matchesFor("\x1b"))).toEqual({ type: "cancel" });
  });

  it("maps backspace raw bytes", () => {
    expect(decodeMultiSelectKey("\x7f", matchesFor("\x7f"))).toEqual({ type: "backspace" });
    expect(decodeMultiSelectKey("\x08", matchesFor("\x08"))).toEqual({ type: "backspace" });
  });

  it("maps typed characters to filter actions, raw and Kitty-encoded", () => {
    expect(decodeMultiSelectKey("a", matchesFor("a"))).toEqual({ type: "filter", char: "a" });
    expect(decodeMultiSelectKey("\x1b[97u", matchesFor("\x1b[97u"))).toEqual({ type: "filter", char: "a" });
  });

  it("ignores unknown sequences", () => {
    expect(decodeMultiSelectKey("\x1b[Z", matchesFor("\x1b[Z"))).toEqual({ type: "none" });
  });
});

describe("applyMultiSelectAction", () => {
  it("toggles the item under the cursor without moving it", () => {
    const state = makeState();
    applyMultiSelectAction(state, ITEMS, { type: "toggle" });
    expect([...state.selected]).toEqual(["model-a"]);
    expect(state.cursor).toBe(0);
    applyMultiSelectAction(state, ITEMS, { type: "toggle" });
    expect(state.selected.size).toBe(0);
    expect(state.cursor).toBe(0);
  });

  it("moves the cursor and wraps around", () => {
    const state = makeState();
    applyMultiSelectAction(state, ITEMS, { type: "down" });
    expect(state.cursor).toBe(1);
    applyMultiSelectAction(state, ITEMS, { type: "up" });
    expect(state.cursor).toBe(0);
    applyMultiSelectAction(state, ITEMS, { type: "up" });
    expect(state.cursor).toBe(ITEMS.length - 1);
  });

  it("confirms with all selections at once", () => {
    const state = makeState(["model-b", "model-c"]);
    const result = applyMultiSelectAction(state, ITEMS, { type: "confirm" });
    expect(result).toEqual({ kind: "confirm", selected: ["model-b", "model-c"] });
  });

  it("refuses to confirm an empty selection and shows a hint", () => {
    const state = makeState();
    const result = applyMultiSelectAction(state, ITEMS, { type: "confirm" });
    expect(result).toEqual({ kind: "none" });
    expect(state.hint).toMatch(/at least one/);
  });

  it("cancels without changing anything", () => {
    const state = makeState(["model-a"]);
    expect(applyMultiSelectAction(state, ITEMS, { type: "cancel" })).toEqual({ kind: "cancel" });
    expect([...state.selected]).toEqual(["model-a"]);
  });

  it("filters the list with typed characters and backspace", () => {
    const state = makeState();
    applyMultiSelectAction(state, ITEMS, { type: "filter", char: "b" });
    expect(state.filter).toBe("b");
    applyMultiSelectAction(state, ITEMS, { type: "backspace" });
    expect(state.filter).toBe("");
  });
});
