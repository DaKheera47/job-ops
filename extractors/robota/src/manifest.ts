import { normalizeCountryKey } from "@shared/location-support.js";
import { resolveSearchCities } from "@shared/search-cities.js";
import type {
  ExtractorManifest,
  ExtractorProgressEvent,
} from "@shared/types/extractors";
import { runRobota } from "./run";

function toProgress(event: {
  type: string;
  termIndex: number;
  termTotal: number;
  searchTerm: string;
  location?: string;
  pageNo?: number;
  totalCollected?: number;
}): ExtractorProgressEvent {
  const locationSuffix = event.location ? ` in ${event.location}` : "";

  if (event.type === "scan_start") {
    return {
      phase: "list",
      termsProcessed: Math.max(event.termIndex - 1, 0),
      termsTotal: event.termTotal,
      currentUrl: event.searchTerm,
      detail: `Robota.ua: term ${event.termIndex}/${event.termTotal} (${event.searchTerm || "all"}${locationSuffix})`,
    };
  }

  return {
    phase: "list",
    termsProcessed: Math.max(event.termIndex - 1, 0),
    termsTotal: event.termTotal,
    listPagesProcessed: event.pageNo ?? 0,
    jobPagesEnqueued: event.totalCollected ?? 0,
    jobPagesProcessed: event.totalCollected ?? 0,
    currentUrl: `page ${event.pageNo ?? 0}`,
    detail: `Robota.ua: term ${event.termIndex}/${event.termTotal}, page ${event.pageNo ?? 0} (${event.totalCollected ?? 0} collected)`,
  };
}

export const manifest: ExtractorManifest = {
  id: "robota",
  displayName: "Robota.ua",
  providesSources: ["robota"],
  capabilities: { locationEvidence: true },
  locationCapabilities: {
    robota: { supportedCountryKeys: ["ukraine"] },
  },
  async run(context) {
    if (context.shouldCancel?.()) {
      return { success: true, jobs: [] };
    }

    if (normalizeCountryKey(context.selectedCountry) !== "ukraine") {
      return { success: true, jobs: [] };
    }

    const parsedMaxJobs = context.settings.robotaMaxJobs
      ? Number.parseInt(context.settings.robotaMaxJobs, 10)
      : context.settings.jobspyResultsWanted
        ? Number.parseInt(context.settings.jobspyResultsWanted, 10)
        : Number.NaN;
    const maxJobs = Number.isFinite(parsedMaxJobs)
      ? Math.max(1, parsedMaxJobs)
      : 50;

    const result = await runRobota({
      cookieStorageDir: context.cookieStorageDir,
      selectedCountry: context.selectedCountry,
      searchTerms: context.searchTerms,
      cities: resolveSearchCities({
        list:
          context.sourceLocationPlan?.requestedCities ??
          context.locationIntent?.cityLocations,
        single: context.settings.searchCities,
      }),
      maxJobs,
      shouldCancel: context.shouldCancel,
      onProgress: (event) => {
        if (context.shouldCancel?.()) return;
        context.onProgress?.(toProgress(event));
      },
    });

    if (!result.success) {
      return {
        success: false,
        jobs: [],
        error: result.error,
        challengeRequired: result.challengeRequired,
      };
    }

    return { success: true, jobs: result.jobs };
  },
};

export default manifest;
