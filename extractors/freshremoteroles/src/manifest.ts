import { setTimeout as delay } from "node:timers/promises";
import {
  getCountryIso2Code,
  SUPPORTED_COUNTRY_INPUTS,
} from "@shared/location-support.js";
import type {
  ExtractorManifest,
  ExtractorRuntimeContext,
} from "@shared/types/extractors";
import type { CreateJobInput } from "@shared/types/jobs";

const api = "https://freshremoteroles.com/api/v1/jobs";
const source = "freshremoteroles";
const pageLimit = 5;
const countryNames = new Intl.DisplayNames(["en"], { type: "region" });

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function labels(values: unknown) {
  return Array.isArray(values)
    ? values
        .map((item) => text(item?.label))
        .filter(Boolean)
        .join(", ") || undefined
    : undefined;
}

function mapCard(
  row: Record<string, unknown>,
): (CreateJobInput & { sourceJobId: string }) | null {
  const title = text(row.title),
    employer = text(row.company),
    sourceJobId = text(row.id);
  if (!title || !employer || !sourceJobId || !URL.canParse(text(row.url)))
    return null;
  const link = new URL(text(row.url));
  if (
    link.origin !== new URL(api).origin ||
    !link.pathname.startsWith("/jobs/") ||
    link.username ||
    link.password
  )
    return null;
  const location = text(row.location) || undefined;
  const regions = Array.isArray(row.countries)
    ? row.countries
        .filter((code) => typeof code === "string" && /^[A-Z]{2}$/.test(code))
        .map((code) => countryNames.of(code) ?? code)
    : [];
  return {
    source,
    sourceJobId,
    title,
    employer,
    jobUrl: link.href,
    applicationLink: link.href,
    location,
    isRemote: true,
    locationEvidence: {
      source,
      location,
      workplaceType: "remote",
      isRemote: true,
      country: regions.length === 1 ? regions[0] : undefined,
      regionHints: regions.length > 1 ? regions : undefined,
    },
    datePosted: text(row.published_at) || undefined,
    salary: labels([row.salary]),
    jobType: labels([row.employment_type]),
    skills: labels(row.technologies),
    jobLevel: labels(row.levels),
  };
}

async function search(ctx: ExtractorRuntimeContext) {
  const terms = [
    ...new Set(
      ctx.searchTerms.map((s) => s.trim().toLowerCase()).filter(Boolean),
    ),
  ];
  const types =
    ctx.locationIntent?.workplaceTypes ??
    JSON.parse(ctx.settings.workplaceTypes || "[]");
  if (!terms.length || (types.length && !types.includes("remote"))) return [];
  const country =
    ctx.sourceLocationPlan?.requestedCountry ?? ctx.selectedCountry;
  const code = getCountryIso2Code(country);
  if (country && country.toLowerCase() !== "worldwide" && !code) return [];
  const first = new URL(api);
  if (code) first.searchParams.set("country", code);
  const limit = Math.max(
    1,
    Number.parseInt(ctx.settings.jobspyResultsWanted || "", 10) || 50,
  );
  const counts = terms.map(() => 0);
  const seen = new Set(await ctx.getExistingJobUrls?.());
  const jobs = new Map<string, CreateJobInput>();
  let url = first;
  let snapshot = "";
  for (let page = 1; page <= pageLimit; page++) {
    if (ctx.shouldCancel?.()) break;
    if (page > 1) await delay(2100);
    if (ctx.shouldCancel?.()) break;
    const response = await fetch(url, {
      signal: AbortSignal.timeout(15000),
      redirect: "error",
      headers: { "User-Agent": "JobOps/1.0" },
    });
    if (!response.ok) throw new Error("Feed request failed");
    const data = await response.json();
    if (
      !Array.isArray(data?.jobs) ||
      !text(data.snapshot) ||
      data.page !== page ||
      (snapshot && snapshot !== data.snapshot)
    )
      throw new Error("Invalid snapshot");
    snapshot = data.snapshot;
    for (const row of data.jobs) {
      if (!row || typeof row !== "object") continue;
      const job = mapCard(row);
      if (!job || seen.has(job.jobUrl) || jobs.has(job.sourceJobId)) continue;
      const haystack = [job.title, job.employer, job.skills]
        .join(" ")
        .toLowerCase();
      const index = terms.findIndex(
        (term, i) => counts[i] < limit && haystack.includes(term),
      );
      if (index < 0) continue;
      counts[index]++;
      jobs.set(job.sourceJobId, job);
      seen.add(job.jobUrl);
    }
    ctx.onProgress?.({
      phase: "list",
      listPagesProcessed: page,
      jobCardsFound: jobs.size,
    });
    if (!data.next || counts.every((n) => n >= limit) || page === pageLimit)
      break;
    url = new URL(data.next, api);
    if (
      url.origin !== first.origin ||
      url.pathname !== first.pathname ||
      url.username ||
      url.password ||
      url.searchParams.get("country") !== first.searchParams.get("country") ||
      url.searchParams.get("snapshot") !== snapshot ||
      url.searchParams.get("page") !== String(page + 1)
    )
      throw new Error("Invalid next page");
  }
  return [...jobs.values()];
}

export const manifest: ExtractorManifest = {
  id: source,
  displayName: "FreshRemoteRoles",
  providesSources: [source],
  locationCapabilities: {
    freshremoteroles: { supportedCountryKeys: SUPPORTED_COUNTRY_INPUTS },
  },
  async run(context) {
    try {
      return { success: true, jobs: await search(context) };
    } catch {
      return {
        success: false,
        jobs: [],
        error:
          "FreshRemoteRoles could not load a consistent feed. Try again later.",
      };
    }
  },
};
export default manifest;
