import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Input } from "@earendil-works/pi-tui";
import { createBinding, normalizeBaseUrl, normalizeProviderName, toProviderConfig } from "./custom-provider.js";
import { ConfigStore } from "./config-store.js";
import { discoverModels } from "./discovery.js";
import type { CustomProviderApi, DiscoveredModel, StoredBinding } from "./types.js";

const PROTOCOL_OPTIONS: Array<{ label: string; api: CustomProviderApi }> = [
  { label: "OpenAI Chat Completions", api: "openai-completions" },
  { label: "OpenAI Responses", api: "openai-responses" },
  { label: "Anthropic Messages", api: "anthropic-messages" },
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
  if (ctx.mode !== "tui") {
    ctx.ui.notify("Secret input requires Pi's interactive TUI.", "error");
    return undefined;
  }
  return ctx.ui.custom<string | undefined>((_tui, theme, _keybindings, done) => {
    const input = new SecretInput(title, (value) => theme.fg("accent", value));
    input.onSubmit = (value) => done(allowEmpty || value.trim() ? value : undefined);
    input.onEscape = () => done(undefined);
    return input;
  });
}

function safeMessage(error: unknown, secrets: string[] = []): string {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) if (secret) message = message.replaceAll(secret, "[REDACTED]");
  return message;
}

async function chooseModels(
  ctx: ExtensionCommandContext,
  discovered: DiscoveredModel[],
): Promise<DiscoveredModel[] | undefined> {
  const mode = await ctx.ui.select(`Discovered ${discovered.length} models`, ["Save all", "Select models", "Cancel"]);
  if (mode === "Save all") return discovered;
  if (mode !== "Select models") return undefined;

  const selected = new Set<string>();
  while (true) {
    const doneLabel = `Done (${selected.size} selected)`;
    const labels = [
      doneLabel,
      ...discovered.map((model) => `${selected.has(model.id) ? "[x]" : "[ ]"} ${model.id}`),
      "Cancel",
    ];
    const choice = await ctx.ui.select("Select models", labels);
    if (!choice || choice === "Cancel") return undefined;
    if (choice === doneLabel) {
      if (selected.size === 0) {
        ctx.ui.notify("Select at least one model.", "warning");
        continue;
      }
      return discovered.filter((model) => selected.has(model.id));
    }
    const model = discovered.find((candidate) => choice.endsWith(` ${candidate.id}`));
    if (model) selected.has(model.id) ? selected.delete(model.id) : selected.add(model.id);
  }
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
  const labels = bindings.map((binding) => `${binding.displayName} [${binding.providerId}]`);
  const selected = await ctx.ui.select("Custom provider", labels);
  return bindings.find((binding) => selected === `${binding.displayName} [${binding.providerId}]`);
}

function registerLive(pi: ExtensionAPI, binding: ReturnType<typeof createBinding>, apiKey: string): void {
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
  const apiKey = await promptSecret(ctx, "API Key");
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

async function editProvider(
  pi: ExtensionAPI,
  store: ConfigStore,
  ctx: ExtensionCommandContext,
  requested?: string,
): Promise<void> {
  const current = await pickBinding(ctx, store, requested);
  if (!current) return;
  const enteredBaseUrl = await ctx.ui.input(`Base URL (current: ${current.baseUrl})`, "Leave blank to keep current");
  if (enteredBaseUrl === undefined) return;
  let baseUrl: string;
  try {
    baseUrl = enteredBaseUrl.trim() ? normalizeBaseUrl(enteredBaseUrl) : current.baseUrl;
  } catch (error) {
    ctx.ui.notify(safeMessage(error), "error");
    return;
  }
  if (baseUrl.startsWith("http://") && baseUrl !== current.baseUrl) {
    const confirmed = await ctx.ui.confirm("Insecure endpoint", "The API key will be sent over unencrypted HTTP. Continue?");
    if (!confirmed) return;
  }
  const enteredKey = await promptSecret(ctx, "API Key (leave blank to keep current)", true);
  if (enteredKey === undefined) return;
  const apiKey = enteredKey || (await store.getApiKey(current.providerId));
  if (!apiKey) {
    ctx.ui.notify("An API key is required.", "error");
    return;
  }
  const confirmed = await ctx.ui.confirm("Update provider", `Fetch models and update ${current.displayName}?`);
  if (!confirmed) return;

  try {
    const discovered = await fetchWithStatus(ctx, { api: current.api, baseUrl, apiKey });
    const selected = await chooseModels(ctx, discovered);
    if (!selected) return;
    const binding = createBinding({ logicalName: current.logicalName, api: current.api, baseUrl, models: selected });
    await store.save(binding, apiKey);
    registerLive(pi, binding, apiKey);
    ctx.ui.notify(`Updated ${binding.displayName}. Run /model to select a model.`, "info");
  } catch (error) {
    ctx.ui.notify(`Update failed: ${safeMessage(error, [apiKey])}`, "error");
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

export function registerCustomProviderCommand(pi: ExtensionAPI, store: ConfigStore): void {
  pi.registerCommand("custom-provider", {
    description: "Add, list, refresh, edit, or remove custom API providers",
    getArgumentCompletions(prefix) {
      const actions = ["add", "list", "refresh", "edit", "remove"];
      const matches = actions.filter((action) => action.startsWith(prefix));
      return matches.length ? matches.map((value) => ({ value, label: value })) : null;
    },
    async handler(args, ctx) {
      if (!ctx.hasUI) return;
      const [action, ...rest] = args.trim().split(/\s+/);
      const requested = rest.join(" ").trim() || undefined;
      try {
        if (action === "add") await addProvider(pi, store, ctx);
        else if (action === "list") await listProviders(store, ctx);
        else if (action === "refresh") await refreshProvider(pi, store, ctx, requested);
        else if (action === "edit") await editProvider(pi, store, ctx, requested);
        else if (action === "remove") await removeProvider(pi, store, ctx, requested);
        else ctx.ui.notify("Usage: /custom-provider add|list|refresh [provider]|edit [provider]|remove [provider]", "info");
      } catch (error) {
        ctx.ui.notify(safeMessage(error), "error");
      }
    },
  });
}
