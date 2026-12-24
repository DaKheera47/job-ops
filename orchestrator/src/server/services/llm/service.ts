import { logger } from "@infra/logger";
import { getOriginalEnvValue } from "@server/services/envSettings";
import { resolveLlmApiKey } from "@server/services/llm/credentials";
import { mapGlmProviderAlias } from "@shared/settings-registry";
import { toStringOrNull } from "@shared/utils/type-conversion";
import { ClaudeCliClient } from "./claude-cli/client";
import { CodexClient } from "./codex/client";
import { GeminiCliClient } from "./gemini-cli/client";
import {
  buildModeCacheKey,
  getOrderedModes,
  rememberSuccessfulMode,
} from "./policies/mode-selection";
import {
  EMPTY_RESPONSE_ERROR,
  getRetryDelayMs,
  parseRetryAfterMs,
  shouldRetryAttempt,
} from "./policies/retry-policy";
import { strategies } from "./providers";
import { normalizeLiteLlmBaseUrl } from "./providers/litellm";
import type {
  JsonSchemaDefinition,
  LlmApiError,
  LlmProvider,
  LlmRequestOptions,
  LlmResponse,
  LlmServiceOptions,
  LlmValidationResult,
  ResponseMode,
} from "./types";
import {
  addQueryParam,
  buildHeaders,
  getResponseDetail,
  joinUrl,
} from "./utils/http";
import { isPlainJsonObject, parseJsonContent } from "./utils/json";
import { parseErrorMessage, truncate } from "./utils/string";

export class LlmService {
  private readonly provider: LlmProvider;
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly allowCliProviders: boolean;
  private readonly strategy: (typeof strategies)[LlmProvider];
  private readonly codexClient: CodexClient;
  private readonly geminiCliClient: GeminiCliClient;
  private readonly claudeCliClient: ClaudeCliClient;

  constructor(options: LlmServiceOptions = {}) {
    const normalizedBaseUrl =
      toStringOrNull(options.baseUrl) ||
      (options.allowEnvironmentCredentials === false
        ? null
        : toStringOrNull(getOriginalEnvValue("LLM_BASE_URL"))) ||
      null;
    const resolvedProvider = normalizeProvider(
      options.provider ?? getOriginalEnvValue("LLM_PROVIDER") ?? null,
      normalizedBaseUrl,
    );

    const strategy = strategies[resolvedProvider];
    const baseUrl = providerUsesConfiguredBaseUrl(resolvedProvider)
      ? normalizedBaseUrl || strategy.defaultBaseUrl
      : strategy.defaultBaseUrl;

    const apiKey = resolveLlmApiKey({
      storedApiKey: options.apiKey,
      provider: resolvedProvider,
      allowEnvironmentCredentials: options.allowEnvironmentCredentials,
    });

    if (
      !toStringOrNull(options.apiKey) &&
      !toStringOrNull(getOriginalEnvValue("LLM_API_KEY")) &&
      resolvedProvider === "openrouter" &&
      apiKey &&
      toStringOrNull(getOriginalEnvValue("OPENROUTER_API_KEY"))
    ) {
      logger.warn(
        "[DEPRECATED] OPENROUTER_API_KEY is deprecated. Use LLM_API_KEY instead; keys are often only shown once.",
      );
    }

    this.provider = resolvedProvider;
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.allowCliProviders =
      options.allowCliProviders ??
      options.allowEnvironmentCredentials !== false;
    this.strategy = strategy;
    this.codexClient = new CodexClient();
    this.geminiCliClient = new GeminiCliClient();
    this.claudeCliClient = new ClaudeCliClient();
  }

  async callJson<T>(options: LlmRequestOptions<T>): Promise<LlmResponse<T>> {
    if (!this.allowCliProviders && isCliProvider(this.provider)) {
      return {
        success: false,
        error: "CLI LLM providers are unavailable for this hosted account",
      };
    }
    if (this.provider === "codex") {
      return this.callCodexJson(options);
    }

    if (this.provider === "gemini_cli") {
      return this.callGeminiCliJson(options);
    }

    if (this.provider === "claude_cli") {
      return this.callClaudeCliJson(options);
    }

    if (this.strategy.requiresApiKey && !this.apiKey) {
      return { success: false, error: "LLM API key not configured" };
    }

    const {
      model,
      messages,
      jsonSchema,
      maxRetries = 0,
      retryDelayMs = 500,
      signal,
    } = options;
    const jobId = options.jobId;

    const cacheKey = buildModeCacheKey(this.provider, this.baseUrl);
    const modes = getOrderedModes(cacheKey, this.strategy.modes);

    for (const mode of modes) {
      const result = await this.tryMode<T>({
        mode,
        model,
        messages,
        jsonSchema,
        maxRetries,
        retryDelayMs,
        jobId,
        signal,
      });

      if (result.success) {
        rememberSuccessfulMode(cacheKey, mode);
        return result;
      }

      if (!result.success && result.error.startsWith("CAPABILITY:")) {
        continue;
      }

      return result;
    }

    return { success: false, error: "All provider modes failed" };
  }

  getProvider(): LlmProvider {
    return this.provider;
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  async validateCredentials(): Promise<LlmValidationResult> {
    if (!this.allowCliProviders && isCliProvider(this.provider)) {
      return {
        valid: false,
        message: "CLI LLM providers are unavailable for this hosted account.",
      };
    }
    if (this.provider === "codex") {
      return this.codexClient.validateCredentials();
    }

    if (this.provider === "gemini_cli") {
      return this.geminiCliClient.validateCredentials();
    }

    if (this.provider === "claude_cli") {
      return this.claudeCliClient.validateCredentials();
    }

    if (this.strategy.requiresApiKey && !this.apiKey) {
      return { valid: false, message: "LLM API key is missing." };
    }

    const urls = this.strategy.getValidationUrls({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
    });
    let lastMessage: string | null = null;

    for (const url of urls) {
      try {
        const validationApiKey =
          this.provider === "gemini" ? null : this.apiKey;
        const response = await fetch(url, {
          method: "GET",
          headers: buildHeaders({
            apiKey: validationApiKey,
            provider: this.provider,
          }),
        });

        if (response.ok) {
          return { valid: true, message: null };
        }

        const detail = await getResponseDetail(response);
        if (response.status === 401 || response.status === 403) {
          return {
            valid: false,
            message: "Invalid LLM API key. Check the key and try again.",
          };
        }
        logger.warn("LLM credential validation request failed", {
          provider: this.provider,
          status: response.status,
          detail: detail || null,
        });

        lastMessage = detail || `LLM provider returned ${response.status}`;
      } catch (error) {
        logger.warn("LLM credential validation request errored", {
          provider: this.provider,
          error: error instanceof Error ? error.message : String(error),
        });
        lastMessage =
          error instanceof Error ? error.message : "LLM validation failed.";
      }
    }

    return {
      valid: false,
      message: lastMessage || "LLM provider validation failed.",
    };
  }

  async listModels(): Promise<string[]> {
    if (!this.allowCliProviders && isCliProvider(this.provider)) {
      throw new Error(
        "CLI LLM providers are unavailable for this hosted account.",
      );
    }
    if (this.provider === "codex") {
      return this.codexClient.listModels();
    }

    if (this.provider === "gemini_cli") {
      const models = await this.geminiCliClient.listModels();
      return sortModels(models, getPreferredModel(this.provider));
    }

    if (this.provider === "claude_cli") {
      const models = await this.claudeCliClient.listModels();
      return sortModels(models, getPreferredModel(this.provider));
    }

    if (this.strategy.requiresApiKey && !this.apiKey) {
      throw new Error("LLM API key is missing.");
    }

    if (
      this.provider !== "openai" &&
      this.provider !== "atlascloud" &&
      this.provider !== "litellm" &&
      this.provider !== "anthropic" &&
      this.provider !== "glm" &&
      this.provider !== "gemini" &&
      this.provider !== "ollama" &&
      this.provider !== "requesty" &&
      this.provider !== "api_route" &&
      this.provider !== "runcrate" &&
      this.provider !== "orcarouter"
    ) {
      return [];
    }

    const models = await (async () => {
      if (this.provider === "atlascloud") {
        return this.listAtlasCloudModels();
      }
      if (this.provider === "litellm") {
        return this.listLiteLlmModels();
      }
      if (this.provider === "openai") {
        return this.listOpenAiModels();
      }
      if (this.provider === "anthropic") {
        return this.listAnthropicModels();
      }
      if (this.provider === "gemini") {
        return this.listGeminiModels();
      }
      if (this.provider === "glm") {
        return this.listGlmModels();
      }
      if (this.provider === "requesty") {
        return this.listRequestyModels();
      }
      if (this.provider === "api_route") {
        const models = await this.listRequestyModels();
        return models.filter(
          (model) =>
            !/image|seedance|embedding|rerank|whisper|(?:^|[-/])(?:tts|asr)(?:[-/]|$)/i.test(
              model,
            ),
        );
      }
      if (this.provider === "runcrate") {
        return this.listRuncrateModels();
      }
      if (this.provider === "orcarouter") {
        return this.listRequestyModels();
      }
      return this.listOllamaModels();
    })();

    return sortModels(models, getPreferredModel(this.provider));
  }

  private async callCodexJson<T>(
    options: LlmRequestOptions<T>,
  ): Promise<LlmResponse<T>> {
    const { maxRetries = 0, retryDelayMs = 500, signal, jobId } = options;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (attempt > 0) {
          logger.info("LLM retry attempt", {
            jobId: jobId ?? "unknown",
            attempt,
            maxRetries,
          });
          await sleep(getRetryDelayMs(retryDelayMs, attempt));
        }

        const result = await this.codexClient.callJson({
          ...options,
          signal,
        });
        const parsed = parseJsonResponseForSchema<T>(
          result.text,
          options.jsonSchema,
          jobId,
        );
        return { success: true, data: parsed };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (attempt < maxRetries && shouldRetryAttempt({ message })) {
          logger.warn("Codex attempt failed, retrying", {
            jobId: jobId ?? "unknown",
            attempt: attempt + 1,
            maxRetries,
            message,
          });
          continue;
        }

        return { success: false, error: message };
      }
    }

    return { success: false, error: "All retry attempts failed" };
  }

  private async callGeminiCliJson<T>(
    options: LlmRequestOptions<T>,
  ): Promise<LlmResponse<T>> {
    const { maxRetries = 0, retryDelayMs = 500, signal, jobId } = options;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (attempt > 0) {
          logger.info("LLM retry attempt", {
            jobId: jobId ?? "unknown",
            attempt,
            maxRetries,
          });
          await sleep(getRetryDelayMs(retryDelayMs, attempt));
        }

        const result = await this.geminiCliClient.callJson({
          ...options,
          signal,
        });
        const parsed = parseJsonResponseForSchema<T>(
          result.text,
          options.jsonSchema,
          jobId,
        );
        return { success: true, data: parsed };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (attempt < maxRetries && shouldRetryAttempt({ message })) {
          logger.warn("Gemini CLI attempt failed, retrying", {
            jobId: jobId ?? "unknown",
            attempt: attempt + 1,
            maxRetries,
            message,
          });
          continue;
        }

        return { success: false, error: message };
      }
    }

    return { success: false, error: "All retry attempts failed" };
  }

  private async callClaudeCliJson<T>(
    options: LlmRequestOptions<T>,
  ): Promise<LlmResponse<T>> {
    const { maxRetries = 0, retryDelayMs = 500, signal, jobId } = options;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (attempt > 0) {
          logger.info("LLM retry attempt", {
            jobId: jobId ?? "unknown",
            attempt,
            maxRetries,
          });
          await sleep(getRetryDelayMs(retryDelayMs, attempt));
        }

        const result = await this.claudeCliClient.callJson({
          ...options,
          signal,
        });
        const parsed = parseJsonResponseForSchema<T>(
          result.text,
          options.jsonSchema,
          jobId,
        );
        return { success: true, data: parsed };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        if (attempt < maxRetries && shouldRetryAttempt({ message })) {
          logger.warn("Claude CLI attempt failed, retrying", {
            jobId: jobId ?? "unknown",
            attempt: attempt + 1,
            maxRetries,
            message,
          });
          continue;
        }

        return { success: false, error: message };
      }
    }

    return { success: false, error: "All retry attempts failed" };
  }

  private async tryMode<T>(args: {
    mode: ResponseMode;
    model: string;
    messages: LlmRequestOptions<T>["messages"];
    jsonSchema: JsonSchemaDefinition;
    maxRetries: number;
    retryDelayMs: number;
    jobId?: string;
    signal?: AbortSignal;
  }): Promise<LlmResponse<T>> {
    const {
      mode,
      model: rawModel,
      messages,
      jsonSchema,
      maxRetries,
      retryDelayMs,
      signal,
    } = args;
    const jobId = args.jobId;
    const model = normalizeModelForProvider(this.provider, rawModel);
    let lastRetryAfterMs: number | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (attempt > 0) {
          const delayMs = getRetryDelayMs(
            retryDelayMs,
            attempt,
            lastRetryAfterMs,
          );
          logger.info("LLM retry attempt", {
            jobId: jobId ?? "unknown",
            attempt,
            maxRetries,
            delayMs,
            retryAfterMs: lastRetryAfterMs ?? "none",
          });
          await sleep(delayMs);
        }

        const { url, headers, body } = this.strategy.buildRequest({
          mode,
          baseUrl: this.baseUrl,
          apiKey: this.apiKey,
          model,
          messages,
          jsonSchema,
        });

        const response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal,
        });

        if (!response.ok) {
          const errorBody = await response.text().catch(() => "No error body");
          const parsedError = parseErrorMessage(errorBody);
          const detail = parsedError ? ` - ${truncate(parsedError, 400)}` : "";
          const err = new Error(
            `LLM API error: ${response.status}${detail}`,
          ) as LlmApiError;
          err.status = response.status;
          err.body = truncate(errorBody, 600);
          err.retryAfterMs = parseRetryAfterMs(
            response.headers?.get?.("retry-after"),
          );
          throw err;
        }

        const data = await response.json();
        const content = this.strategy.extractText(data);

        if (!content) {
          throw new Error(EMPTY_RESPONSE_ERROR);
        }

        const parsed = parseJsonResponseForSchema<T>(
          content,
          jsonSchema,
          jobId,
        );
        return { success: true, data: parsed };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = (error as LlmApiError).status;
        const body = (error as LlmApiError).body;
        lastRetryAfterMs = (error as LlmApiError).retryAfterMs;

        if (
          this.strategy.isCapabilityError({
            mode,
            status,
            body,
          })
        ) {
          return { success: false, error: `CAPABILITY:${message}` };
        }

        if (attempt < maxRetries && shouldRetryAttempt({ message, status })) {
          logger.warn("LLM attempt failed, retrying", {
            jobId: jobId ?? "unknown",
            attempt: attempt + 1,
            maxRetries,
            status: status ?? "no-status",
            message,
          });
          continue;
        }

        return { success: false, error: message };
      }
    }

    return { success: false, error: "All retry attempts failed" };
  }

  private async listOpenAiModels(): Promise<string[]> {
    const response = await fetch(joinUrl(this.baseUrl, "/v1/models"), {
      method: "GET",
      headers: buildHeaders({
        apiKey: this.apiKey,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `OpenAI returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      data?: Array<{ id?: string | null }>;
    };
    return (payload.data ?? [])
      .map((entry) => entry.id?.trim() ?? "")
      .filter(isOpenAiTextGenerationModel)
      .filter(Boolean);
  }

  private async listRuncrateModels(): Promise<string[]> {
    const response = await fetch(joinUrl(this.baseUrl, "/models"), {
      method: "GET",
      headers: buildHeaders({
        apiKey: this.apiKey,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `Runcrate returned ${response.status}.`);
    }

    // Each row lists its input and output modalities; keep the text-in,
    // text-out chat models and leave embedding, image, video and speech out.
    const payload = (await response.json()) as {
      data?: Array<{
        id?: string | null;
        input_modalities?: string[] | null;
        output_modalities?: string[] | null;
      }>;
    };
    return (payload.data ?? [])
      .filter(
        (entry) =>
          (entry.input_modalities ?? ["text"]).includes("text") &&
          (entry.output_modalities ?? ["text"]).includes("text"),
      )
      .map((entry) => entry.id?.trim() ?? "")
      .filter(Boolean);
  }

  private async listAtlasCloudModels(): Promise<string[]> {
    const response = await fetch(joinUrl(this.baseUrl, "/api/v1/models"), {
      method: "GET",
      headers: buildHeaders({
        apiKey: this.apiKey,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `Atlas Cloud returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      data?: Array<{
        id?: string | null;
        type?: string | null;
        display_console?: boolean | null;
      }>;
    };
    return (payload.data ?? [])
      .filter(
        (entry) =>
          entry.type?.trim().toLowerCase() === "text" &&
          entry.display_console !== false,
      )
      .map((entry) => entry.id?.trim() ?? "")
      .filter(Boolean);
  }

  private async listLiteLlmModels(): Promise<string[]> {
    const baseUrl = normalizeLiteLlmBaseUrl(this.baseUrl);
    const headers = buildHeaders({
      apiKey: this.apiKey,
      provider: this.provider,
    });

    // /model/info carries each deployment's mode, so embedding, image and
    // audio models can be kept out of a picker that only needs chat models.
    // Keys scoped to specific models may not be allowed to read it, so fall
    // back to the OpenAI-compatible list.
    const infoResponse = await fetch(joinUrl(baseUrl, "/model/info"), {
      method: "GET",
      headers,
    }).catch(() => null);
    if (infoResponse?.ok) {
      const payload = (await infoResponse.json()) as {
        data?: Array<{
          model_name?: string | null;
          model_info?: { mode?: string | null } | null;
        }>;
      };
      const models = (payload.data ?? [])
        .filter((entry) => {
          const mode = entry.model_info?.mode?.trim().toLowerCase();
          return !mode || mode === "chat" || mode === "responses";
        })
        .map((entry) => entry.model_name?.trim() ?? "")
        .filter(Boolean);
      if (models.length > 0) return Array.from(new Set(models));
    }

    const response = await fetch(joinUrl(baseUrl, "/v1/models"), {
      method: "GET",
      headers,
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `LiteLLM returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      data?: Array<{ id?: string | null }>;
    };
    return (payload.data ?? [])
      .map((entry) => entry.id?.trim() ?? "")
      .filter(Boolean);
  }

  private async listAnthropicModels(): Promise<string[]> {
    const response = await fetch(joinUrl(this.baseUrl, "/v1/models"), {
      method: "GET",
      headers: buildHeaders({
        apiKey: this.apiKey,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `Anthropic returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      data?: Array<{ id?: string | null }>;
    };
    return (payload.data ?? [])
      .map((entry) => entry.id?.trim() ?? "")
      .filter(isAnthropicTextGenerationModel)
      .filter(Boolean);
  }

  private async listGeminiModels(): Promise<string[]> {
    const url = addQueryParam(
      joinUrl(this.baseUrl, "/v1beta/models"),
      "key",
      this.apiKey ?? "",
    );
    const response = await fetch(url, {
      method: "GET",
      headers: buildHeaders({
        apiKey: null,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `Gemini returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      models?: Array<{
        name?: string | null;
        supportedGenerationMethods?: string[] | null;
      }>;
    };
    return (payload.models ?? [])
      .filter((entry) =>
        entry.supportedGenerationMethods?.includes("generateContent"),
      )
      .map((entry) => {
        const normalized = normalizeGeminiModelName(entry.name ?? "");
        return normalized ? `google/${normalized}` : "";
      })
      .filter(isGeminiTextGenerationModel)
      .filter(Boolean);
  }

  private async listGlmModels(): Promise<string[]> {
    const base = this.baseUrl.replace(/\/+$/, "");
    const suffix = "/chat/completions";
    const modelsBase = base.endsWith(suffix)
      ? base.slice(0, -suffix.length)
      : base;
    const response = await fetch(joinUrl(modelsBase, "/models"), {
      method: "GET",
      headers: buildHeaders({
        apiKey: this.apiKey,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `GLM returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      data?: Array<{ id?: string | null }>;
    };
    return (payload.data ?? [])
      .map((entry) => entry.id?.trim() ?? "")
      .filter(isGlmTextGenerationModel)
      .filter(Boolean);
  }

  private async listRequestyModels(): Promise<string[]> {
    const response = await fetch(joinUrl(this.baseUrl, "/models"), {
      method: "GET",
      headers: buildHeaders({
        apiKey: this.apiKey,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      const providerName =
        this.provider === "api_route" ? "API Route" : "Requesty";
      throw new Error(detail || `${providerName} returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      data?: Array<{ id?: string | null }>;
    };
    return (payload.data ?? [])
      .map((entry) => entry.id?.trim() ?? "")
      .filter(Boolean);
  }

  private async listOllamaModels(): Promise<string[]> {
    const response = await fetch(joinUrl(this.baseUrl, "/api/tags"), {
      method: "GET",
      headers: buildHeaders({
        apiKey: null,
        provider: this.provider,
      }),
    });

    if (!response.ok) {
      const detail = await getResponseDetail(response);
      throw new Error(detail || `Ollama returned ${response.status}.`);
    }

    const payload = (await response.json()) as {
      models?: Array<{ name?: string | null; model?: string | null }>;
    };
    return (payload.models ?? [])
      .map((entry) => entry.name?.trim() || entry.model?.trim() || "")
      .filter(Boolean);
  }
}

function parseJsonResponseForSchema<T>(
  content: string,
  jsonSchema: JsonSchemaDefinition,
  jobId?: string,
): T {
  const parsed = parseJsonContent<unknown>(content, jobId);

  if (jsonSchema?.schema?.type !== "object") {
    return parsed as T;
  }

  if (isPlainJsonObject(parsed)) {
    return parsed as T;
  }

  if (
    Array.isArray(parsed) &&
    parsed.length === 1 &&
    isPlainJsonObject(parsed[0])
  ) {
    return parsed[0] as T;
  }

  const receivedType = Array.isArray(parsed)
    ? `array(length=${parsed.length})`
    : parsed === null
      ? "null"
      : typeof parsed;

  logger.error("LLM JSON response did not match expected object schema", {
    jobId: jobId ?? "unknown",
    schemaName: jsonSchema.name,
    receivedType,
  });

  throw new Error(
    `Failed to parse JSON response: expected a JSON object, received ${receivedType}`,
  );
}

function normalizeProvider(
  raw: string | null,
  baseUrl: string | null,
): LlmProvider {
  const normalized = normalizeProviderName(raw);
  if (normalized === "openai_compatible") {
    if (
      baseUrl?.includes("localhost:1234") ||
      baseUrl?.includes("127.0.0.1:1234")
    ) {
      return "lmstudio";
    }
    return "openai_compatible";
  }
  if (normalized === "openai") return "openai";
  if (normalized === "atlascloud" || normalized === "atlas_cloud") {
    return "atlascloud";
  }
  if (normalized === "litellm" || normalized === "litellm_proxy") {
    return "litellm";
  }
  if (normalized === "anthropic" || normalized === "claude") {
    return "anthropic";
  }
  if (normalized === "glm") return "glm";
  if (normalized === "gemini") return "gemini";
  if (normalized === "gemini_cli") return "gemini_cli";
  if (normalized === "claude_cli") return "claude_cli";
  if (normalized === "lmstudio") return "lmstudio";
  if (normalized === "ollama") return "ollama";
  if (normalized === "codex") return "codex";
  if (normalized === "requesty") return "requesty";
  if (normalized === "api_route") return "api_route";
  if (normalized === "runcrate") return "runcrate";
  if (normalized === "orcarouter") return "orcarouter";
  if (normalized && normalized !== "openrouter") {
    logger.warn("Unknown LLM provider, defaulting to openrouter", {
      normalized,
    });
  }
  return "openrouter";
}

function normalizeProviderName(raw: string | null): string | undefined {
  const normalized = raw?.trim().toLowerCase().replace(/[-.]/g, "_");
  if (!normalized) return normalized;
  return mapGlmProviderAlias(normalized);
}

function providerUsesConfiguredBaseUrl(provider: LlmProvider): boolean {
  return (
    provider === "litellm" ||
    provider === "lmstudio" ||
    provider === "ollama" ||
    provider === "openai_compatible" ||
    provider === "glm"
  );
}

function isCliProvider(provider: LlmProvider): boolean {
  return (
    provider === "codex" ||
    provider === "gemini_cli" ||
    provider === "claude_cli"
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeModelForProvider(
  provider: LlmProvider,
  model: string,
): string {
  if (provider !== "gemini" && provider !== "gemini_cli") return model;
  return normalizeGeminiModelName(model) || model;
}

function normalizeGeminiModelName(value: string): string {
  return value
    .trim()
    .replace(/^models\//, "")
    .replace(/^google\//, "");
}

function getPreferredModel(provider: LlmProvider): string | null {
  if (provider === "api_route") return "gpt-6.1-sol";
  if (provider === "runcrate") return "deepseek-ai/DeepSeek-V4.1-Flash";
  if (provider === "atlascloud") return "deepseek-ai/deepseek-v3.2";
  if (provider === "openai") return "gpt-5.4-mini";
  if (provider === "anthropic") return "claude-sonnet-4-6";
  if (provider === "glm") return "glm-5.1";
  if (provider === "gemini" || provider === "gemini_cli") {
    return "google/gemini-3-flash-preview";
  }
  if (provider === "claude_cli") return "claude-sonnet-5";
  return null;
}

function isOpenAiTextGenerationModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return false;

  const blockedPatterns = [
    "audio",
    "embedding",
    "image",
    "moderation",
    "realtime",
    "search",
    "similarity",
    "transcribe",
    "transcription",
    "tts",
    "vision",
    "whisper",
    "computer-use",
    "dall-e",
    "babbage",
    "davinci",
    "omni-moderation",
  ];
  if (blockedPatterns.some((pattern) => normalized.includes(pattern))) {
    return false;
  }

  return /^(gpt|o1|o3|o4|chatgpt|codex)/.test(normalized);
}

function isAnthropicTextGenerationModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized.startsWith("claude-");
}

function isGeminiTextGenerationModel(model: string): boolean {
  const normalized = normalizeGeminiModelName(model).toLowerCase();
  if (!normalized) return false;
  if (!normalized.startsWith("gemini")) return false;

  const blockedPatterns = ["embedding", "aqa", "vision", "image", "tts"];
  return !blockedPatterns.some((pattern) => normalized.includes(pattern));
}

function isGlmTextGenerationModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  if (!normalized) return false;

  const blockedPatterns = [
    "embedding",
    "image",
    "tts",
    "asr",
    "speech",
    "audio",
    "tokenizer",
  ];
  if (blockedPatterns.some((pattern) => normalized.includes(pattern))) {
    return false;
  }

  return normalized.startsWith("glm") || normalized.startsWith("charglm");
}

function sortModels(models: string[], preferredModel: string | null): string[] {
  const unique = Array.from(
    new Set(models.map((model) => model.trim())),
  ).filter(Boolean);
  unique.sort((left, right) => left.localeCompare(right));
  if (!preferredModel) return unique;

  const preferredIndex = unique.indexOf(preferredModel);
  if (preferredIndex <= 0) return unique;

  const [preferred] = unique.splice(preferredIndex, 1);
  return [preferred, ...unique];
}
