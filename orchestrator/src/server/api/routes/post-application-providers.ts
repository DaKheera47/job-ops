import { randomUUID } from "node:crypto";
import { badRequest, serviceUnavailable, upstreamError } from "@infra/errors";
import { asyncRoute, fail, ok } from "@infra/http";
import { logger } from "@infra/logger";
import { resolveRequestOrigin } from "@server/infra/request-origin";
import {
  fetchWithTimeout,
  O365_HTTP_TIMEOUT_MS,
  O365_OAUTH_SCOPE,
} from "@server/services/post-application/ingestion/o365-api";
import { executePostApplicationProviderAction } from "@server/services/post-application/providers";
import { getPrivateDataScope } from "@server/tenancy/private-scope";
import {
  POST_APPLICATION_PROVIDER_ACTIONS,
  POST_APPLICATION_PROVIDERS,
  type PostApplicationProvider,
} from "@shared/types";
import { type Request, type Response, Router } from "express";
import { z } from "zod";

const providerActionParamsSchema = z.object({
  provider: z.enum(POST_APPLICATION_PROVIDERS),
  action: z.enum(POST_APPLICATION_PROVIDER_ACTIONS),
});

const accountBodySchema = z.object({
  accountKey: z.string().min(1).max(255).optional(),
});

const connectBodySchema = accountBodySchema.extend({
  payload: z.record(z.string(), z.unknown()).optional(),
});

const syncBodySchema = accountBodySchema.extend({
  maxMessages: z.number().int().min(1).max(500).optional(),
  searchDays: z.number().int().min(1).max(365).optional(),
});

const oauthStartQuerySchema = z.object({
  accountKey: z.string().min(1).max(255).optional(),
});

const oauthExchangeBodySchema = z.object({
  accountKey: z.string().min(1).max(255).optional(),
  state: z.string().min(1),
  code: z.string().min(1),
});

export const postApplicationProvidersRouter = Router();

const GMAIL_OAUTH_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const oauthStateStore = new Map<
  string,
  {
    provider: PostApplicationProvider;
    accountKey: string;
    tenantId: string;
    userId: string | null;
    redirectUri: string;
    createdAt: number;
  }
>();

function getOauthStateTtlMs(): number {
  const parsed = Number.parseInt(
    process.env.POST_APPLICATION_OAUTH_STATE_TTL_MS ?? "",
    10,
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10 * 60 * 1000;
}

function getOauthStateMaxEntries(): number {
  const parsed = Number.parseInt(
    process.env.POST_APPLICATION_OAUTH_STATE_MAX_ENTRIES ?? "",
    10,
  );
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1000;
}

function cleanupOauthState(): void {
  const now = Date.now();
  const ttlMs = getOauthStateTtlMs();
  for (const [state, entry] of oauthStateStore.entries()) {
    if (now - entry.createdAt > ttlMs) {
      oauthStateStore.delete(state);
    }
  }
}

function enforceOauthStateStoreLimit(): void {
  const maxEntries = getOauthStateMaxEntries();
  if (oauthStateStore.size < maxEntries) return;

  const overflowCount = oauthStateStore.size - maxEntries + 1;
  const sortedEntries = Array.from(oauthStateStore.entries()).sort(
    (a, b) => a[1].createdAt - b[1].createdAt,
  );
  for (const [state] of sortedEntries.slice(0, overflowCount)) {
    oauthStateStore.delete(state);
  }
  logger.warn("Evicted OAuth states to enforce memory limit", {
    route: "post-application/providers/gmail/oauth/start",
    oauthStateMaxEntries: maxEntries,
    evictedCount: overflowCount,
    remaining: oauthStateStore.size,
  });
}

function setOauthState(
  state: string,
  entry: {
    provider: PostApplicationProvider;
    accountKey: string;
    tenantId: string;
    userId: string | null;
    redirectUri: string;
    createdAt: number;
  },
): void {
  cleanupOauthState();
  enforceOauthStateStoreLimit();
  oauthStateStore.set(state, entry);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function resolveGmailOauthConfig(req: Request): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = asNonEmptyString(process.env.GMAIL_OAUTH_CLIENT_ID);
  const clientSecret = asNonEmptyString(process.env.GMAIL_OAUTH_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    throw serviceUnavailable(
      "Gmail OAuth is not configured. Missing GMAIL_OAUTH_CLIENT_ID or GMAIL_OAUTH_CLIENT_SECRET.",
    );
  }

  const configuredRedirectUri = asNonEmptyString(
    process.env.GMAIL_OAUTH_REDIRECT_URI,
  );
  const origin = `${req.protocol}://${req.get("host")}`;
  const redirectUri = configuredRedirectUri ?? `${origin}/oauth/gmail/callback`;

  return {
    clientId,
    clientSecret,
    redirectUri,
  };
}

async function exchangeGmailAuthorizationCode(args: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}): Promise<{
  refreshToken: string;
  accessToken?: string;
  expiryDate?: number;
  scope?: string;
  tokenType?: string;
}> {
  const body = new URLSearchParams({
    code: args.code,
    client_id: args.clientId,
    client_secret: args.clientSecret,
    redirect_uri: args.redirectUri,
    grant_type: "authorization_code",
  });

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    throw upstreamError("Google OAuth token exchange failed.");
  }

  const refreshToken = asNonEmptyString(data.refresh_token);
  if (!refreshToken) {
    throw upstreamError(
      "Google OAuth exchange did not return a refresh token. Re-consent is required.",
    );
  }

  const accessToken = asNonEmptyString(data.access_token) ?? undefined;
  const expiryIn = Number(data.expires_in);
  return {
    refreshToken,
    ...(accessToken ? { accessToken } : {}),
    ...(Number.isFinite(expiryIn)
      ? { expiryDate: Date.now() + expiryIn * 1000 }
      : {}),
    ...(asNonEmptyString(data.scope) ? { scope: String(data.scope) } : {}),
    ...(asNonEmptyString(data.token_type)
      ? { tokenType: String(data.token_type) }
      : {}),
  };
}

async function fetchGmailUserProfile(accessToken: string): Promise<{
  email?: string;
  displayName?: string;
}> {
  const response = await fetch(
    "https://www.googleapis.com/oauth2/v2/userinfo",
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );

  if (!response.ok) return {};
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  const email = asNonEmptyString(data.email) ?? undefined;
  const displayName =
    asNonEmptyString(data.name) ??
    asNonEmptyString(data.given_name) ??
    undefined;
  return {
    ...(email ? { email } : {}),
    ...(displayName ? { displayName } : {}),
  };
}

postApplicationProvidersRouter.get(
  "/providers/gmail/oauth/start",
  asyncRoute(async (req: Request, res: Response) => {
    try {
      cleanupOauthState();
      const parsed = oauthStartQuerySchema.parse(req.query);
      const accountKey = parsed.accountKey ?? "default";
      const oauth = resolveGmailOauthConfig(req);
      const state = randomUUID();
      const scope = getPrivateDataScope();

      setOauthState(state, {
        provider: "gmail",
        accountKey,
        tenantId: scope.tenantId,
        userId: scope.enforceUserIsolation ? scope.userId : null,
        redirectUri: oauth.redirectUri,
        createdAt: Date.now(),
      });

      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authUrl.searchParams.set("client_id", oauth.clientId);
      authUrl.searchParams.set("redirect_uri", oauth.redirectUri);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("scope", GMAIL_OAUTH_SCOPE);
      authUrl.searchParams.set("access_type", "offline");
      authUrl.searchParams.set("prompt", "consent");
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("include_granted_scopes", "true");

      ok(res, {
        provider: "gmail",
        accountKey,
        authorizationUrl: authUrl.toString(),
        state,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        fail(res, badRequest(error.message, error.flatten()));
        return;
      }
      throw error;
    }
  }),
);

postApplicationProvidersRouter.post(
  "/providers/gmail/oauth/exchange",
  asyncRoute(async (req: Request, res: Response) => {
    try {
      cleanupOauthState();
      const body = oauthExchangeBodySchema.parse(req.body ?? {});
      const accountKey = body.accountKey ?? "default";
      const oauthState = oauthStateStore.get(body.state);

      if (!oauthState) {
        fail(res, badRequest("OAuth state is invalid or expired."));
        return;
      }
      oauthStateStore.delete(body.state);

      if (oauthState.provider !== "gmail") {
        fail(res, badRequest("OAuth state/provider mismatch."));
        return;
      }
      if (oauthState.accountKey !== accountKey) {
        fail(res, badRequest("OAuth state/account mismatch."));
        return;
      }
      const scope = getPrivateDataScope();
      if (oauthState.tenantId !== scope.tenantId) {
        fail(res, badRequest("OAuth state/workspace mismatch."));
        return;
      }
      if (scope.enforceUserIsolation && oauthState.userId !== scope.userId) {
        fail(res, badRequest("OAuth state/user mismatch."));
        return;
      }

      const oauth = resolveGmailOauthConfig(req);
      const tokenPayload = await exchangeGmailAuthorizationCode({
        code: body.code,
        redirectUri: oauthState.redirectUri,
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret,
      });
      const profile = tokenPayload.accessToken
        ? await fetchGmailUserProfile(tokenPayload.accessToken)
        : {};

      const response = await executePostApplicationProviderAction({
        provider: "gmail",
        action: "connect",
        accountKey,
        connectPayload: {
          accountKey,
          payload: {
            ...tokenPayload,
            ...profile,
          },
        },
        syncPayload: undefined,
        initiatedBy: null,
      });

      ok(res, response);
    } catch (error) {
      if (error instanceof z.ZodError) {
        fail(res, badRequest(error.message, error.flatten()));
        return;
      }
      throw error;
    }
  }),
);

function resolveO365OauthConfig(req: Request): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  azureTenantId: string;
} {
  const clientId = asNonEmptyString(process.env.O365_OAUTH_CLIENT_ID);
  const clientSecret = asNonEmptyString(process.env.O365_OAUTH_CLIENT_SECRET);
  if (!clientId || !clientSecret) {
    throw serviceUnavailable(
      "O365 OAuth is not configured. Missing O365_OAUTH_CLIENT_ID or O365_OAUTH_CLIENT_SECRET.",
    );
  }

  const configuredRedirectUri = asNonEmptyString(
    process.env.O365_OAUTH_REDIRECT_URI,
  );
  const origin = resolveRequestOrigin(req);
  if (!configuredRedirectUri && !origin) {
    throw serviceUnavailable(
      "Cannot determine OAuth redirect URI: request origin is unavailable. Set JOBOPS_PUBLIC_BASE_URL or O365_OAUTH_REDIRECT_URI.",
    );
  }
  const redirectUri = configuredRedirectUri ?? `${origin}/oauth/o365/callback`;
  const azureTenantId =
    asNonEmptyString(process.env.O365_OAUTH_TENANT_ID) ?? "common";

  return {
    clientId,
    clientSecret,
    redirectUri,
    azureTenantId,
  };
}

async function exchangeO365AuthorizationCode(args: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  azureTenantId: string;
}): Promise<{
  refreshToken: string;
  accessToken?: string;
  expiryDate?: number;
  scope?: string;
  tokenType?: string;
}> {
  const body = new URLSearchParams({
    code: args.code,
    client_id: args.clientId,
    client_secret: args.clientSecret,
    redirect_uri: args.redirectUri,
    grant_type: "authorization_code",
    scope: O365_OAUTH_SCOPE,
  });

  const response = await fetchWithTimeout(
    `https://login.microsoftonline.com/${args.azureTenantId}/oauth2/v2.0/token`,
    {
      timeoutMs: O365_HTTP_TIMEOUT_MS,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      },
    },
  );
  const data = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok) {
    const upstreamOAuthError = asNonEmptyString(data.error);
    const upstreamOAuthErrorDescription = asNonEmptyString(
      data.error_description,
    );
    const messageParts = [
      `Microsoft OAuth token exchange failed with status ${response.status}.`,
      ...(upstreamOAuthError ? [`error: ${upstreamOAuthError}.`] : []),
      ...(upstreamOAuthErrorDescription
        ? [`error_description: ${upstreamOAuthErrorDescription}`]
        : []),
    ];
    throw upstreamError(messageParts.join(" "));
  }

  const refreshToken = asNonEmptyString(data.refresh_token);
  if (!refreshToken) {
    throw upstreamError(
      "Microsoft OAuth exchange did not return a refresh token. Re-consent is required.",
    );
  }

  const accessToken = asNonEmptyString(data.access_token) ?? undefined;
  const expiryIn = Number(data.expires_in);
  return {
    refreshToken,
    ...(accessToken ? { accessToken } : {}),
    ...(Number.isFinite(expiryIn)
      ? { expiryDate: Date.now() + expiryIn * 1000 }
      : {}),
    ...(asNonEmptyString(data.scope) ? { scope: String(data.scope) } : {}),
    ...(asNonEmptyString(data.token_type)
      ? { tokenType: String(data.token_type) }
      : {}),
  };
}

async function fetchO365UserProfile(accessToken: string): Promise<{
  email?: string;
  displayName?: string;
}> {
  try {
    const response = await fetchWithTimeout(
      "https://graph.microsoft.com/v1.0/me",
      {
        timeoutMs: O365_HTTP_TIMEOUT_MS,
        init: {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      },
    );

    if (!response.ok) return {};
    const data = (await response.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const email =
      asNonEmptyString(data.mail) ??
      asNonEmptyString(data.userPrincipalName) ??
      undefined;
    const displayName = asNonEmptyString(data.displayName) ?? undefined;
    return {
      ...(email ? { email } : {}),
      ...(displayName ? { displayName } : {}),
    };
  } catch (error) {
    logger.warn("O365 profile enrichment failed during oauth exchange", {
      route: "post-application/providers/o365/oauth/exchange",
      error: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
}

postApplicationProvidersRouter.get(
  "/providers/o365/oauth/start",
  asyncRoute(async (req: Request, res: Response) => {
    try {
      cleanupOauthState();
      const parsed = oauthStartQuerySchema.parse(req.query);
      const accountKey = parsed.accountKey ?? "default";
      const oauth = resolveO365OauthConfig(req);
      const state = randomUUID();

      const scope = getPrivateDataScope();
      setOauthState(state, {
        provider: "o365",
        accountKey,
        tenantId: scope.tenantId,
        userId: scope.enforceUserIsolation ? scope.userId : null,
        redirectUri: oauth.redirectUri,
        createdAt: Date.now(),
      });

      const authUrl = new URL(
        `https://login.microsoftonline.com/${oauth.azureTenantId}/oauth2/v2.0/authorize`,
      );
      authUrl.searchParams.set("client_id", oauth.clientId);
      authUrl.searchParams.set("redirect_uri", oauth.redirectUri);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("scope", O365_OAUTH_SCOPE);
      authUrl.searchParams.set("response_mode", "query");
      authUrl.searchParams.set("prompt", "consent");
      authUrl.searchParams.set("state", state);

      ok(res, {
        provider: "o365",
        accountKey,
        authorizationUrl: authUrl.toString(),
        state,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        fail(res, badRequest(error.message, error.flatten()));
        return;
      }
      throw error;
    }
  }),
);

postApplicationProvidersRouter.post(
  "/providers/o365/oauth/exchange",
  asyncRoute(async (req: Request, res: Response) => {
    try {
      cleanupOauthState();
      const body = oauthExchangeBodySchema.parse(req.body ?? {});
      const accountKey = body.accountKey ?? "default";
      const oauthState = oauthStateStore.get(body.state);

      if (!oauthState) {
        fail(res, badRequest("OAuth state is invalid or expired."));
        return;
      }
      oauthStateStore.delete(body.state);

      if (oauthState.provider !== "o365") {
        fail(res, badRequest("OAuth state/provider mismatch."));
        return;
      }
      if (oauthState.accountKey !== accountKey) {
        fail(res, badRequest("OAuth state/account mismatch."));
        return;
      }
      const scope = getPrivateDataScope();
      if (oauthState.tenantId !== scope.tenantId) {
        fail(res, badRequest("OAuth state/workspace mismatch."));
        return;
      }
      if (scope.enforceUserIsolation && oauthState.userId !== scope.userId) {
        fail(res, badRequest("OAuth state/user mismatch."));
        return;
      }

      const oauth = resolveO365OauthConfig(req);
      const tokenPayload = await exchangeO365AuthorizationCode({
        code: body.code,
        redirectUri: oauthState.redirectUri,
        clientId: oauth.clientId,
        clientSecret: oauth.clientSecret,
        azureTenantId: oauth.azureTenantId,
      });
      const profile = tokenPayload.accessToken
        ? await fetchO365UserProfile(tokenPayload.accessToken)
        : {};

      const response = await executePostApplicationProviderAction({
        provider: "o365",
        action: "connect",
        accountKey,
        connectPayload: {
          accountKey,
          payload: {
            ...tokenPayload,
            ...profile,
          },
        },
        syncPayload: undefined,
        initiatedBy: null,
      });

      ok(res, response);
    } catch (error) {
      if (error instanceof z.ZodError) {
        fail(res, badRequest(error.message, error.flatten()));
        return;
      }
      throw error;
    }
  }),
);

postApplicationProvidersRouter.post(
  "/providers/:provider/actions/:action",
  asyncRoute(async (req: Request, res: Response) => {
    let provider: (typeof POST_APPLICATION_PROVIDERS)[number];
    let action: (typeof POST_APPLICATION_PROVIDER_ACTIONS)[number];

    try {
      const parsedParams = providerActionParamsSchema.parse(req.params);
      provider = parsedParams.provider;
      action = parsedParams.action;
    } catch (error) {
      if (error instanceof z.ZodError) {
        fail(res, badRequest(error.message, error.flatten()));
        return;
      }
      throw error;
    }

    let accountKey: string;
    let connectPayload:
      | {
          accountKey?: string;
          payload?: Record<string, unknown>;
        }
      | undefined;
    let syncPayload:
      | {
          accountKey?: string;
          maxMessages?: number;
          searchDays?: number;
        }
      | undefined;

    try {
      if (action === "connect") {
        const parsedBody = connectBodySchema.parse(req.body ?? {});
        accountKey = parsedBody.accountKey ?? "default";
        connectPayload = {
          ...(parsedBody.accountKey
            ? { accountKey: parsedBody.accountKey }
            : {}),
          ...(parsedBody.payload ? { payload: parsedBody.payload } : {}),
        };
      } else if (action === "sync") {
        const parsedBody = syncBodySchema.parse(req.body ?? {});
        accountKey = parsedBody.accountKey ?? "default";
        syncPayload = {
          ...(parsedBody.accountKey
            ? { accountKey: parsedBody.accountKey }
            : {}),
          ...(typeof parsedBody.maxMessages === "number"
            ? { maxMessages: parsedBody.maxMessages }
            : {}),
          ...(typeof parsedBody.searchDays === "number"
            ? { searchDays: parsedBody.searchDays }
            : {}),
        };
      } else {
        const parsedBody = accountBodySchema.parse(req.body ?? {});
        accountKey = parsedBody.accountKey ?? "default";
      }
    } catch (error) {
      if (error instanceof z.ZodError) {
        fail(res, badRequest(error.message, error.flatten()));
        return;
      }
      throw error;
    }

    const response = await executePostApplicationProviderAction({
      provider,
      action,
      accountKey,
      connectPayload,
      syncPayload,
      initiatedBy: null,
    });

    ok(res, response);
  }),
);
