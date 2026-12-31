import { resolveSearchCities } from "@shared/search-cities.js";
import type {
  ExtractorManifest,
  ExtractorProgressEvent,
} from "@shared/types/extractors";
import { type GoogleJobsProgressEvent, runGoogleJobs } from "./src/run";

function toProgress(event: GoogleJobsProgressEvent): ExtractorProgressEvent {
  const complete = event.type === "term_complete";
  const position = event.termIndex + "/" + event.termTotal;
  return {
    phase: "list",
    termsProcessed: complete ? event.termIndex : event.termIndex - 1,
    termsTotal: event.termTotal,
    currentUrl: event.searchTerm,
    jobPagesEnqueued: complete ? event.jobsFoundTerm : undefined,
    jobPagesProcessed: complete ? event.jobsFoundTerm : undefined,
    detail: complete
      ? "Google Jobs: completed " +
        position +
        " (" +
        event.searchTerm +
        ") with " +
        (event.jobsFoundTerm ?? 0) +
        " jobs"
      : "Google Jobs: term " + position + " (" + event.searchTerm + ")",
  };
}

export const manifest: ExtractorManifest = {
  id: "googlejobs",
  displayName: "Google Jobs",
  providesSources: ["googlejobs"],
  requiredEnvVars: ["APIFY_TOKEN"],
  async run(context) {
    if (context.shouldCancel?.()) return { success: true, jobs: [] };

    const parsedLimit = context.settings.jobspyResultsWanted
      ? Number.parseInt(context.settings.jobspyResultsWanted, 10)
      : Number.NaN;
    let workplaceTypes: WorkplaceTypeList | undefined;
    if (context.settings.workplaceTypes) {
      try {
        const parsed = JSON.parse(context.settings.workplaceTypes) as unknown;
        if (Array.isArray(parsed)) {
          workplaceTypes = parsed.filter(
            (value): value is "remote" | "hybrid" | "onsite" =>
              value === "remote" || value === "hybrid" || value === "onsite",
          );
        }
      } catch {
        workplaceTypes = undefined;
      }
    }

    const result = await runGoogleJobs({
      searchTerms: context.searchTerms,
      selectedCountry: context.selectedCountry,
      locations: resolveSearchCities({
        list: context.sourceLocationPlan?.requestedCities,
        single:
          context.settings.searchCities ?? context.settings.jobspyLocation,
      }),
      workplaceTypes,
      maxJobsPerTerm: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
      shouldCancel: context.shouldCancel,
      onProgress: (event) => {
        if (!context.shouldCancel?.()) context.onProgress?.(toProgress(event));
      },
    });

    return result.success
      ? { success: true, jobs: result.jobs }
      : { success: false, jobs: [], error: result.error };
  },
};

type WorkplaceTypeList = Array<"remote" | "hybrid" | "onsite">;

export default manifest;
