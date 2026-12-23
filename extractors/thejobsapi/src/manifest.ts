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
  const complete = event.type === "term_complete";
  return {
    phase: "list",
    termsProcessed: complete ? event.termIndex : event.termIndex - 1,
    termsTotal: event.termTotal,
    currentUrl: event.searchTerm,
    jobPagesEnqueued: complete ? event.jobsFoundTerm : undefined,
    jobPagesProcessed: complete ? event.jobsFoundTerm : undefined,
    detail: complete
      ? `The Jobs API: completed ${event.termIndex}/${event.termTotal} (${event.searchTerm}) with ${event.jobsFoundTerm ?? 0} jobs`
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

export const manifest: ExtractorManifest = {
  id: "thejobsapi",
  displayName: "The Jobs API",
  providesSources: ["thejobsapi"],
  requiredEnvVars: ["THEJOBSAPI_KEY"],
  locationCapabilities: {
    thejobsapi: { supportedCountryKeys: THEJOBSAPI_SUPPORTED_COUNTRY_KEYS },
  },
  async run(context) {
    if (context.shouldCancel?.()) return { success: true, jobs: [] };

    const parsedLimit = context.settings.jobspyResultsWanted
      ? Number.parseInt(context.settings.jobspyResultsWanted, 10)
      : Number.NaN;
    const result = await runTheJobsApi({
      apiKey: context.settings.thejobsapiKey ?? process.env.THEJOBSAPI_KEY,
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
