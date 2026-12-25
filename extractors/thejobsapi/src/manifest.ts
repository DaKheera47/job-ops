import { resolveSearchCities } from "@shared/search-cities.js";
import type {
  ExtractorManifest,
  ExtractorProgressEvent,
} from "@shared/types/extractors";
import {
  runTheJobsApi,
  THEJOBSAPI_SUPPORTED_COUNTRY_KEYS,
  type TheJobsApiProgressEvent,
} from "./run";

function toProgress(event: TheJobsApiProgressEvent): ExtractorProgressEvent {
  const sample =
    event.sampleSize === undefined
      ? ""
      : ` (sample of ${event.sampleSize} US jobs)`;
  const complete = event.type === "term_complete";
  return {
    phase: "list",
    termsProcessed: complete ? event.termIndex : event.termIndex - 1,
    termsTotal: event.termTotal,
    currentUrl: event.searchTerm,
    jobPagesEnqueued: complete ? event.jobsFoundTerm : undefined,
    jobPagesProcessed: complete ? event.jobsFoundTerm : undefined,
    detail: complete
      ? `The Jobs API: completed ${event.termIndex}/${event.termTotal} (${event.searchTerm}) with ${event.jobsFoundTerm ?? 0} jobs${sample}`
      : `The Jobs API: term ${event.termIndex}/${event.termTotal} (${event.searchTerm})`,
  };
}

function parseWorkplaceTypes(
  raw: string | undefined,
): Array<"remote" | "hybrid" | "onsite"> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (type): type is "remote" | "hybrid" | "onsite" =>
            type === "remote" || type === "hybrid" || type === "onsite",
        )
      : undefined;
  } catch {
    return undefined;
  }
}

const mode = process.env.THEJOBSAPI_MODE?.trim() || "account";
const sample = mode === "sample";

export const manifest: ExtractorManifest = {
  id: "thejobsapi",
  displayName: sample ? "The Jobs API (US sample)" : "The Jobs API",
  providesSources: ["thejobsapi"],
  requiredEnvVars: sample ? [] : ["THEJOBSAPI_KEY"],
  locationCapabilities: {
    thejobsapi: {
      supportedCountryKeys: sample
        ? ["united states"]
        : THEJOBSAPI_SUPPORTED_COUNTRY_KEYS,
    },
  },
  async run(context) {
    if (context.shouldCancel?.()) return { success: true, jobs: [] };

    if (!sample && mode !== "account") {
      return {
        success: false,
        jobs: [],
        error: "Set THEJOBSAPI_MODE to sample or account.",
      };
    }
    const parsedLimit = context.settings.jobspyResultsWanted
      ? Number.parseInt(context.settings.jobspyResultsWanted, 10)
      : Number.NaN;
    const result = await runTheJobsApi({
      sample,
      apiKey: sample
        ? undefined
        : (context.settings.thejobsapiKey ?? process.env.THEJOBSAPI_KEY),
      searchTerms: context.searchTerms,
      selectedCountry: context.selectedCountry,
      locations: resolveSearchCities({
        list: context.sourceLocationPlan?.requestedCities,
        single:
          context.settings.searchCities ?? context.settings.jobspyLocation,
      }),
      workplaceTypes: parseWorkplaceTypes(context.settings.workplaceTypes),
      maxJobsPerTerm: Number.isFinite(parsedLimit) ? parsedLimit : 50,
      shouldCancel: context.shouldCancel,
      onProgress: (event) => {
        if (!context.shouldCancel?.()) context.onProgress?.(toProgress(event));
      },
    });

    return result.success
      ? { success: true, jobs: result.jobs, sourceErrors: result.sourceErrors }
      : { success: false, jobs: [], error: result.error };
  },
};

export default manifest;
