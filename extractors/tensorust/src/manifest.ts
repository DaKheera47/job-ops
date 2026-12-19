import { TENSORUST_SAMPLE_SIZE as maxRows } from "@shared/extractors";
import { resolveSearchCities } from "@shared/search-cities.js";
import type { ExtractorManifest } from "@shared/types/extractors";
import type { CreateJobInput } from "@shared/types/jobs";

const endpoint = "https://tools.tensorust.com/api/linkedin-jobs?channel=jobops";
const maxLookups = 6;

function field(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 300) : "";
}

function listing(card: unknown): CreateJobInput | undefined {
  if (!card || typeof card !== "object") return;
  const row = card as Record<string, unknown>;
  const id = field(row.jobId);
  const title = field(row.title);
  const employer = field(row.companyName);
  if (!/^\d{5,18}$/.test(id) || !title || !employer) return;
  // Discovery can lead to an automatic detail fetch. Never follow arbitrary upstream URLs.
  const jobUrl = `https://www.linkedin.com/jobs/view/${id}/`;
  const posted = field(row.postedDate);
  return {
    source: "tensorust",
    sourceJobId: id,
    title,
    employer,
    jobUrl,
    applicationLink: jobUrl,
    location: field(row.location) || undefined,
    salary: field(row.salary) || undefined,
    datePosted: /^\d{4}-\d{2}-\d{2}$/.test(posted) ? posted : undefined,
  };
}

export const manifest: ExtractorManifest = {
  id: "tensorust",
  displayName: "LinkedIn via Tensorust",
  providesSources: ["tensorust"],
  locationCapabilities: { tensorust: { supportedCountryKeys: null } },
  async run(context) {
    const terms = [
      ...new Set(
        context.searchTerms.map((term) => term.trim()).filter(Boolean),
      ),
    ];
    const cities = resolveSearchCities({
      list: context.sourceLocationPlan?.requestedCities,
      single: context.sourceLocationPlan
        ? undefined
        : context.settings.searchCities,
    });
    const country = context.selectedCountry.trim();
    const locations = cities.length ? cities : [country];
    if (!terms.length || !locations[0]) {
      return {
        success: false,
        jobs: [],
        error: "Tensorust needs a search term and location.",
      };
    }
    const wanted = Number(context.settings.jobspyResultsWanted);
    const limit =
      Number.isInteger(wanted) && wanted > 0
        ? Math.min(wanted, maxRows)
        : maxRows;
    const jobs = new Map<string, CreateJobInput>();
    const errors = new Set<string>();
    let requests = 0;
    let completed = 0;
    const finish = () => ({
      success: completed > 0 || jobs.size > 0,
      jobs: [...jobs.values()],
      sourceErrors: [...errors],
      error: !completed && !jobs.size ? [...errors][0] : undefined,
    });
    for (const [index, keywords] of terms.entries()) {
      for (const location of locations) {
        if (context.shouldCancel?.()) return { success: true, jobs: [] };
        if (requests >= maxLookups) {
          errors.add(
            "Tensorust stopped at six searches. Use fewer terms or locations.",
          );
          return finish();
        }
        if (keywords.length > 100 || location.length > 100) {
          errors.add(
            "Tensorust skipped a term or location longer than 100 characters.",
          );
          continue;
        }
        requests++;
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source: "public",
              paid: false,
              queries: [{ keywords, location }],
            }),
            signal: AbortSignal.timeout(25000),
            redirect: "error",
          });
          if (!response.ok) {
            errors.add(`Tensorust search stopped (HTTP ${response.status}).`);
            return finish();
          }
          const data = await response.json();
          if (
            !Array.isArray(data?.jobs) ||
            !Array.isArray(data.warnings) ||
            data.paid !== false
          ) {
            errors.add("Tensorust returned an unexpected response.");
            return finish();
          }
          if (context.shouldCancel?.()) return { success: true, jobs: [] };
          if (
            data.warnings.some(
              (warning: unknown) =>
                warning !==
                `${keywords} · ${location}: no public results returned.`,
            )
          ) {
            errors.add(
              "Tensorust public listings unavailable or incomplete. Stopped further lookups.",
            );
            return finish();
          }
          let usable = 0;
          for (const card of data.jobs.slice(0, maxRows)) {
            const job = listing(card);
            if (!job) continue;
            usable++;
            jobs.set(job.jobUrl, job);
            if (usable >= limit) break;
          }
          if (data.jobs.length && !usable) {
            errors.add(
              "Tensorust returned no usable listing identifiers, titles and employers.",
            );
            return finish();
          }
          completed++;
        } catch {
          errors.add("Tensorust search unavailable or timed out.");
          return finish();
        }
      }
      context.onProgress?.({
        phase: "list",
        termsProcessed: index + 1,
        termsTotal: terms.length,
        jobCardsFound: jobs.size,
      });
    }
    return finish();
  },
};

export default manifest;
