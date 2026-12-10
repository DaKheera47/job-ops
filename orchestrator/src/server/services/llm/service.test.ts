import { afterEach, describe, expect, it, vi } from "vitest";
import { ClaudeCliClient } from "./claude-cli/client";
import { CodexClient } from "./codex/client";
import { GeminiCliClient } from "./gemini-cli/client";
import { EMPTY_RESPONSE_ERROR } from "./policies/retry-policy";
import { LlmService } from "./service";
import type { JsonSchemaDefinition } from "./types";

const TEST_SCHEMA: JsonSchemaDefinition = {
  name: "test",
  schema: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
};

function completionResponse(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("LlmService provider normalization", () => {
  afterEach(() => {
    delete process.env.LLM_BASE_URL;
    vi.restoreAllMocks();
  });

  it("keeps legacy localhost openai_compatible configs on LM Studio", () => {
    const llm = new LlmService({
      provider: "openai_compatible",
      baseUrl: "http://localhost:1234",
    });

    expect(llm.getProvider()).toBe("lmstudio");
    expect(llm.getBaseUrl()).toBe("http://localhost:1234");
  });

  it("does not inherit the deployment base URL when environment credentials are disabled", () => {
    process.env.LLM_BASE_URL = "https://internal.jobops.example/llm";

    const llm = new LlmService({
      provider: "openrouter",
      apiKey: "user-key",
      allowEnvironmentCredentials: false,
    });

    expect(llm.getBaseUrl()).toBe("https://openrouter.ai");
  });

  it("defaults CLI providers off with environment credentials disabled", async () => {
    const llm = new LlmService({
      provider: "codex",
      allowEnvironmentCredentials: false,
    });

    const result = await llm.callJson({
      model: "codex-mini",
      messages: [{ role: "user", content: "test" }],
      jsonSchema: TEST_SCHEMA,
    });

    expect(result).toEqual({
      success: false,
      error: "CLI LLM providers are unavailable for this hosted account",
    });
  });

  it("uses the dedicated provider for non-local OpenAI-compatible endpoints", () => {
    const llm = new LlmService({
      provider: "openai_compatible",
      baseUrl: "https://llm.example.com",
    });

    expect(llm.getProvider()).toBe("openai_compatible");
    expect(llm.getBaseUrl()).toBe("https://llm.example.com");
  });

  it("uses the dedicated Atlas Cloud provider and endpoint", () => {
    const llm = new LlmService({
      provider: "atlascloud",
      apiKey: "atlas-test",
    });

    expect(llm.getProvider()).toBe("atlascloud");
    expect(llm.getBaseUrl()).toBe("https://api.atlascloud.ai");
  });

  it("uses the configured LiteLLM proxy URL and an optional virtual key", () => {
    const withKey = new LlmService({
      provider: "litellm",
      baseUrl: "http://litellm.internal:4000",
      apiKey: "sk-virtual",
    });
    expect(withKey.getProvider()).toBe("litellm");
    expect(withKey.getBaseUrl()).toBe("http://litellm.internal:4000");

    const keyless = new LlmService({ provider: "litellm_proxy" });
    expect(keyless.getProvider()).toBe("litellm");
    expect(keyless.getBaseUrl()).toBe("http://localhost:4000");
  });

  it("normalizes the hyphenated openai-compatible alias", () => {
    const llm = new LlmService({
      provider: "openai-compatible",
      baseUrl: "https://llm.example.com",
    });

    expect(llm.getProvider()).toBe("openai_compatible");
    expect(llm.getBaseUrl()).toBe("https://llm.example.com");
  });

  it("supports codex provider normalization", () => {
    const llm = new LlmService({
      provider: "codex",
    });

    expect(llm.getProvider()).toBe("codex");
    expect(llm.getBaseUrl()).toBe("");
  });

  it("supports gemini_cli provider normalization", () => {
    const llm = new LlmService({
      provider: "gemini-cli",
    });

    expect(llm.getProvider()).toBe("gemini_cli");
    expect(llm.getBaseUrl()).toBe("");
  });

  it("supports claude_cli provider normalization", () => {
    const llm = new LlmService({
      provider: "claude-cli",
    });

    expect(llm.getProvider()).toBe("claude_cli");
    expect(llm.getBaseUrl()).toBe("");
  });

  it("supports GLM provider normalization and aliases", () => {
    const glm = new LlmService({
      provider: "glm",
    });
    const zhipu = new LlmService({
      provider: "zhipu-ai",
    });

    expect(glm.getProvider()).toBe("glm");
    expect(glm.getBaseUrl()).toBe("https://api.z.ai/api/paas/v4");
    expect(zhipu.getProvider()).toBe("glm");
  });

  it("supports Anthropic provider normalization and Claude alias", () => {
    const anthropic = new LlmService({
      provider: "anthropic",
    });
    const claude = new LlmService({
      provider: "claude",
    });

    expect(anthropic.getProvider()).toBe("anthropic");
    expect(anthropic.getBaseUrl()).toBe("https://api.anthropic.com");
    expect(claude.getProvider()).toBe("anthropic");
    expect(claude.getBaseUrl()).toBe("https://api.anthropic.com");
  });

  it("ignores stale configured base URLs for native Anthropic", () => {
    const llm = new LlmService({
      provider: "anthropic",
      baseUrl: "https://openrouter.ai",
    });

    expect(llm.getProvider()).toBe("anthropic");
    expect(llm.getBaseUrl()).toBe("https://api.anthropic.com");
  });

  it("retries codex JSON parsing failures and succeeds on a later attempt", async () => {
    const codexCallSpy = vi
      .spyOn(CodexClient.prototype, "callJson")
      .mockResolvedValueOnce({ text: "not-json", turnId: "turn-1" })
      .mockResolvedValueOnce({
        text: '{"value":"ok"}',
        turnId: "turn-2",
      });

    const llm = new LlmService({ provider: "codex" });
    const result = await llm.callJson<{ value: string }>({
      model: "",
      messages: [{ role: "user", content: "Return JSON." }],
      jsonSchema: {
        name: "test",
        schema: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
      },
      maxRetries: 1,
      retryDelayMs: 1,
    });

    expect(result).toEqual({ success: true, data: { value: "ok" } });
    expect(codexCallSpy).toHaveBeenCalledTimes(2);
  });

  it("delegates codex credential validation to the codex client", async () => {
    const validateSpy = vi
      .spyOn(CodexClient.prototype, "validateCredentials")
      .mockResolvedValue({ valid: true, message: null });

    const llm = new LlmService({ provider: "codex" });
    const result = await llm.validateCredentials();

    expect(result).toEqual({ valid: true, message: null });
    expect(validateSpy).toHaveBeenCalledOnce();
  });

  it("delegates codex model discovery to the codex client", async () => {
    const listSpy = vi
      .spyOn(CodexClient.prototype, "listModels")
      .mockResolvedValue(["gpt-5", "o4-mini"]);

    const llm = new LlmService({ provider: "codex" });
    const models = await llm.listModels();

    expect(models).toEqual(["gpt-5", "o4-mini"]);
    expect(listSpy).toHaveBeenCalledOnce();
  });

  it("delegates gemini_cli credential validation to the Gemini CLI client", async () => {
    const validateSpy = vi
      .spyOn(GeminiCliClient.prototype, "validateCredentials")
      .mockResolvedValue({ valid: true, message: null });

    const llm = new LlmService({ provider: "gemini_cli" });
    const result = await llm.validateCredentials();

    expect(result).toEqual({ valid: true, message: null });
    expect(validateSpy).toHaveBeenCalledOnce();
  });

  it("returns curated models for gemini_cli", async () => {
    const llm = new LlmService({ provider: "gemini_cli" });
    const models = await llm.listModels();

    expect(models[0]).toBe("google/gemini-3-flash-preview");
    expect(models.length).toBeGreaterThan(1);
  });

  it("delegates claude_cli credential validation to the Claude CLI client", async () => {
    const validateSpy = vi
      .spyOn(ClaudeCliClient.prototype, "validateCredentials")
      .mockResolvedValue({ valid: true, message: null });

    const llm = new LlmService({ provider: "claude_cli" });
    const result = await llm.validateCredentials();

    expect(result).toEqual({ valid: true, message: null });
    expect(validateSpy).toHaveBeenCalledOnce();
  });

  it("returns curated models for claude_cli", async () => {
    const llm = new LlmService({ provider: "claude_cli" });
    const models = await llm.listModels();

    expect(models[0]).toBe("claude-sonnet-5");
    expect(models.length).toBeGreaterThan(1);
  });

  it("retries a 200 response whose completion is empty and succeeds on the next attempt", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(completionResponse(""))
      .mockResolvedValueOnce(completionResponse('{"value":"ok"}'));

    const llm = new LlmService({
      provider: "openrouter",
      apiKey: "sk-or-test",
    });
    const result = await llm.callJson<{ value: string }>({
      model: "google/gemini-2.5-flash",
      messages: [{ role: "user", content: "Return JSON." }],
      jsonSchema: TEST_SCHEMA,
      maxRetries: 2,
      retryDelayMs: 1,
    });

    expect(result).toEqual({ success: true, data: { value: "ok" } });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("reports the empty completion once the retry budget is exhausted", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => completionResponse(""));

    const llm = new LlmService({
      provider: "openrouter",
      apiKey: "sk-or-test",
    });
    const result = await llm.callJson<{ value: string }>({
      model: "google/gemini-2.5-flash",
      messages: [{ role: "user", content: "Return JSON." }],
      jsonSchema: TEST_SCHEMA,
      maxRetries: 2,
      retryDelayMs: 1,
    });

    expect(result).toEqual({ success: false, error: EMPTY_RESPONSE_ERROR });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("lists Requesty models from the /models endpoint", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: "openai/gpt-4o-mini" },
            { id: "anthropic/claude-sonnet-4-5" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const llm = new LlmService({
      provider: "requesty",
      apiKey: "rqsty-sk-test",
    });
    const models = await llm.listModels();

    expect(models).toContain("openai/gpt-4o-mini");
    expect(models).toContain("anthropic/claude-sonnet-4-5");
    const [requestedUrl] = fetchSpy.mock.calls[0] ?? [];
    expect(String(requestedUrl)).toBe("https://router.requesty.ai/v1/models");
  });

  it("discovers API Route chat models with the supplied tenant key", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: "claude-haiku-4-5" },
            { id: "gpt-6.1-sol" },
            { id: "gpt-image-2" },
            { id: "bytedance/seedance-2" },
            { id: "deepseek-v4-flash-vision-exp" },
            { id: "gpt-6.1-sol" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const llm = new LlmService({
      provider: "api-route",
      apiKey: "tenant-route-test",
      allowEnvironmentCredentials: false,
    });
    expect(llm.getProvider()).toBe("api_route");
    expect(await llm.listModels()).toEqual([
      "gpt-6.1-sol",
      "claude-haiku-4-5",
      "deepseek-v4-flash-vision-exp",
    ]);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://global.api-route.com/v1/models");
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer tenant-route-test",
    );
  });

  it("lists console-visible Atlas Cloud text models", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: "deepseek-ai/deepseek-v3.2",
              type: "Text",
              display_console: true,
            },
            { id: "hidden/text-model", type: "Text", display_console: false },
            { id: "image/model", type: "Image", display_console: true },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const llm = new LlmService({
      provider: "atlascloud",
      apiKey: "atlas-test",
    });
    const models = await llm.listModels();

    expect(models).toEqual(["deepseek-ai/deepseek-v3.2"]);
    const [requestedUrl] = fetchSpy.mock.calls[0] ?? [];
    expect(String(requestedUrl)).toBe(
      "https://api.atlascloud.ai/api/v1/models",
    );
  });

  it("lists LiteLLM chat deployments from /model/info", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { model_name: "claude-sonnet", model_info: { mode: "chat" } },
            { model_name: "claude-sonnet", model_info: { mode: "chat" } },
            { model_name: "gpt-4.1-mini", model_info: { mode: null } },
            {
              model_name: "text-embedding-3-small",
              model_info: { mode: "embedding" },
            },
            {
              model_name: "gemini-2.5-flash-image",
              model_info: { mode: "image_generation" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const llm = new LlmService({
      provider: "litellm",
      baseUrl: "http://localhost:4000/v1/",
      apiKey: "sk-virtual",
    });
    const models = await llm.listModels();

    expect(models).toEqual(["claude-sonnet", "gpt-4.1-mini"]);
    const [requestedUrl, init] = fetchSpy.mock.calls[0] ?? [];
    expect(String(requestedUrl)).toBe("http://localhost:4000/model/info");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer sk-virtual",
    );
  });

  it("falls back to /v1/models when a LiteLLM key cannot read /model/info", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "forbidden" } }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ id: "claude-sonnet" }, { id: "" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

    const llm = new LlmService({ provider: "litellm" });
    const models = await llm.listModels();

    expect(models).toEqual(["claude-sonnet"]);
    const [requestedUrl, init] = fetchSpy.mock.calls[1] ?? [];
    expect(String(requestedUrl)).toBe("http://localhost:4000/v1/models");
    expect(
      (init?.headers as Record<string, string>).Authorization,
    ).toBeUndefined();
  });

  it("reports the LiteLLM proxy error when no model list is readable", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { message: "Invalid proxy server token" } }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        ),
      );

    const llm = new LlmService({ provider: "litellm", apiKey: "sk-bad" });

    await expect(llm.listModels()).rejects.toThrow(
      "Invalid proxy server token",
    );
  });

  it("lists OrcaRouter models from the /models endpoint", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: "openai/gpt-4o-mini" },
            { id: "anthropic/claude-sonnet-4-5" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const llm = new LlmService({
      provider: "orcarouter",
      apiKey: "sk-orca-test",
    });
    const models = await llm.listModels();

    expect(models).toContain("openai/gpt-4o-mini");
    expect(models).toContain("anthropic/claude-sonnet-4-5");
    const [requestedUrl] = fetchSpy.mock.calls[0] ?? [];
    expect(String(requestedUrl)).toBe("https://api.orcarouter.ai/v1/models");
  });

  it("lists Nodecode chat models from /models and excludes non-chat and classifier-only models", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            { id: "nodecode-cyber-v1", kind: "chat" },
            { id: "nodecode-decide-v1", kind: "chat" },
            { id: "nodecode-image-v1", kind: "image" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const llm = new LlmService({
      provider: "nodecode",
      apiKey: "sk-nc-tenant-test",
      allowEnvironmentCredentials: false,
    });
    expect(llm.getProvider()).toBe("nodecode");
    expect(await llm.listModels()).toEqual(["nodecode-cyber-v1"]);
    const [requestedUrl, init] = fetchSpy.mock.calls[0] ?? [];
    expect(String(requestedUrl)).toBe("https://api.nodecode.ai/v1/models");
    expect((init?.headers as Record<string, string>)?.Authorization).toBe(
      "Bearer sk-nc-tenant-test",
    );
  });

  it("validates Nodecode credentials against /models", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            type: "authentication_error",
            message: "Invalid or missing API key.",
            code: "invalid_api_key",
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      ),
    );

    const llm = new LlmService({
      provider: "nodecode",
      apiKey: "sk-nc-invalid",
      allowEnvironmentCredentials: false,
    });
    const res = await llm.validateCredentials();
    expect(res.valid).toBe(false);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "https://api.nodecode.ai/v1/models",
    );
  });
});
