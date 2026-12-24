import { normalizeCountryKey } from "@shared/location-support.js";
import { resolveSearchCities } from "@shared/search-cities.js";
import type {
  ExtractorManifest,
  ExtractorProgressEvent,
} from "@shared/types/extractors";
import { runLobbyx } from "./run";

function toProgress(event: {
  type: string;
  pageIndex: number;
  searchTerm: string;
  jobsFoundTerm?: number;
}): ExtractorProgressEvent {
  if (event.type === "page_start") {
    return {
      phase: "list",
      termsProcessed: Math.max(event.pageIndex - 1, 0),
      currentUrl: `lobbyx page ${event.pageIndex}`,
      detail: `Lobby X: reading page ${event.pageIndex}`,
    };
  }

  return {
    phase: "list",
    termsProcessed: event.pageIndex,
    currentUrl: `lobbyx page ${event.pageIndex}`,
    jobPagesEnqueued: event.jobsFoundTerm ?? 0,
    jobPagesProcessed: event.jobsFoundTerm ?? 0,
    detail: `Lobby X: page ${event.pageIndex} yielded ${event.jobsFoundTerm ?? 0} jobs`,
  };
}

export const manifest: ExtractorManifest = {
  id: "lobbyx",
  displayName: "Lobby X",
  providesSources: ["lobbyx"],
  capabilities: { locationEvidence: true },
  locationCapabilities: {
    lobbyx: { supportedCountryKeys: ["ukraine"] },
  },
  async run(context) {
    if (context.shouldCancel?.()) {
      return { success: true, jobs: [] };
    }

    if (normalizeCountryKey(context.selectedCountry) !== "ukraine") {
      return { success: true, jobs: [] };
    }

    const parsedMax = context.settings.lobbyxMaxJobs
      ? Number.parseInt(context.settings.lobbyxMaxJobs, 10)
      : context.settings.jobspyResultsWanted
        ? Number.parseInt(context.settings.jobspyResultsWanted, 10)
        : Number.NaN;
    const maxJobs = Number.isFinite(parsedMax) ? Math.max(1, parsedMax) : 50;

    const result = await runLobbyx({
      selectedCountry: context.selectedCountry,
      searchTerms: context.searchTerms,
      cityLocations: resolveSearchCities({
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
      return { success: false, jobs: [], error: result.error };
    }

    return { success: true, jobs: result.jobs };
  },
};

export default manifest;
