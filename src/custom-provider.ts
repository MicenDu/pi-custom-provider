import type {
  CustomProviderApi,
  CustomProviderBinding,
  DiscoveredModel,
  ProviderModel,
} from "./types.js";

const PROTOCOL_NAMES: Record<CustomProviderApi, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
};

const PROTOCOL_ID_SUFFIXES: Record<CustomProviderApi, string> = {
  "openai-completions": "chat",
  "openai-responses": "responses",
  "anthropic-messages": "anthropic",
};

export function normalizeProviderName(value: string): string {
  const name = value.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Provider name is required.");
  if (name.length > 80) throw new Error("Provider name must be 80 characters or fewer.");
  return name;
}

export function normalizeBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("Base URL must be an absolute HTTP or HTTPS URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Base URL must use HTTP or HTTPS.");
  }
  if (url.username || url.password) throw new Error("Base URL must not contain credentials.");
  if (url.search || url.hash) throw new Error("Base URL must not contain a query string or fragment.");
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

function slugify(value: string): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!slug) throw new Error("Provider name must contain at least one ASCII letter or number.");
  return slug;
}

export function createProviderId(logicalName: string, api: CustomProviderApi): string {
  return `custom-${slugify(normalizeProviderName(logicalName))}-${PROTOCOL_ID_SUFFIXES[api]}`;
}

export function isCustomProviderId(providerId: string): boolean {
  return /^custom-[a-z0-9-]+-(?:chat|responses|anthropic)$/.test(providerId);
}

export function createBinding(input: {
  logicalName: string;
  api: CustomProviderApi;
  baseUrl: string;
  models: DiscoveredModel[];
}): CustomProviderBinding {
  const logicalName = normalizeProviderName(input.logicalName);
  const modelsById = new Map<string, ProviderModel>();
  for (const model of input.models) {
    const id = model.id.trim();
    if (!id || modelsById.has(id)) continue;
    modelsById.set(id, {
      id,
      name: model.name?.trim() || id,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 16384,
    });
  }
  if (modelsById.size === 0) throw new Error("At least one model is required.");
  return {
    providerId: createProviderId(logicalName, input.api),
    logicalName,
    displayName: `${logicalName} (${PROTOCOL_NAMES[input.api]})`,
    api: input.api,
    baseUrl: normalizeBaseUrl(input.baseUrl),
    models: [...modelsById.values()],
  };
}

export function toProviderConfig(binding: CustomProviderBinding, apiKey?: string) {
  return {
    name: binding.displayName,
    baseUrl: binding.baseUrl,
    ...(apiKey ? { apiKey } : {}),
    api: binding.api,
    models: binding.models,
  };
}
