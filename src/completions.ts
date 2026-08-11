import type { AutocompleteItem } from "@earendil-works/pi-tui";
import type { CustomProviderBinding } from "./types.js";

export const SUBCOMMANDS: Array<{ value: string; description: string }> = [
  { value: "add", description: "Add a new custom provider" },
  { value: "list", description: "List configured custom providers" },
  { value: "refresh", description: "Re-fetch models for a provider" },
  { value: "edit", description: "Edit an existing provider" },
  { value: "remove", description: "Remove a provider" },
];

const ID_COMPLETION_ACTIONS = new Set(["refresh", "edit", "remove"]);

/**
 * Build tab-completion items for `/custom-provider <args>`.
 *
 * - First argument: subcommand completion; an empty prefix reveals every
 *   subcommand so users can discover the command.
 * - Second argument: configured provider IDs for refresh/edit/remove.
 * - Returns null when nothing applies, so Pi falls back to its built-in
 *   completion instead of showing an empty popup.
 */
export function buildArgumentCompletions(
  prefix: string,
  bindings: readonly Pick<CustomProviderBinding, "providerId" | "logicalName" | "displayName">[],
): AutocompleteItem[] | null {
  const trimmed = prefix.trimStart();
  const [first, ...rest] = trimmed.split(/\s+/);

  if (!trimmed.includes(" ")) {
    const matches = SUBCOMMANDS.filter((subcommand) => subcommand.value.startsWith(first ?? ""));
    return matches.length
      ? matches.map((subcommand) => ({
          value: subcommand.value,
          label: subcommand.value,
          description: subcommand.description,
        }))
      : null;
  }

  if (ID_COMPLETION_ACTIONS.has(first) && rest.length <= 1) {
    const providerPrefix = (rest[0] ?? "").toLowerCase();
    const matches = bindings.filter(
      (binding) =>
        binding.providerId.toLowerCase().startsWith(providerPrefix) ||
        binding.logicalName.toLowerCase().startsWith(providerPrefix),
    );
    return matches.length
      ? matches.map((binding) => ({
          value: binding.providerId,
          label: binding.providerId,
          description: binding.displayName,
        }))
      : null;
  }

  return null;
}

/** Environment variable name for a provider's API key override. */
export function envVarFor(providerName: string): string {
  return `PI_CUSTOM_PROVIDER_KEY_${providerName.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}
