import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input } from "@earendil-works/pi-tui";
import { createBinding, normalizeBaseUrl, normalizeProviderName, toProviderConfig } from "./custom-provider.js";
import { ConfigStore } from "./config-store.js";
import { buildArgumentCompletions, envVarFor, SUBCOMMANDS } from "./completions.js";
import { discoverModels } from "./discovery.js";
import { multiSelect } from "./multi-select.js";
import type { CustomProviderApi, CustomProviderBinding, DiscoveredModel, StoredBinding } from "./types.js";

const PROTOCOL_OPTIONS: Array<{ label: string; api: CustomProviderApi }> = [
  { label: "OpenAI Chat Completions", api: "openai-completions" },
  { label: "OpenAI Responses", api: "openai-responses" },
  { label: "Anthropic Messages", api: "anthropic-messages" },
];

const EDIT_MENU = [
  "Edit models",
  "Edit base URL",
  "Update API key",
  "Change protocol",
  "Rename provider",
  "Done",
];

class SecretInput extends Input {
  constructor(
    private readonly title: string,
    private readonly style: (value: string) => string,
  ) {
    super();
  }

  override render(width: number): string[] {
    const value = this.getValue();
    super.setValue("*".repeat(value.length));
    try {
      return [this.style(this.title), ...super.render(width)];
    } finally {
      super.setValue(value);
    }
  }
}

async function promptSecret(
  ctx: ExtensionCommandContext,
  title: string,
  allowEmpty = false,
): Promise<string | undefined> {
  if (ctx.mode === "tui") {
    return ctx.ui.custom<string | undefined>((_tui, theme, _keybindings, done) => {
      const input = new SecretInput(title, (value) => theme.fg("accent", value));
      input.onSubmit = (value) => done(allowEmpty || value.trim() ? value : undefined);
      input.onEscape = () => done(undefined);
      return input;
    });
  }
  // Non-interactive mode: Pi cannot render a masked field. Fall back to a
  // visible input instead of failing, or use PI_CUSTOM_PROVIDER_KEY to skip.
  ctx.ui.notify(
    "Secret input requires Pi's interactive TUI. The API key will be visible while typing. Set PI_CUSTOM_PROVIDER_KEY to skip this prompt.",
    "warning",
  );
  const value = await ctx.ui.input(title);
  if (value === undefined) return undefined;
  return allowEmpty || value.trim() ? value : undefined;
}

async function resolveApiKey(ctx: ExtensionCommandContext, providerName: string): Promise<string | undefined> {
  const providerVar = envVarFor(providerName);
  const fromEnv = process.env[providerVar] ?? process.env.PI_CUSTOM_PROVIDER_KEY;
  if (fromEnv?.trim()) {
    if (ctx.mode !== "tui") {
      ctx.ui.notify(`Using API key from ${process.env[providerVar] ? providerVar : "PI_CUSTOM_PROVIDER_KEY"}.`, "info");
    }
    return fromEnv.trim();
  }
  return promptSecret(ctx, "API Key");
}

function safeMessage(error: unknown, secrets: string[] = []): string {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) if (secret) message = message.replaceAll(secret, "[REDACTED]");
  return message;
}

async function chooseModels(
  ctx: ExtensionCommandContext,
  discovered: DiscoveredModel[],
  preselected?: ReadonlySet<string>,
): Promise<DiscoveredModel[] | undefined> {
  const mode = await ctx.ui.select(`Discovered ${discovered.length} models`, ["Save all", "Select models", "Cancel"]);
  if (mode === "Save all") return discovered;
  if (mode !== "Select models") return undefined;

  const items = discovered.map((model) => ({
    id: model.id,
    label: model.name && model.name !== model.id ? `${model.id} — ${model.name}` : model.id,
  }));
  const selected = await multiSelect(ctx, "Select models", items, preselected ?? new Set());
  if (!selected) return undefined;
  return discovered.filter((model) => selected.includes(model.id));
}

async function pickBinding(
  ctx: ExtensionCommandContext,
  store: ConfigStore,
  requested?: string,
): Promise<StoredBinding | undefined> {
  const bindings = await store.list();
  if (bindings.length === 0) {
    ctx.ui.notify("No custom providers are configured.", "info");
    return undefined;
  }
  if (requested) {
    const matches = bindings.filter(
      (binding) =>
        binding.providerId === requested ||
        binding.logicalName.toLowerCase() === requested.toLowerCase() ||
        binding.displayName.toLowerCase() === requested.toLowerCase(),
    );
    if (matches.length === 1) return matches[0];
    if (matches.length === 0) {
      ctx.ui.notify(`Custom provider not found: ${requested}`, "error");
      return undefined;
    }
  }
  const labels = bindings.map((binding) => `${binding.displayName} (${binding.models.length} models)`);
  const selected = await ctx.ui.select("Custom provider", labels);
  return bindings.find((binding) => selected === `${binding.displayName} (${binding.models.length} models)`);
}

function registerLive(pi: ExtensionAPI, binding: CustomProviderBinding, apiKey: string): void {
  pi.registerProvider(binding.providerId, toProviderConfig(binding, apiKey));
}

async function fetchWithStatus(
  ctx: ExtensionCommandContext,
  input: { api: CustomProviderApi; baseUrl: string; apiKey: string },
): Promise<DiscoveredModel[]> {
  ctx.ui.setStatus("custom-provider", "Fetching models...");
  try {
    return await discoverModels(input);
  } finally {
    ctx.ui.setStatus("custom-provider", undefined);
  }
}

async function addProvider(pi: ExtensionAPI, store: ConfigStore, ctx: ExtensionCommandContext): Promise<void> {
  const enteredName = await ctx.ui.input("Provider name", "Example AI");
  if (enteredName === undefined) return;
  let logicalName: string;
  try {
    logicalName = normalizeProviderName(enteredName);
  } catch (error) {
    ctx.ui.notify(safeMessage(error), "error");
    return;
  }
  const protocolLabel = await ctx.ui.select("Protocol", PROTOCOL_OPTIONS.map((option) => option.label));
  const api = PROTOCOL_OPTIONS.find((option) => option.label === protocolLabel)?.api;
  if (!api) return;
  const enteredBaseUrl = await ctx.ui.input("Base URL", "https://api.example.com/v1");
  if (enteredBaseUrl === undefined) return;
  let baseUrl: string;
  try {
    baseUrl = normalizeBaseUrl(enteredBaseUrl);
  } catch (error) {
    ctx.ui.notify(safeMessage(error), "error");
    return;
  }
  if (baseUrl.startsWith("http://")) {
    const confirmed = await ctx.ui.confirm("Insecure endpoint", "The API key will be sent over unencrypted HTTP. Continue?");
    if (!confirmed) return;
  }

  const prospective = createBinding({ logicalName, api, baseUrl, models: [{ id: "placeholder" }] });
  const existing = (await store.list()).find((binding) => binding.providerId === prospective.providerId);
  if (existing) {
    const confirmed = await ctx.ui.confirm("Update provider", `${existing.displayName} already exists. Replace its endpoint and models?`);
    if (!confirmed) return;
  }
  const apiKey = await resolveApiKey(ctx, logicalName);
  if (!apiKey) return;

  try {
    const discovered = await fetchWithStatus(ctx, { api, baseUrl, apiKey });
    const selected = await chooseModels(ctx, discovered);
    if (!selected) return;
    const binding = createBinding({ logicalName, api, baseUrl, models: selected });
    await store.save(binding, apiKey);
    try {
      registerLive(pi, binding, apiKey);
      ctx.ui.notify(`Saved ${binding.displayName}. Run /model to select a model.`, "info");
    } catch (error) {
      ctx.ui.notify(`Saved ${binding.displayName}, but live registration failed: ${safeMessage(error, [apiKey])}. Run /reload.`, "warning");
    }
  } catch (error) {
    ctx.ui.notify(`Custom provider was not saved: ${safeMessage(error, [apiKey])}`, "error");
  }
}

async function listProviders(store: ConfigStore, ctx: ExtensionCommandContext): Promise<void> {
  try {
    const bindings = await store.list();
    if (bindings.length === 0) {
      ctx.ui.notify("No custom providers are configured.", "info");
      return;
    }
    ctx.ui.notify(
      bindings.map((binding) => `${binding.providerId}\n  ${binding.baseUrl}\n  ${binding.api}; ${binding.models.length} models`).join("\n"),
      "info",
    );
  } catch (error) {
    ctx.ui.notify(safeMessage(error), "error");
  }
}

async function refreshProvider(
  pi: ExtensionAPI,
  store: ConfigStore,
  ctx: ExtensionCommandContext,
  requested?: string,
): Promise<void> {
  const current = await pickBinding(ctx, store, requested);
  if (!current) return;
  const apiKey = await store.getApiKey(current.providerId);
  if (!apiKey) {
    ctx.ui.notify("No stored API key. Use /custom-provider edit to enter one.", "error");
    return;
  }
  try {
    const discovered = await fetchWithStatus(ctx, { api: current.api, baseUrl: current.baseUrl, apiKey });
    const known = new Set(current.models.map((model) => model.id));
    const additions = discovered.filter((model) => !known.has(model.id));
    const binding = createBinding({
      logicalName: current.logicalName,
      api: current.api,
      baseUrl: current.baseUrl,
      models: [...current.models, ...additions],
    });
    await store.save(binding, apiKey);
    registerLive(pi, binding, apiKey);
    ctx.ui.notify(`Refreshed ${current.displayName}: added ${additions.length}, retained ${current.models.length}; removed 0.`, "info");
  } catch (error) {
    ctx.ui.notify(`Refresh failed: ${safeMessage(error, [apiKey])}`, "error");
  }
}

/** Save a replacement binding and swap live registration and stored state. */
async function saveAndSwap(
  pi: ExtensionAPI,
  store: ConfigStore,
  oldBinding: CustomProviderBinding,
  newBinding: CustomProviderBinding,
  apiKey: string,
): Promise<void> {
  await store.save(newBinding, apiKey);
  if (newBinding.providerId !== oldBinding.providerId) {
    await store.remove(oldBinding.providerId);
    pi.unregisterProvider(oldBinding.providerId);
  }
  registerLive(pi, newBinding, apiKey);
}

async function editProvider(
  pi: ExtensionAPI,
  store: ConfigStore,
  ctx: ExtensionCommandContext,
  requested?: string,
): Promise<void> {
  const picked = await pickBinding(ctx, store, requested);
  if (!picked) return;
  let current: CustomProviderBinding = picked;
  const missingKey = (): boolean => {
    ctx.ui.notify("No stored API key. Use “Update API key” to enter one.", "error");
    return true;
  };

  while (true) {
    const action = await ctx.ui.select(`Edit ${current.displayName}`, EDIT_MENU);
    if (!action || action === "Done") return;

    if (action === "Edit models") {
      const apiKey = await store.getApiKey(current.providerId);
      if (!apiKey) {
        missingKey();
        continue;
      }
      try {
        const discovered = await fetchWithStatus(ctx, { api: current.api, baseUrl: current.baseUrl, apiKey });
        const selected = await chooseModels(ctx, discovered, new Set(current.models.map((model) => model.id)));
        if (!selected) continue;
        const binding = createBinding({ logicalName: current.logicalName, api: current.api, baseUrl: current.baseUrl, models: selected });
        await store.save(binding, apiKey);
        registerLive(pi, binding, apiKey);
        current = binding;
        ctx.ui.notify(`Saved ${binding.displayName}: ${binding.models.length} models.`, "info");
      } catch (error) {
        ctx.ui.notify(`Could not update models: ${safeMessage(error, [apiKey])}`, "error");
      }
      continue;
    }

    if (action === "Edit base URL") {
      const entered = await ctx.ui.input(`Base URL (current: ${current.baseUrl})`, "Leave blank to keep current");
      if (entered === undefined) continue;
      let baseUrl: string;
      try {
        baseUrl = entered.trim() ? normalizeBaseUrl(entered) : current.baseUrl;
      } catch (error) {
        ctx.ui.notify(safeMessage(error), "error");
        continue;
      }
      if (baseUrl.startsWith("http://") && baseUrl !== current.baseUrl) {
        const confirmed = await ctx.ui.confirm("Insecure endpoint", "The API key will be sent over unencrypted HTTP. Continue?");
        if (!confirmed) continue;
      }
      const apiKey = await store.getApiKey(current.providerId);
      if (!apiKey) {
        missingKey();
        continue;
      }
      try {
        const binding = createBinding({ logicalName: current.logicalName, api: current.api, baseUrl, models: current.models });
        await store.save(binding, apiKey);
        registerLive(pi, binding, apiKey);
        current = binding;
        ctx.ui.notify(`Updated base URL for ${binding.displayName}.`, "info");
      } catch (error) {
        ctx.ui.notify(`Could not update base URL: ${safeMessage(error, [apiKey])}`, "error");
      }
      continue;
    }

    if (action === "Update API key") {
      const entered = await promptSecret(ctx, "API Key (leave blank to keep current)", true);
      if (entered === undefined) continue;
      const apiKey = entered || (await store.getApiKey(current.providerId));
      if (!apiKey) {
        missingKey();
        continue;
      }
      try {
        const binding = createBinding({ logicalName: current.logicalName, api: current.api, baseUrl: current.baseUrl, models: current.models });
        await store.save(binding, apiKey);
        registerLive(pi, binding, apiKey);
        current = binding;
        ctx.ui.notify(`Updated API key for ${binding.displayName}.`, "info");
      } catch (error) {
        ctx.ui.notify(`Could not update API key: ${safeMessage(error, [apiKey])}`, "error");
      }
      continue;
    }

    if (action === "Change protocol") {
      const protocolLabel = await ctx.ui.select("Protocol", PROTOCOL_OPTIONS.map((option) => option.label));
      const api = PROTOCOL_OPTIONS.find((option) => option.label === protocolLabel)?.api;
      if (!api || api === current.api) continue;
      const apiKey = await store.getApiKey(current.providerId);
      if (!apiKey) {
        missingKey();
        continue;
      }
      const previousId = current.providerId;
      try {
        const binding = createBinding({ logicalName: current.logicalName, api, baseUrl: current.baseUrl, models: current.models });
        await saveAndSwap(pi, store, current, binding, apiKey);
        current = binding;
        ctx.ui.notify(`Protocol changed: ${previousId} → ${binding.providerId}.`, "info");
      } catch (error) {
        ctx.ui.notify(`Could not change protocol: ${safeMessage(error, [apiKey])}`, "error");
      }
      continue;
    }

    if (action === "Rename provider") {
      const entered = await ctx.ui.input("Provider name", current.logicalName);
      if (entered === undefined) continue;
      let logicalName: string;
      try {
        logicalName = normalizeProviderName(entered);
      } catch (error) {
        ctx.ui.notify(safeMessage(error), "error");
        continue;
      }
      const apiKey = await store.getApiKey(current.providerId);
      if (!apiKey) {
        missingKey();
        continue;
      }
      const previousId = current.providerId;
      try {
        const binding = createBinding({ logicalName, api: current.api, baseUrl: current.baseUrl, models: current.models });
        await saveAndSwap(pi, store, current, binding, apiKey);
        current = binding;
        ctx.ui.notify(`Renamed to ${binding.displayName}.`, "info");
      } catch (error) {
        ctx.ui.notify(`Could not rename provider: ${safeMessage(error, [apiKey])}`, "error");
      }
      continue;
    }
  }
}

async function removeProvider(
  pi: ExtensionAPI,
  store: ConfigStore,
  ctx: ExtensionCommandContext,
  requested?: string,
): Promise<void> {
  const current = await pickBinding(ctx, store, requested);
  if (!current) return;
  const confirmed = await ctx.ui.confirm(
    "Remove custom provider",
    `Remove ${current.displayName}, ${current.models.length} models, and its stored API key?\n${current.baseUrl}`,
  );
  if (!confirmed) return;
  try {
    await store.remove(current.providerId);
    pi.unregisterProvider(current.providerId);
    ctx.ui.notify(`Removed ${current.displayName}.`, "info");
  } catch (error) {
    ctx.ui.notify(`Removal failed: ${safeMessage(error)}`, "error");
  }
}

async function dispatchAction(
  pi: ExtensionAPI,
  store: ConfigStore,
  ctx: ExtensionCommandContext,
  action: string,
  requested?: string,
): Promise<boolean> {
  switch (action) {
    case "add":
      await addProvider(pi, store, ctx);
      return true;
    case "list":
      await listProviders(store, ctx);
      return true;
    case "refresh":
      await refreshProvider(pi, store, ctx, requested);
      return true;
    case "edit":
      await editProvider(pi, store, ctx, requested);
      return true;
    case "remove":
      await removeProvider(pi, store, ctx, requested);
      return true;
    default:
      return false;
  }
}

export function registerCustomProviderCommand(pi: ExtensionAPI, store: ConfigStore): void {
  pi.registerCommand("custom-provider", {
    description: "Add, list, refresh, edit, or remove custom API providers",
    getArgumentCompletions: async (prefix) =>
      buildArgumentCompletions(prefix, await store.list()),

    async handler(args, ctx) {
      if (!ctx.hasUI) return;
      const [action, ...rest] = args.trim().split(/\s+/);
      const requested = rest.join(" ").trim() || undefined;
      try {
        if (action) {
          const handled = await dispatchAction(pi, store, ctx, action, requested);
          if (!handled) {
            ctx.ui.notify(
              `Unknown subcommand: ${action}. Usage: /custom-provider add|list|refresh [provider]|edit [provider]|remove [provider]`,
              "error",
            );
          }
          return;
        }
        // No argument: show a picker instead of bare usage text.
        const labels = SUBCOMMANDS.map((subcommand) => `${subcommand.value} — ${subcommand.description}`);
        const chosen = await ctx.ui.select("Custom provider", labels);
        if (!chosen) return;
        const actionName = chosen.split(" — ")[0];
        if (actionName) await dispatchAction(pi, store, ctx, actionName, undefined);
      } catch (error) {
        ctx.ui.notify(safeMessage(error), "error");
      }
    },
  });
}
