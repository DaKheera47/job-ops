import {
  AppError,
  badRequest,
  conflict,
  notFound,
  requestTimeout,
  serviceUnavailable,
} from "@infra/errors";
import { fail, ok, okWithMeta } from "@infra/http";
import { logger } from "@infra/logger";
import { runWithRequestContext } from "@infra/request-context";
import { sanitizeUnknown } from "@infra/sanitize";
import { setupSse, startSseHeartbeat, writeSseData } from "@infra/sse";
import { isDemoMode } from "@server/config/demo";
import {
  type ExtractorRegistry,
  getExtractorRegistry,
} from "@server/extractors/registry";
import {
  beginPipelineChallengeSolve,
  cancelPipelineChallengeSource,
  getPendingChallenges,
  getPipelineStatus,
  getProgress,
  requestPipelineCancel,
  resolvePipelineChallenge,
  resumePipelineScoring,
  runPipeline,
  skipPipelineChallengeSearch,
  subscribeToProgress,
} from "@server/pipeline/index";
import { scoreJobsStep } from "@server/pipeline/steps/score-jobs";
import * as jobsRepo from "@server/repositories/jobs";
import * as pipelineRepo from "@server/repositories/pipeline";
import * as pipelineSearchPresetsRepo from "@server/repositories/pipeline-search-presets";
import { trackCanonicalActivationEvent } from "@server/services/activation-funnel";
import {
  buildChallengeViewerUrl,
  createChallengeViewerSession,
  ensureChallengeViewer,
  revokeChallengeViewerSessions,
} from "@server/services/challenge-viewer";
import { simulatePipelineRun } from "@server/services/demo-simulator";
import {
  closeHiringCafeBrowser,
  hasHiringCafeBrowserChallenge,
  readHiringCafeBrowserPage,
  waitForHiringCafeBrowserChallenge,
} from "@server/services/hiring-cafe-browser";
import { reserveHostedUsage } from "@server/services/hosted-usage";
import { planPipelineSearch } from "@server/services/pipeline-search-plan";
import { ensurePipelineSearchTerms } from "@server/services/pipeline-search-terms";
import { getProfile } from "@server/services/profile";
import {
  resolveCountryAtPoint,
  resolveNearbyPlaceNames,
} from "@server/services/proximity-search";
import {
  getPrivateCloudflareCookieStorageDir,
  getPrivateDataScope,
} from "@server/tenancy/private-scope";
import { PIPELINE_EXTRACTOR_SOURCE_IDS } from "@shared/extractors";
import {
  createLocationIntent,
  planLocationSources,
} from "@shared/location-intelligence.js";
import {
  LOCATION_INPUT_MODE_VALUES,
  LOCATION_MATCH_STRICTNESS_VALUES,
  LOCATION_SEARCH_SCOPE_VALUES,
} from "@shared/location-preferences.js";
import type {
  PipelineProgressState,
  PipelineStatusResponse,
} from "@shared/types";
import {
  MAX_PIPELINE_RUN_BUDGET,
  normalizePipelineRunBudget,
} from "@shared/types";
import { type Request, type Response, Router } from "express";
import { z } from "zod";

export const pipelineRouter = Router();
const WORKPLACE_TYPE_VALUES = ["remote", "hybrid", "onsite"] as const;
const pipelineSourceSchema = z.enum(
  PIPELINE_EXTRACTOR_SOURCE_IDS as [
    (typeof PIPELINE_EXTRACTOR_SOURCE_IDS)[number],
    ...(typeof PIPELINE_EXTRACTOR_SOURCE_IDS)[number][],
  ],
);
const pipelineRunBudgetSchema = z
  .number()
  .int()
  .max(MAX_PIPELINE_RUN_BUDGET)
  .transform(normalizePipelineRunBudget);
const locationCountrySchema = z.object({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
});
const locationAreaSchema = locationCountrySchema.extend({
  radiusMiles: z.number().int().min(1).max(200),
});

function toSelectedSourcesValue(
  sources: readonly string[] | undefined,
): string | undefined {
  if (!Array.isArray(sources) || sources.length === 0) return undefined;
  return [...sources]
    .sort((left, right) => left.localeCompare(right))
    .join("|");
}

function resolveRequestOrigin(req: Request): string | null {
  const configuredBaseUrl = process.env.JOBOPS_PUBLIC_BASE_URL?.trim();
  if (configuredBaseUrl) {
    try {
      const parsed = new URL(configuredBaseUrl);
      if (parsed.protocol && parsed.host) {
        return `${parsed.protocol}//${parsed.host}`;
      }
    } catch {
      // Ignore invalid env and fall back to request-derived origin.
    }
  }

  const trustProxy = Boolean(req.app?.get("trust proxy"));
  let protocol = (req.protocol || "").trim();
  let host = (req.header("host") || "").trim();

  if (trustProxy) {
    const forwardedProto =
      req.header("x-forwarded-proto")?.split(",")[0]?.trim() ?? "";
    const forwardedHost =
      req.header("x-forwarded-host")?.split(",")[0]?.trim() ?? "";
    if (forwardedProto) protocol = forwardedProto;
    if (forwardedHost) host = forwardedHost;
  }

  if (!host || !protocol) return null;
  return `${protocol}://${host}`;
}

/**
 * GET /api/pipeline/status - Get pipeline status
 */
pipelineRouter.get("/status", async (_req: Request, res: Response) => {
  try {
    const { isRunning } = getPipelineStatus();
    const lastRun = await pipelineRepo.getLatestPipelineRun();
    const data: PipelineStatusResponse = {
      isRunning,
      lastRun,
      nextScheduledRun: null,
    };
    ok(res, data);
  } catch (error) {
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

pipelineRouter.post(
  "/location-country",
  async (req: Request, res: Response) => {
    try {
      const point = locationCountrySchema.parse(req.body);
      const country = await resolveCountryAtPoint(point);
      ok(res, { country });
    } catch (error) {
      fail(
        res,
        error instanceof z.ZodError
          ? badRequest("Invalid map point.", error.flatten())
          : serviceUnavailable(
              "Unable to detect the country at the selected map point.",
            ),
      );
    }
  },
);

pipelineRouter.post(
  "/location-area-preview",
  async (req: Request, res: Response) => {
    try {
      const proximity = locationAreaSchema.parse(req.body);
      const locations = await resolveNearbyPlaceNames(proximity);
      ok(res, { locations });
    } catch (error) {
      fail(
        res,
        error instanceof z.ZodError
          ? badRequest("Invalid map area.", error.flatten())
          : serviceUnavailable("Unable to preview locations in this map area."),
      );
    }
  },
);

/**
 * GET /api/pipeline/progress/snapshot - Get the current pipeline progress state
 */
pipelineRouter.get("/progress/snapshot", (_req: Request, res: Response) => {
  try {
    const data: PipelineProgressState = getProgress();
    ok(res, data);
  } catch (error) {
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

/**
 * GET /api/pipeline/progress - Server-Sent Events endpoint for live progress
 */
pipelineRouter.get("/progress", (req: Request, res: Response) => {
  setupSse(res, {
    cacheControl: "no-cache, no-transform",
    disableBuffering: true,
    flushHeaders: true,
  });

  // Send initial progress
  const sendProgress = (data: unknown) => {
    writeSseData(res, data);
  };

  // Subscribe to progress updates
  const unsubscribe = subscribeToProgress(sendProgress);

  // Send heartbeat every 30 seconds to keep connection alive
  const stopHeartbeat = startSseHeartbeat(res);

  // Cleanup on close
  req.on("close", () => {
    stopHeartbeat();
    unsubscribe();
  });
});

/**
 * GET /api/pipeline/runs - Get recent pipeline runs
 */
pipelineRouter.get("/runs", async (_req: Request, res: Response) => {
  try {
    const runs = await pipelineRepo.getRecentPipelineRuns(20);
    ok(res, runs);
  } catch (error) {
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

const pipelineSearchPresetConfigSchema = z.object({
  searchTerms: z.array(z.string().trim().min(1).max(200)).min(1).max(100),
  sources: z.array(pipelineSourceSchema).min(1),
  country: z.string().trim().max(100),
  cityLocations: z.array(z.string().trim().min(1).max(100)).max(25),
  locationMode: z.enum(LOCATION_INPUT_MODE_VALUES).optional(),
  proximity: z
    .object({
      latitude: z.number().finite().min(-90).max(90),
      longitude: z.number().finite().min(-180).max(180),
      radiusMiles: z.number().int().min(1).max(200),
    })
    .nullable()
    .optional(),
  workplaceTypes: z.array(z.enum(WORKPLACE_TYPE_VALUES)).min(1).max(3),
  searchScope: z.enum(LOCATION_SEARCH_SCOPE_VALUES),
  matchStrictness: z.enum(LOCATION_MATCH_STRICTNESS_VALUES),
  topN: z.number().int().min(1).max(50),
  minSuitabilityScore: z.number().int().min(0).max(100),
  runBudget: pipelineRunBudgetSchema,
  scoringInstructions: z.string().trim().max(4000).optional().default(""),
  automaticPresetId: z
    .enum(["fast", "balanced", "detailed", "custom"])
    .optional(),
  // Optional per-#621 Watchlist source selection persisted with the preset.
  // Omitted = legacy behavior (include every saved Watchlist source).
  watchlistSelectedSourceIds: z
    .array(z.string().min(1).max(128))
    .max(200)
    .optional(),
});

const createPipelineSearchPresetSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    config: pipelineSearchPresetConfigSchema,
  })
  .strict();

const updatePipelineSearchPresetSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    config: pipelineSearchPresetConfigSchema.optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.config !== undefined, {
    message: "Provide a name or config update",
  });

const pipelineSearchPlanSchema = z
  .object({
    prompt: z.string().trim().min(1).max(2000),
    currentConfig: pipelineSearchPresetConfigSchema,
  })
  .strict();

pipelineRouter.get("/search-presets", async (_req: Request, res: Response) => {
  try {
    ok(res, {
      searches: await pipelineSearchPresetsRepo.listPipelineSearchPresets(),
    });
  } catch (error) {
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

pipelineRouter.post("/search-presets", async (req: Request, res: Response) => {
  try {
    const input = createPipelineSearchPresetSchema.parse(req.body);
    if (
      await pipelineSearchPresetsRepo.pipelineSearchPresetNameExists({
        name: input.name,
      })
    ) {
      return fail(
        res,
        conflict("A saved search with this name already exists"),
      );
    }

    ok(
      res,
      await pipelineSearchPresetsRepo.createPipelineSearchPreset(input),
      201,
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return fail(res, badRequest(error.message, error.flatten()));
    }
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

pipelineRouter.patch(
  "/search-presets/:id",
  async (req: Request, res: Response) => {
    try {
      const input = updatePipelineSearchPresetSchema.parse(req.body);
      if (
        input.name !== undefined &&
        (await pipelineSearchPresetsRepo.pipelineSearchPresetNameExists({
          name: input.name,
          excludingId: req.params.id,
        }))
      ) {
        return fail(
          res,
          conflict("A saved search with this name already exists"),
        );
      }

      const updated =
        await pipelineSearchPresetsRepo.updatePipelineSearchPreset(
          req.params.id,
          input,
        );
      if (!updated) return fail(res, notFound("Saved search not found"));
      ok(res, updated);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return fail(res, badRequest(error.message, error.flatten()));
      }
      fail(
        res,
        new AppError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : "Unknown error",
        }),
      );
    }
  },
);

pipelineRouter.post(
  "/search-presets/:id/used",
  async (req: Request, res: Response) => {
    try {
      const updated =
        await pipelineSearchPresetsRepo.markPipelineSearchPresetUsed(
          req.params.id,
        );
      if (!updated) return fail(res, notFound("Saved search not found"));
      ok(res, updated);
    } catch (error) {
      fail(
        res,
        new AppError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : "Unknown error",
        }),
      );
    }
  },
);

pipelineRouter.delete(
  "/search-presets/:id",
  async (req: Request, res: Response) => {
    try {
      const deleted =
        await pipelineSearchPresetsRepo.deletePipelineSearchPreset(
          req.params.id,
        );
      if (deleted === 0) return fail(res, notFound("Saved search not found"));
      ok(res, { deleted: true });
    } catch (error) {
      fail(
        res,
        new AppError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : "Unknown error",
        }),
      );
    }
  },
);

pipelineRouter.post("/search-plan", async (req: Request, res: Response) => {
  try {
    const input = pipelineSearchPlanSchema.parse(req.body ?? {});
    ok(res, await planPipelineSearch(input));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return fail(res, badRequest(error.message, error.flatten()));
    }
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

/**
 * GET /api/pipeline/runs/:id/insights - Get exact and inferred metrics for a run
 */
pipelineRouter.get(
  "/runs/:id/insights",
  async (req: Request, res: Response) => {
    try {
      const insights = await pipelineRepo.getPipelineRunInsights(req.params.id);
      if (!insights) {
        return fail(res, notFound("Pipeline run not found"));
      }
      ok(res, insights);
    } catch (error) {
      fail(
        res,
        new AppError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : "Unknown error",
        }),
      );
    }
  },
);

/**
 * POST /api/pipeline/run - Trigger the pipeline manually
 */
const runPipelineSchema = z.object({
  topN: z.number().min(1).max(50).optional(),
  minSuitabilityScore: z.number().min(0).max(100).optional(),
  sources: z.array(pipelineSourceSchema).min(1).optional(),
  runBudget: pipelineRunBudgetSchema.optional(),
  searchTerms: z.array(z.string().trim().min(1)).optional(),
  scoringInstructions: z.string().trim().max(4000).optional(),
  country: z.string().trim().optional(),
  cityLocations: z.array(z.string().trim().min(1)).optional(),
  proximity: z
    .object({
      latitude: z.number().finite().min(-90).max(90),
      longitude: z.number().finite().min(-180).max(180),
      radiusMiles: z.number().int().min(1).max(200),
    })
    .nullable()
    .optional(),
  workplaceTypes: z
    .array(z.enum(WORKPLACE_TYPE_VALUES))
    .min(1)
    .max(3)
    .optional(),
  searchScope: z.enum(LOCATION_SEARCH_SCOPE_VALUES).optional(),
  matchStrictness: z.enum(LOCATION_MATCH_STRICTNESS_VALUES).optional(),
  // Per-#621: optional client-supplied per-run Watchlist source filter.
  // Omitted preserves the legacy "include every saved Watchlist source"
  // behavior; [] disables Watchlist entirely; non-empty restricts to a
  // subset. Cross-tenant safety is enforced by re-resolving IDs against
  // the user's saved Watchlist sources inside discoverJobsStep.
  watchlistSelectedSourceIds: z.array(z.string().min(1).max(128)).optional(),
});

pipelineRouter.post("/run", async (req: Request, res: Response) => {
  try {
    const config = runPipelineSchema.parse(req.body);
    const locationIntent = createLocationIntent({
      selectedCountry: config.country,
      cityLocations: config.cityLocations,
      proximity: config.proximity,
      workplaceTypes: config.workplaceTypes,
      geoScope: config.searchScope,
      matchStrictness: config.matchStrictness,
    });
    if (config.sources && config.sources.length > 0) {
      let registry: ExtractorRegistry;
      try {
        registry = await getExtractorRegistry();
      } catch (error) {
        logger.error(
          "Extractor registry unavailable during source validation",
          {
            route: "/api/pipeline/run",
            error,
          },
        );
        return fail(
          res,
          serviceUnavailable(
            "Extractor registry is unavailable. Try again after fixing startup errors.",
          ),
        );
      }
      const unavailableSources = config.sources.filter(
        (source) => !registry.manifestBySource.has(source),
      );
      if (unavailableSources.length > 0) {
        return fail(
          res,
          badRequest(
            `Requested sources are not available at runtime: ${unavailableSources.join(", ")}`,
            { unavailableSources },
          ),
        );
      }

      const sourcePlans = planLocationSources({
        intent: locationIntent,
        sources: config.sources,
        capabilitiesBySource: registry.locationCapabilitiesBySource ?? {},
      });
      if (sourcePlans.incompatibleSources.length > 0) {
        const incompatible = sourcePlans.plans
          .filter((plan) => !plan.isCompatible)
          .map((plan) => ({
            source: plan.source,
            reasons: plan.reasons,
          }));

        return fail(
          res,
          badRequest(
            "Requested sources are incompatible with the selected location setup",
            { incompatibleSources: incompatible },
          ),
        );
      }
    }

    if (isDemoMode()) {
      const simulated = await simulatePipelineRun({
        topN: config.topN,
        minSuitabilityScore: config.minSuitabilityScore,
        sources: config.sources,
        scoringInstructions: config.scoringInstructions,
        locationIntent,
      });
      return okWithMeta(res, simulated, { simulated: true });
    }

    if (getPipelineStatus().isRunning) {
      return fail(res, conflict("Pipeline is already running"));
    }

    const searchTermsState = await ensurePipelineSearchTerms({
      requestedSearchTerms: config.searchTerms,
    });
    const pipelineUsage = await reserveHostedUsage({
      action: "pipeline_run",
    });

    // Start pipeline in background
    runWithRequestContext({}, () => {
      runPipeline(
        {
          topN: config.topN,
          minSuitabilityScore: config.minSuitabilityScore,
          sources: config.sources,
          scoringInstructions: config.scoringInstructions,
          runBudget: config.runBudget,
          locationIntent,
          watchlistSelectedSourceIds: config.watchlistSelectedSourceIds,
        },
        {
          hostedUsageReservationId: pipelineUsage.reservation?.id ?? null,
        },
      ).catch((error) => {
        logger.error("Background pipeline run failed", error);
      });
    });
    void trackCanonicalActivationEvent(
      "jobs_pipeline_run_started",
      {
        source_count: config.sources?.length,
        selected_sources: toSelectedSourcesValue(config.sources),
        top_n: config.topN,
        min_suitability_score: config.minSuitabilityScore,
        run_budget: config.runBudget,
        country: config.country,
        has_city_locations: Array.isArray(config.cityLocations)
          ? config.cityLocations.length > 0
          : false,
        search_terms_count: searchTermsState.searchTermsCount,
        search_terms_source: searchTermsState.source,
        // Count-only, never raw IDs (tenant safety / PII).
        watchlist_source_filter_count: Array.isArray(
          config.watchlistSelectedSourceIds,
        )
          ? config.watchlistSelectedSourceIds.length
          : undefined,
      },
      {
        requestOrigin: resolveRequestOrigin(req),
        urlPath: "/jobs",
      },
    );
    ok(res, { message: "Search started" });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return fail(res, badRequest(error.message, error.flatten()));
    }
    if (error instanceof Error && error.name === "AbortError") {
      return fail(res, requestTimeout("Request timed out"));
    }
    if (error instanceof AppError) {
      return fail(res, error);
    }
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

let isScoringUnscored = false;

/**
 * POST /api/pipeline/score-unscored - Score discovered jobs that have no score
 * yet, without running a search. Scoring continues in the background.
 */
pipelineRouter.post("/score-unscored", async (_req: Request, res: Response) => {
  try {
    if (getPipelineStatus().isRunning || isScoringUnscored) {
      return fail(
        res,
        conflict("A pipeline run or scoring is already in progress"),
      );
    }
    const unscored = await jobsRepo.getUnscoredDiscoveredJobs();
    if (unscored.length === 0) {
      return ok(res, { started: false, count: 0 });
    }
    isScoringUnscored = true;
    void (async () => {
      try {
        await scoreJobsStep({ profile: await getProfile() });
      } catch (error) {
        logger.warn("Scoring unscored jobs failed", {
          route: "/api/pipeline/score-unscored",
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        isScoringUnscored = false;
      }
    })();
    ok(res, { started: true, count: unscored.length });
  } catch (error) {
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

/**
 * POST /api/pipeline/cancel - Request cancellation of active pipeline run
 */
pipelineRouter.post("/cancel", async (_req: Request, res: Response) => {
  try {
    const cancelResult = requestPipelineCancel();
    if (!cancelResult.accepted) {
      return fail(res, conflict("No running pipeline to cancel"));
    }
    await closeHiringCafeBrowser(getPrivateDataScope().scopeKey);

    logger.info("Pipeline cancellation requested", {
      route: "/api/pipeline/cancel",
      action: "cancel",
      status: "accepted",
      pipelineRunId: cancelResult.pipelineRunId,
      alreadyRequested: cancelResult.alreadyRequested,
    });

    ok(res, {
      message: cancelResult.alreadyRequested
        ? "Pipeline cancellation already requested"
        : "Pipeline cancellation requested",
      pipelineRunId: cancelResult.pipelineRunId,
      alreadyRequested: cancelResult.alreadyRequested,
    });
  } catch (error) {
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

/**
 * POST /api/pipeline/resume-scoring - Resume a pipeline paused because LLM
 * was not configured. Called after the user configures an API key in Settings.
 */
pipelineRouter.post("/resume-scoring", async (_req: Request, res: Response) => {
  try {
    const { resolved } = resumePipelineScoring();
    if (!resolved) {
      return fail(
        res,
        conflict("Pipeline is not paused waiting for LLM configuration"),
      );
    }
    ok(res, { resolved: true });
  } catch (error) {
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  }
});

/**
 * GET /api/pipeline/challenges - Returns pending Cloudflare challenges
 *
 * Non-empty only when the pipeline is paused at the "challenge_required" step.
 */
pipelineRouter.get("/challenges", (_req: Request, res: Response) => {
  ok(res, { challenges: getPendingChallenges() });
});

/**
 * POST /api/pipeline/challenge-viewer - Lazily starts the noVNC challenge
 * viewer when the server is running in Docker/Linux, and returns the URL the
 * browser client should open before invoking the blocking solve endpoint.
 */
pipelineRouter.post(
  "/challenge-viewer",
  async (_req: Request, res: Response) => {
    try {
      const status = await ensureChallengeViewer();
      const scopeKey = getPrivateDataScope().scopeKey;
      const session = status.available
        ? createChallengeViewerSession(scopeKey)
        : null;
      if (status.available && !session) {
        return fail(
          res,
          conflict("Challenge viewer is busy with another workspace"),
        );
      }
      ok(res, {
        available: status.available && Boolean(session),
        viewerUrl:
          status.available && session
            ? buildChallengeViewerUrl({ token: session?.token ?? "" })
            : null,
        reason: status.available ? null : status.reason,
      });
    } catch (error) {
      logger.warn("Challenge viewer failed to start", {
        route: "/api/pipeline/challenge-viewer",
        error,
      });
      fail(
        res,
        serviceUnavailable("Challenge viewer is unavailable on this server"),
      );
    }
  },
);

/**
 * POST /api/pipeline/solve-challenge - Opens a headed browser for a human to
 * solve a Cloudflare challenge.
 *
 * Blocks until the challenge is solved or times out (~5 min). On success the
 * pipeline automatically resumes — no separate "resume" call needed.
 *
 * The solved cookies are persisted to the extractor's storage directory so
 * the subsequent headless retry (and future runs) can reuse them.
 */
const solveChallengeSchema = z.object({
  extractorId: z.string().min(1),
});

pipelineRouter.post("/solve-challenge", async (req: Request, res: Response) => {
  let finishSolve: (() => void) | null = null;
  try {
    const body = solveChallengeSchema.parse(req.body);

    const pending = getPendingChallenges();
    const match = pending.find((c) => c.extractorId === body.extractorId);
    if (!match) {
      return fail(
        res,
        notFound(`No pending challenge for extractor "${body.extractorId}"`),
      );
    }

    // Use the server-side challenge URL, not the client-supplied one.
    // The client sends url for display/convenience, but the server is the
    // source of truth — prevents solving a different URL than the one that
    // actually triggered the challenge.
    const challengeUrl = match.url;
    const solveAbort = new AbortController();
    finishSolve = beginPipelineChallengeSolve(body.extractorId, solveAbort);
    if (!finishSolve) {
      return fail(res, conflict("Challenge solve already in progress"));
    }

    const respondCancelled = () => {
      logger.info(
        "Challenge solve cancelled because the source was cancelled",
        {
          route: "/api/pipeline/solve-challenge",
          extractorId: body.extractorId,
        },
      );
      return ok(res, { status: "cancelled", extractorId: body.extractorId });
    };

    logger.info("Launching challenge solver", {
      route: "/api/pipeline/solve-challenge",
      extractorId: body.extractorId,
      url: challengeUrl,
    });

    // Cookies are runtime state, so keep them with the database/PDFs under
    // DATA_DIR rather than under extractor source directories.
    const storageDir = getPrivateCloudflareCookieStorageDir();

    // Dynamic import: browser-utils pulls in playwright which is heavy.
    // A top-level import would slow down every server startup even though
    // most pipeline runs never hit a challenge.
    await ensureChallengeViewer();
    if (solveAbort.signal.aborted) {
      return respondCancelled();
    }

    const scopeKey = getPrivateDataScope().scopeKey;
    let result: Awaited<
      ReturnType<typeof import("browser-utils")["solveChallenge"]>
    >;
    if (body.extractorId === "hiringcafe") {
      try {
        let challenged = hasHiringCafeBrowserChallenge(scopeKey, challengeUrl);
        if (!challenged) {
          if (solveAbort.signal.aborted) {
            await closeHiringCafeBrowser(scopeKey);
            return respondCancelled();
          }
          const page = await readHiringCafeBrowserPage(
            scopeKey,
            storageDir,
            challengeUrl,
          );
          challenged = page.challenged;
        }
        if (
          challenged &&
          !hasHiringCafeBrowserChallenge(scopeKey, challengeUrl)
        ) {
          return fail(
            res,
            conflict("Challenge viewer is busy with another workspace"),
          );
        }
        let outcome: "clear" | "timeout";
        if (!challenged) {
          outcome = "clear";
        } else {
          if (solveAbort.signal.aborted) {
            await closeHiringCafeBrowser(scopeKey);
            return respondCancelled();
          }
          outcome = await waitForHiringCafeBrowserChallenge(
            scopeKey,
            challengeUrl,
            5 * 60 * 1000,
          );
        }
        result =
          outcome === "clear"
            ? { status: "solved", cookiesSaved: 0 }
            : { status: "timeout" };
        if (result.status === "timeout") {
          await closeHiringCafeBrowser(scopeKey);
        }
      } catch (error) {
        await closeHiringCafeBrowser(scopeKey);
        logger.warn("Hiring Cafe browser solve failed", {
          route: "/api/pipeline/solve-challenge",
          extractorId: body.extractorId,
          error: sanitizeUnknown(error),
        });
        result = {
          status: "error",
          message: "Browser solve failed",
        };
      }
    } else {
      const { solveChallenge } = await import("browser-utils");
      result = await solveChallenge(
        challengeUrl,
        body.extractorId,
        storageDir,
        5 * 60 * 1000,
        solveAbort.signal,
      );
    }

    if (solveAbort.signal.aborted) {
      return respondCancelled();
    }

    if (result.status === "solved") {
      const { remaining } = resolvePipelineChallenge(body.extractorId);

      logger.info("Challenge solved", {
        route: "/api/pipeline/solve-challenge",
        extractorId: body.extractorId,
        challengesRemaining: remaining,
        cookiesSaved: result.cookiesSaved,
      });

      ok(res, {
        status: "solved",
        extractorId: body.extractorId,
        challengesRemaining: remaining,
        cookiesSaved: result.cookiesSaved,
      });
    } else {
      logger.warn("Challenge solver did not succeed", {
        route: "/api/pipeline/solve-challenge",
        extractorId: body.extractorId,
        solverStatus: result.status,
      });

      if (result.status === "timeout") {
        fail(
          res,
          requestTimeout(
            "Challenge timed out — browser was open for 5 minutes without the challenge being solved",
          ),
        );
      } else {
        fail(
          res,
          serviceUnavailable(
            result.status === "cancelled"
              ? "Challenge solve cancelled"
              : `Solver error: ${result.message}`,
          ),
        );
      }
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return fail(res, badRequest(error.message, error.flatten()));
    }
    fail(
      res,
      new AppError({
        status: 500,
        code: "INTERNAL_ERROR",
        message: error instanceof Error ? error.message : "Unknown error",
      }),
    );
  } finally {
    finishSolve?.();
    revokeChallengeViewerSessions(getPrivateDataScope().scopeKey);
  }
});

pipelineRouter.post(
  "/skip-challenge-search",
  async (req: Request, res: Response) => {
    try {
      const body = solveChallengeSchema.parse(req.body);
      const result = skipPipelineChallengeSearch(body.extractorId);
      if (result.status === "not_found") {
        return fail(res, notFound("No pending challenge for this extractor"));
      }
      if (result.status === "busy") {
        return fail(res, conflict("Wait for the solve attempt to finish"));
      }
      if (result.status === "not_allowed") {
        return fail(
          res,
          conflict("Try solving this Hiring Cafe search before skipping it"),
        );
      }
      await closeHiringCafeBrowser(getPrivateDataScope().scopeKey);
      logger.info("Skipped challenged Hiring Cafe search", {
        route: "/api/pipeline/skip-challenge-search",
        extractorId: body.extractorId,
        challengesRemaining: result.remaining,
      });
      ok(res, result);
    } catch (error) {
      if (error instanceof z.ZodError) {
        return fail(res, badRequest(error.message, error.flatten()));
      }
      fail(
        res,
        new AppError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : "Unknown error",
        }),
      );
    }
  },
);

pipelineRouter.post(
  "/cancel-challenge-source",
  async (req: Request, res: Response) => {
    try {
      const body = solveChallengeSchema.parse(req.body);
      const result = cancelPipelineChallengeSource(body.extractorId);
      if (result.status === "not_found") {
        return fail(res, notFound("No pending challenge for this extractor"));
      }
      if (body.extractorId === "hiringcafe") {
        await closeHiringCafeBrowser(getPrivateDataScope().scopeKey);
      }
      logger.info("Cancelled challenged source", {
        route: "/api/pipeline/cancel-challenge-source",
        extractorId: body.extractorId,
        challengesRemaining: result.remaining,
        wasSolving: result.wasSolving,
      });
      ok(res, {
        status: "cancelled",
        extractorId: body.extractorId,
        remaining: result.remaining,
        wasSolving: result.wasSolving,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return fail(res, badRequest(error.message, error.flatten()));
      }
      fail(
        res,
        new AppError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : "Unknown error",
        }),
      );
    }
  },
);
