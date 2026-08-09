export const CUSTOM_PROVIDER_APIS = [
  "openai-completions",
  "openai-responses",
  "anthropic-messages",
] as const;

export type CustomProviderApi = (typeof CUSTOM_PROVIDER_APIS)[number];

export interface DiscoveredModel {
  id: string;
  name?: string;
}

export interface ProviderModel {
  id: string;
  name: string;
  reasoning: boolean;
  input: Array<"text" | "image">;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  contextWindow: number;
  maxTokens: number;
}

export interface CustomProviderBinding {
  providerId: string;
  logicalName: string;
  displayName: string;
  api: CustomProviderApi;
  baseUrl: string;
  models: ProviderModel[];
}

export interface StoredProviderConfig {
  name?: string;
  baseUrl?: string;
  api?: string;
  models?: unknown[];
  [key: string]: unknown;
}

export interface StoredBinding extends CustomProviderBinding {
  raw: StoredProviderConfig;
}

export type JsonObject = Record<string, unknown>;
