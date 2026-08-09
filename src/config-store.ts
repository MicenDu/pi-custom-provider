import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm, chmod, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { CUSTOM_PROVIDER_APIS, type CustomProviderBinding, type JsonObject, type ProviderModel, type StoredBinding, type StoredProviderConfig } from "./types.js";
import { isCustomProviderId } from "./custom-provider.js";

interface Snapshot {
  existed: boolean;
  value: JsonObject;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readSnapshot(path: string): Promise<Snapshot> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isObject(parsed)) throw new Error(`${path} must contain a JSON object.`);
    return { existed: true, value: parsed };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { existed: false, value: {} };
    if (error instanceof SyntaxError) throw new Error(`Could not parse ${path}: ${error.message}`);
    throw error;
  }
}

async function fsyncDirectory(path: string): Promise<void> {
  try {
    const directory = await open(dirname(path), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    // Directory fsync is unavailable on some Windows filesystems.
  }
}

async function atomicWriteJson(path: string, value: JsonObject, secret = false): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", secret ? 0o600 : 0o644);
  try {
    await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await file.sync();
  } finally {
    await file.close();
  }
  try {
    await rename(temporary, path);
    if (secret) await chmod(path, 0o600).catch(() => {});
    await fsyncDirectory(path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function restore(path: string, snapshot: Snapshot, secret = false): Promise<void> {
  if (!snapshot.existed) {
    await rm(path, { force: true });
    return;
  }
  await atomicWriteJson(path, snapshot.value, secret);
}

function parseModels(value: unknown): ProviderModel[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((model) => {
    if (!isObject(model) || typeof model.id !== "string" || !model.id.trim()) return [];
    return [{
      id: model.id,
      name: typeof model.name === "string" ? model.name : model.id,
      reasoning: model.reasoning === true,
      input: Array.isArray(model.input) && model.input.includes("image") ? ["text", "image"] : ["text"],
      cost: isObject(model.cost) ? {
        input: typeof model.cost.input === "number" ? model.cost.input : 0,
        output: typeof model.cost.output === "number" ? model.cost.output : 0,
        cacheRead: typeof model.cost.cacheRead === "number" ? model.cost.cacheRead : 0,
        cacheWrite: typeof model.cost.cacheWrite === "number" ? model.cost.cacheWrite : 0,
      } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: typeof model.contextWindow === "number" ? model.contextWindow : 128000,
      maxTokens: typeof model.maxTokens === "number" ? model.maxTokens : 16384,
    } satisfies ProviderModel];
  });
}

export class ConfigStore {
  constructor(
    readonly modelsPath: string,
    readonly authPath: string,
  ) {}

  async list(): Promise<StoredBinding[]> {
    const config = (await readSnapshot(this.modelsPath)).value;
    if (config.providers !== undefined && !isObject(config.providers)) {
      throw new Error("models.json providers must be an object.");
    }
    const providers = (config.providers ?? {}) as JsonObject;
    const result: StoredBinding[] = [];
    for (const [providerId, value] of Object.entries(providers)) {
      if (!isCustomProviderId(providerId) || !isObject(value)) continue;
      const raw = value as StoredProviderConfig;
      if (
        typeof raw.name !== "string" ||
        typeof raw.baseUrl !== "string" ||
        typeof raw.api !== "string" ||
        !CUSTOM_PROVIDER_APIS.includes(raw.api as (typeof CUSTOM_PROVIDER_APIS)[number])
      ) continue;
      const models = parseModels(raw.models);
      if (models.length === 0) continue;
      const logicalName = raw.name.replace(/ \((?:OpenAI Chat Completions|OpenAI Responses|Anthropic Messages)\)$/u, "");
      result.push({
        providerId,
        logicalName,
        displayName: raw.name,
        api: raw.api as StoredBinding["api"],
        baseUrl: raw.baseUrl,
        models,
        raw,
      });
    }
    return result.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async getApiKey(providerId: string): Promise<string | undefined> {
    const auth = (await readSnapshot(this.authPath)).value;
    const credential = auth[providerId];
    return isObject(credential) && credential.type === "api_key" && typeof credential.key === "string"
      ? credential.key
      : undefined;
  }

  async save(binding: CustomProviderBinding, apiKey: string): Promise<void> {
    const [modelsSnapshot, authSnapshot] = await Promise.all([
      readSnapshot(this.modelsPath),
      readSnapshot(this.authPath),
    ]);
    const providers = modelsSnapshot.value.providers;
    if (providers !== undefined && !isObject(providers)) throw new Error("models.json providers must be an object.");
    const existingProvider = (providers ?? {})[binding.providerId];
    const nextModels: JsonObject = {
      ...modelsSnapshot.value,
      providers: {
        ...(providers ?? {}),
        [binding.providerId]: {
          ...(isObject(existingProvider) ? existingProvider : {}),
          name: binding.displayName,
          baseUrl: binding.baseUrl,
          api: binding.api,
          models: binding.models,
        },
      },
    };
    const nextAuth: JsonObject = {
      ...authSnapshot.value,
      [binding.providerId]: { type: "api_key", key: apiKey },
    };

    await atomicWriteJson(this.modelsPath, nextModels);
    try {
      await atomicWriteJson(this.authPath, nextAuth, true);
    } catch (error) {
      await restore(this.modelsPath, modelsSnapshot).catch(() => {});
      throw error;
    }
  }

  async remove(providerId: string): Promise<void> {
    const [modelsSnapshot, authSnapshot] = await Promise.all([
      readSnapshot(this.modelsPath),
      readSnapshot(this.authPath),
    ]);
    const providers = modelsSnapshot.value.providers;
    if (providers !== undefined && !isObject(providers)) throw new Error("models.json providers must be an object.");
    const nextProviders = { ...(providers ?? {}) };
    delete nextProviders[providerId];
    const nextAuth = { ...authSnapshot.value };
    delete nextAuth[providerId];

    await atomicWriteJson(this.modelsPath, { ...modelsSnapshot.value, providers: nextProviders });
    try {
      await atomicWriteJson(this.authPath, nextAuth, true);
    } catch (error) {
      await restore(this.modelsPath, modelsSnapshot).catch(() => {});
      throw error;
    }
  }
}
