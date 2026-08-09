import { describe, expect, it } from "vitest";
import { createBinding, createProviderId, normalizeBaseUrl } from "../src/custom-provider.js";

describe("custom provider bindings", () => {
  it("normalizes URLs and creates protocol-specific IDs", () => {
    expect(normalizeBaseUrl("https://api.example.com/v1///")).toBe("https://api.example.com/v1");
    expect(createProviderId("Example AI", "openai-completions")).toBe("custom-example-ai-chat");
    expect(createProviderId("Example AI", "openai-responses")).toBe("custom-example-ai-responses");
    expect(createProviderId("Example AI", "anthropic-messages")).toBe("custom-example-ai-anthropic");
  });

  it("rejects unsafe URL forms and deduplicates models", () => {
    expect(() => normalizeBaseUrl("https://key@example.com/v1")).toThrow(/credentials/);
    expect(() => normalizeBaseUrl("https://example.com/v1?key=value")).toThrow(/query/);
    const binding = createBinding({
      logicalName: "Example AI",
      api: "openai-completions",
      baseUrl: "https://example.com/v1",
      models: [{ id: "model-a" }, { id: "model-a" }, { id: "model-b", name: "Model B" }],
    });
    expect(binding.models.map((model) => model.id)).toEqual(["model-a", "model-b"]);
  });
});
