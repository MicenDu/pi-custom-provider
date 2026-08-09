import type { CustomProviderApi, DiscoveredModel, JsonObject } from "./types.js";

const DISCOVERY_TIMEOUT_MS = 15_000;
const MAX_ANTHROPIC_PAGES = 100;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function modelsUrl(baseUrl: string, afterId?: string): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, "")}/models`);
  if (afterId) url.searchParams.set("after_id", afterId);
  return url.toString();
}

function parseModels(payload: unknown): DiscoveredModel[] {
  if (!isObject(payload) || !Array.isArray(payload.data)) {
    throw new Error("The models endpoint returned an unsupported JSON shape.");
  }
  return payload.data.flatMap((item) => {
    if (!isObject(item) || typeof item.id !== "string" || !item.id.trim()) return [];
    return [{ id: item.id.trim(), name: typeof item.name === "string" ? item.name.trim() : undefined }];
  });
}

async function fetchPage(input: {
  api: CustomProviderApi;
  baseUrl: string;
  apiKey: string;
  afterId?: string;
  signal: AbortSignal;
}): Promise<{ models: DiscoveredModel[]; hasMore: boolean; lastId?: string }> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.api === "anthropic-messages") {
    headers["x-api-key"] = input.apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else {
    headers.authorization = `Bearer ${input.apiKey}`;
  }

  let response: Response;
  try {
    response = await fetch(modelsUrl(input.baseUrl, input.afterId), {
      method: "GET",
      headers,
      signal: input.signal,
    });
  } catch (error) {
    if (input.signal.aborted) throw new Error("Model discovery timed out or was cancelled.");
    throw new Error(`Could not connect to the models endpoint: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    throw new Error(`Model discovery failed with HTTP ${response.status} ${response.statusText}.`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The models endpoint did not return valid JSON.");
  }
  const object = isObject(payload) ? payload : undefined;
  return {
    models: parseModels(payload),
    hasMore: input.api === "anthropic-messages" && object?.has_more === true,
    lastId: typeof object?.last_id === "string" ? object.last_id : undefined,
  };
}

export async function discoverModels(input: {
  api: CustomProviderApi;
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
}): Promise<DiscoveredModel[]> {
  const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const models = new Map<string, DiscoveredModel>();
  let afterId: string | undefined;

  for (let pageNumber = 0; pageNumber < MAX_ANTHROPIC_PAGES; pageNumber += 1) {
    const page = await fetchPage({ ...input, afterId, signal });
    for (const model of page.models) if (!models.has(model.id)) models.set(model.id, model);
    if (!page.hasMore) break;
    const nextId = page.lastId ?? page.models.at(-1)?.id;
    if (!nextId || nextId === afterId) throw new Error("Anthropic model pagination did not advance.");
    afterId = nextId;
  }

  if (models.size === 0) throw new Error("The models endpoint returned no usable model IDs.");
  return [...models.values()];
}
