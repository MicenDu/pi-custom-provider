import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigStore } from "../src/config-store.js";
import { createBinding } from "../src/custom-provider.js";

describe("ConfigStore", () => {
  it("keeps credentials separate and preserves unrelated and unknown config", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pi-custom-provider-"));
    const modelsPath = join(directory, "models.json");
    const authPath = join(directory, "auth.json");
    const store = new ConfigStore(modelsPath, authPath);
    const binding = createBinding({
      logicalName: "Example AI",
      api: "openai-completions",
      baseUrl: "https://example.com/v1",
      models: [{ id: "model-a" }],
    });

    await store.save(binding, "first-key");
    const models = JSON.parse(await readFile(modelsPath, "utf8"));
    const auth = JSON.parse(await readFile(authPath, "utf8"));
    expect(JSON.stringify(models)).not.toContain("first-key");
    expect(auth[binding.providerId]).toEqual({ type: "api_key", key: "first-key" });

    models.topLevelUnknown = { retained: true };
    models.providers.other = { unknownProviderField: 42 };
    models.providers[binding.providerId].bindingUnknown = "retained";
    auth.other = { type: "api_key", key: "other-key" };
    await import("node:fs/promises").then(({ writeFile }) =>
      Promise.all([
        writeFile(modelsPath, JSON.stringify(models)),
        writeFile(authPath, JSON.stringify(auth)),
      ]),
    );

    await store.save(binding, "second-key");
    const updatedModels = JSON.parse(await readFile(modelsPath, "utf8"));
    const updatedAuth = JSON.parse(await readFile(authPath, "utf8"));
    expect(updatedModels.topLevelUnknown).toEqual({ retained: true });
    expect(updatedModels.providers.other).toEqual({ unknownProviderField: 42 });
    expect(updatedModels.providers[binding.providerId].bindingUnknown).toBe("retained");
    expect(updatedAuth.other).toEqual({ type: "api_key", key: "other-key" });
    expect(updatedAuth[binding.providerId].key).toBe("second-key");

    await store.remove(binding.providerId);
    const removedModels = JSON.parse(await readFile(modelsPath, "utf8"));
    const removedAuth = JSON.parse(await readFile(authPath, "utf8"));
    expect(removedModels.providers[binding.providerId]).toBeUndefined();
    expect(removedModels.providers.other).toBeDefined();
    expect(removedAuth[binding.providerId]).toBeUndefined();
    expect(removedAuth.other).toBeDefined();
  });
});
