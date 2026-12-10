import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalEnv = { ...process.env };

describe("resolveLlmApiKey", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env = { ...originalEnv };
    delete process.env.LLM_API_KEY;
    delete process.env.ATLASCLOUD_API_KEY;
    delete process.env.LITELLM_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.ORCAROUTER_API_KEY;
    delete process.env.API_ROUTE_API_KEY;
    delete process.env.NODECODE_API_KEY;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  async function loadResolver() {
    return import("./credentials");
  }

  it("prefers purpose-specific keys over stored and env values", async () => {
    process.env.LLM_API_KEY = "sk-env";
    const { resolveLlmApiKey } = await loadResolver();

    expect(
      resolveLlmApiKey({
        purposeApiKey: "sk-purpose",
        storedApiKey: "sk-stored",
        provider: "openai",
      }),
    ).toBe("sk-purpose");
  });

  it("falls back to LLM_API_KEY from the environment", async () => {
    process.env.LLM_API_KEY = "sk-env";
    const { resolveLlmApiKey } = await loadResolver();

    expect(
      resolveLlmApiKey({
        storedApiKey: "",
        provider: "openai",
      }),
    ).toBe("sk-env");
  });

  it("falls back to OPENROUTER_API_KEY for openrouter providers", async () => {
    process.env.OPENROUTER_API_KEY = "sk-openrouter";
    const { resolveLlmApiKey } = await loadResolver();

    expect(
      resolveLlmApiKey({
        provider: "openrouter",
      }),
    ).toBe("sk-openrouter");
  });

  it("falls back to ATLASCLOUD_API_KEY for Atlas Cloud", async () => {
    process.env.ATLASCLOUD_API_KEY = "atlas-test";
    const { resolveLlmApiKey } = await loadResolver();

    expect(
      resolveLlmApiKey({
        provider: "atlascloud",
      }),
    ).toBe("atlas-test");
  });

  it("falls back to LITELLM_API_KEY for the LiteLLM proxy", async () => {
    process.env.LITELLM_API_KEY = "sk-virtual";
    const { resolveLlmApiKey } = await loadResolver();

    expect(resolveLlmApiKey({ provider: "litellm" })).toBe("sk-virtual");
    expect(resolveLlmApiKey({ provider: "atlascloud" })).toBeNull();
  });

  it("falls back to ORCAROUTER_API_KEY for orcarouter providers", async () => {
    process.env.ORCAROUTER_API_KEY = "sk-orca-test";
    const { resolveLlmApiKey } = await loadResolver();

    expect(
      resolveLlmApiKey({
        provider: "orcarouter",
      }),
    ).toBe("sk-orca-test");
  });

  it("ignores whitespace-only stored overrides", async () => {
    process.env.LLM_API_KEY = "sk-env";
    const { resolveLlmApiKey } = await loadResolver();

    expect(
      resolveLlmApiKey({
        storedApiKey: "   ",
        provider: "openai",
      }),
    ).toBe("sk-env");
  });

  it("uses the API Route key only when environment credentials are allowed", async () => {
    process.env.API_ROUTE_API_KEY = "route-platform-test";
    const { resolveLlmApiKey } = await loadResolver();
    expect(resolveLlmApiKey({ provider: "api-route" })).toBe(
      "route-platform-test",
    );
    expect(
      resolveLlmApiKey({
        provider: "api_route",
        allowEnvironmentCredentials: false,
      }),
    ).toBeNull();
    expect(
      resolveLlmApiKey({
        provider: "api_route",
        storedApiKey: "tenant-one-test",
        allowEnvironmentCredentials: false,
      }),
    ).toBe("tenant-one-test");
    expect(
      resolveLlmApiKey({
        provider: "api_route",
        storedApiKey: "tenant-two-test",
        allowEnvironmentCredentials: false,
      }),
    ).toBe("tenant-two-test");
  });

  it("uses the Nodecode key only when environment credentials are allowed", async () => {
    process.env.NODECODE_API_KEY = "sk-nc-platform-test";
    const { resolveLlmApiKey } = await loadResolver();
    expect(resolveLlmApiKey({ provider: "nodecode" })).toBe(
      "sk-nc-platform-test",
    );
    expect(
      resolveLlmApiKey({
        provider: "nodecode",
        allowEnvironmentCredentials: false,
      }),
    ).toBeNull();
    expect(
      resolveLlmApiKey({
        provider: "nodecode",
        storedApiKey: "sk-nc-tenant-one",
        allowEnvironmentCredentials: false,
      }),
    ).toBe("sk-nc-tenant-one");
    expect(
      resolveLlmApiKey({
        provider: "nodecode",
        storedApiKey: "sk-nc-tenant-two",
        allowEnvironmentCredentials: false,
      }),
    ).toBe("sk-nc-tenant-two");
  });

  it("does not fall through to any environment key when disabled", async () => {
    process.env.LLM_API_KEY = "sk-platform";
    process.env.OPENROUTER_API_KEY = "sk-provider-platform";
    const { resolveLlmApiKey } = await loadResolver();

    expect(
      resolveLlmApiKey({
        provider: "openrouter",
        allowEnvironmentCredentials: false,
      }),
    ).toBeNull();
    expect(
      resolveLlmApiKey({
        provider: "openrouter",
        storedApiKey: "sk-user",
        allowEnvironmentCredentials: false,
      }),
    ).toBe("sk-user");
  });
});
