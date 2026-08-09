import { afterEach, describe, expect, it, vi } from "vitest";
import { discoverModels } from "../src/discovery.js";

afterEach(() => vi.unstubAllGlobals());

describe("model discovery", () => {
  it("uses bearer authentication for OpenAI and deduplicates models", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: "Bearer test-key" });
      return new Response(JSON.stringify({ data: [{ id: "one" }, { id: "one" }, { id: "two" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const models = await discoverModels({
      api: "openai-responses",
      baseUrl: "https://example.com/v1",
      apiKey: "test-key",
    });
    expect(models.map((model) => model.id)).toEqual(["one", "two"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses Anthropic headers and follows cursor pagination", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        expect(init?.headers).toMatchObject({
          "x-api-key": "anthropic-key",
          "anthropic-version": "2023-06-01",
        });
        return new Response(JSON.stringify({ data: [{ id: "one" }], has_more: true, last_id: "one" }));
      })
      .mockImplementationOnce(async (url: string) => {
        expect(url).toContain("after_id=one");
        return new Response(JSON.stringify({ data: [{ id: "two" }], has_more: false }));
      });
    vi.stubGlobal("fetch", fetchMock);

    const models = await discoverModels({
      api: "anthropic-messages",
      baseUrl: "https://example.com/v1",
      apiKey: "anthropic-key",
    });
    expect(models.map((model) => model.id)).toEqual(["one", "two"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not include response bodies or API keys in HTTP errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("secret-key and private diagnostics", { status: 401, statusText: "Unauthorized" })),
    );
    await expect(
      discoverModels({
        api: "openai-completions",
        baseUrl: "https://example.com/v1",
        apiKey: "secret-key",
      }),
    ).rejects.toThrow("HTTP 401 Unauthorized");
  });
});
