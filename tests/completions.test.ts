import { describe, expect, it } from "vitest";
import { buildArgumentCompletions, envVarFor, SUBCOMMANDS } from "../src/completions.js";

const BINDINGS = [
  {
    providerId: "custom-example-ai-chat",
    logicalName: "Example AI",
    displayName: "Example AI (OpenAI Chat Completions)",
  },
  {
    providerId: "custom-example-ai-responses",
    logicalName: "Example AI",
    displayName: "Example AI (OpenAI Responses)",
  },
  {
    providerId: "custom-groq-anthropic",
    logicalName: "Groq",
    displayName: "Groq (Anthropic Messages)",
  },
];

describe("buildArgumentCompletions", () => {
  it("reveals every subcommand for an empty prefix", () => {
    const items = buildArgumentCompletions("", BINDINGS);
    expect(items?.map((item) => item.value)).toEqual(SUBCOMMANDS.map((subcommand) => subcommand.value));
    expect(items?.every((item, index) => item.description === SUBCOMMANDS[index].description)).toBe(true);
  });

  it("completes partial subcommands", () => {
    expect(buildArgumentCompletions("re", BINDINGS)?.map((item) => item.value)).toEqual(["refresh", "remove"]);
    expect(buildArgumentCompletions("a", BINDINGS)?.map((item) => item.value)).toEqual(["add"]);
  });

  it("completes provider IDs after refresh/edit/remove", () => {
    expect(buildArgumentCompletions("edit ", BINDINGS)?.map((item) => item.value)).toEqual(
      BINDINGS.map((binding) => binding.providerId),
    );
    expect(buildArgumentCompletions("refresh custom-example-ai", BINDINGS)?.map((item) => item.value)).toEqual([
      "custom-example-ai-chat",
      "custom-example-ai-responses",
    ]);
  });

  it("matches provider IDs by logical name", () => {
    expect(buildArgumentCompletions("remove gro", BINDINGS)?.map((item) => item.value)).toEqual([
      "custom-groq-anthropic",
    ]);
  });

  it("returns null when nothing matches so Pi falls back to built-in completion", () => {
    expect(buildArgumentCompletions("xyz", BINDINGS)).toBeNull();
    expect(buildArgumentCompletions("add ", BINDINGS)).toBeNull();
    expect(buildArgumentCompletions("list custom", BINDINGS)).toBeNull();
  });
});

describe("envVarFor", () => {
  it("normalizes provider names into environment variable names", () => {
    expect(envVarFor("Example AI")).toBe("PI_CUSTOM_PROVIDER_KEY_EXAMPLE_AI");
    expect(envVarFor("my-provider 2")).toBe("PI_CUSTOM_PROVIDER_KEY_MY_PROVIDER_2");
    expect(envVarFor("日本語 AI")).toBe("PI_CUSTOM_PROVIDER_KEY_____AI");
  });
});
