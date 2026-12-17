import { normalizeCountryKey } from "@shared/location-support.js";
import { resolveSearchCities } from "@shared/search-cities.js";
import type {
  ExtractorManifest,
  ExtractorProgressEvent,
} from "@shared/types/extractors";
import { runJobsua } from "./run";

function toProgress(event: {
  type: string;
  candidatesTotal?: number;
  candidatesScanned?: number;
  jobsFound?: number;
}): ExtractorProgressEvent {
  if (event.type === "scan_start") {
    return {
      phase: "list",
      termsProcessed: 0,
      termsTotal: 1,
      currentUrl: "https://jobs.ua/sitemap.xml",
      detail: `Jobs.ua: scanning ${event.candidatesTotal ?? 0} candidate vacancies`,
    };
  }

  return {
    phase: "list",
    termsProcessed: 0,
    termsTotal: 1,
    currentUrl: "https://jobs.ua",
    jobPagesEnqueued: event.candidatesScanned ?? 0,
    jobPagesProcessed: event.candidatesScanned ?? 0,
    detail: `Jobs.ua: scanned ${event.candidatesScanned ?? 0} pages, found ${event.jobsFound ?? 0} jobs`,
  };
}

export const manifest: ExtractorManifest = {
  id: "jobsua",
  displayName: "Jobs.ua",
  providesSources: ["jobsua"],
  capabilities: { locationEvidence: true },
  locationCapabilities: {
    jobsua: { supportedCountryKeys: ["ukraine"] },
  },
  async run(context) {
    if (context.shouldCancel?.()) {
      return { success: true, jobs: [] };
    }

    if (normalizeCountryKey(context.selectedCountry) !== "ukraine") {
      return { success: true, jobs: [] };
    }

    const parsedMaxJobs = context.settings.jobsuaMaxJobs
      ? Number.parseInt(context.settings.jobsuaMaxJobs, 10)
      : context.settings.jobspyResultsWanted
        ? Number.parseInt(context.settings.jobspyResultsWanted, 10)
        : Number.NaN;
    const maxJobs = Number.isFinite(parsedMaxJobs)
      ? Math.max(1, parsedMaxJobs)
      : 50;

    const result = await runJobsua({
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
