import { getCountryIso2Code } from "@shared/location-support.js";
import type { CreateJobInput } from "@shared/types/jobs";

const DEFAULT_ACTOR_ID = "khadinakbar/google-jobs-scraper";
const APIFY_API_BASE = "https://api.apify.com/v2/acts";
// Upper bound per Actor run, whatever the result setting asks for. The Actor
// accepts at most 500 results per run.
const GOOGLE_JOBS_MAX_RESULTS_PER_RUN = 100;
const DEFAULT_MAX_JOBS_PER_TERM = 50;
// Seconds the Actor run itself may take before Apify stops it.
const RUN_TIMEOUT_SECONDS = 120;
// Milliseconds the HTTP request waits for the finished run and its dataset.
const REQUEST_TIMEOUT_MS = 150_000;
const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

type UnknownRecord = Record<string, unknown>;
type WorkplaceType = "remote" | "hybrid" | "onsite";

export interface GoogleJobsProgressEvent {
  type: "term_start" | "term_complete";
  termIndex: number;
  termTotal: number;
  searchTerm: string;
  jobsFoundTerm?: number;
}

export interface RunGoogleJobsOptions {
  searchTerms?: string[];
  selectedCountry?: string;
  locations?: string[];
  workplaceTypes?: WorkplaceType[];
  maxJobsPerTerm?: number;
  onProgress?: (event: GoogleJobsProgressEvent) => void;
  shouldCancel?: () => boolean;
  fetchImpl?: typeof fetch;
}

export interface GoogleJobsResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
}

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function asHttpUrl(value: unknown): string | undefined {
  const raw = asString(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function countryNameFromCode(code: unknown): string | undefined {
  const value = asString(code);
  if (!value || !/^[a-z]{2}$/i.test(value)) return undefined;
  const upper = value.toUpperCase();
  try {
    const name = REGION_NAMES.of(upper);
    return name && name !== upper ? name : undefined;
  } catch {
    return undefined;
  }
}

function firstApplyOption(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined;
  for (const option of value) {
    const link = asHttpUrl(asRecord(option)?.link);
    if (link) return link;
  }
  return undefined;
}

function highlightsToText(value: unknown): string | undefined {
  const highlights = asRecord(value);
  if (!highlights) return undefined;
  const sections: string[] = [];
  for (const [key, label] of [
    ["qualifications", "Qualifications"],
    ["responsibilities", "Responsibilities"],
    ["benefits", "Benefits"],
  ] as const) {
    const items = highlights[key];
    if (!Array.isArray(items)) continue;
    const lines = items
      .map(asString)
      .filter((item): item is string => Boolean(item));
    if (lines.length > 0) {
      sections.push(
        [label + ":", ...lines.map((line) => "- " + line)].join("\n"),
      );
    }
  }
  return sections.length > 0 ? sections.join("\n\n") : undefined;
}

/** Maps one Google Jobs dataset row into a normalized job, or null if unusable. */
export function mapGoogleJobsItem(value: unknown): CreateJobInput | null {
  const row = asRecord(value);
  const title = asString(row?.job_title);
  if (!row || !title) return null;

  const applyLink =
    asHttpUrl(row.apply_link) ?? firstApplyOption(row.apply_options);
  const jobUrl = asHttpUrl(row.source_url) ?? applyLink;
  if (!jobUrl) return null;

  const location = asString(row.location);
  const isRemote = row.is_remote === true;
  const geo = asRecord(row.geo);
  const companyInfo = asRecord(row.company_info);

  return {
    source: "googlejobs",
    sourceJobId: asString(row.job_id),
    title,
    employer: asString(row.company_name) ?? "Unknown Employer",
    jobUrl,
    applicationLink: applyLink ?? jobUrl,
    location,
    locationEvidence: {
      location,
      country: countryNameFromCode(geo?.country_code),
      isRemote,
      source: "googlejobs",
    },
    jobDescription:
      asString(row.job_description) ?? highlightsToText(row.highlights),
    datePosted: asString(row.posted_at) ?? asString(row.date_posted),
    salary: asString(row.salary_range),
    salaryInterval: asString(row.salary_period)?.toLowerCase(),
    salaryMinAmount: asNumber(row.salary_min),
    salaryMaxAmount: asNumber(row.salary_max),
    salaryCurrency: asString(row.salary_currency),
    jobType: asString(row.employment_type),
    isRemote,
    companyIndustry: asString(companyInfo?.industry),
    companyNumEmployees: asString(companyInfo?.size),
  };
}

export function buildGoogleJobsRunUrl(actorId: string): string {
  const encodedActor = encodeURIComponent(actorId.trim()).replace(/%2F/gi, "~");
  const url = new URL(
    APIFY_API_BASE + "/" + encodedActor + "/run-sync-get-dataset-items",
  );
  url.searchParams.set("timeout", String(RUN_TIMEOUT_SECONDS));
  return url.toString();
}

export function buildGoogleJobsInput(args: {
  searchTerm: string;
  selectedCountry?: string;
  location?: string;
  workplaceTypes?: WorkplaceType[];
  maxResults: number;
}): UnknownRecord {
  const input: UnknownRecord = {
    searchQueries: [args.searchTerm],
    maxResults: Math.min(
      GOOGLE_JOBS_MAX_RESULTS_PER_RUN,
      Math.max(1, Math.floor(args.maxResults)),
    ),
  };
  const countryCode = getCountryIso2Code(args.selectedCountry);
  if (countryCode) input.country = countryCode;
  if (args.location) input.location = args.location;
  if (
    args.workplaceTypes?.length === 1 &&
    args.workplaceTypes[0] === "remote"
  ) {
    input.remoteOnly = true;
  }
  return input;
}

async function runActor(options: {
  token: string;
  actorId: string;
  input: UnknownRecord;
  fetchImpl?: typeof fetch;
}): Promise<unknown[]> {
  const response = await (options.fetchImpl ?? fetch)(
    buildGoogleJobsRunUrl(options.actorId),
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + options.token,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(options.input),
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(
      "Google Jobs Actor request failed with status " + response.status,
    );
  }
  const payload = (await response.json()) as unknown;
  if (!Array.isArray(payload)) {
    throw new Error("Google Jobs Actor returned an invalid dataset response");
  }
  return payload;
}

function resolveMaxJobsPerTerm(value: number | undefined): number {
  if (Number.isFinite(value)) return Math.max(1, Math.floor(value as number));
  const fromEnv = Number.parseInt(
    process.env.GOOGLE_JOBS_MAX_JOBS_PER_TERM ?? "",
    10,
  );
  return Number.isFinite(fromEnv) && fromEnv > 0
    ? fromEnv
    : DEFAULT_MAX_JOBS_PER_TERM;
}

export async function runGoogleJobs(
  options: RunGoogleJobsOptions = {},
): Promise<GoogleJobsResult> {
  const token = process.env.APIFY_TOKEN?.trim();
  if (!token) {
    return {
      success: false,
      jobs: [],
      error: "Missing Apify credentials (APIFY_TOKEN)",
    };
  }

  const actorId =
    process.env.GOOGLE_JOBS_APIFY_ACTOR_ID?.trim() || DEFAULT_ACTOR_ID;
  const searchTerms = options.searchTerms?.length
    ? options.searchTerms
    : ["software engineer"];
  const maxJobsPerTerm = resolveMaxJobsPerTerm(options.maxJobsPerTerm);
  // Country names in the city list (for example "Germany") are covered by
  // the country filter, so only real cities become location filters.
  const cities = (options.locations ?? []).filter(
    (location) => !getCountryIso2Code(location),
  );
  const locations: Array<string | undefined> = cities.length
    ? cities
    : [undefined];
  const maxJobsPerLocation = Math.max(
    1,
    Math.ceil(maxJobsPerTerm / locations.length),
  );

  const jobs: CreateJobInput[] = [];
  const seen = new Set<string>();
  let runsAttempted = 0;
  let runsFailed = 0;
  let lastError: string | undefined;

  for (const [index, searchTerm] of searchTerms.entries()) {
    if (options.shouldCancel?.()) return { success: true, jobs };

    const termIndex = index + 1;
    options.onProgress?.({
      type: "term_start",
      termIndex,
      termTotal: searchTerms.length,
      searchTerm,
    });

    let jobsFoundTerm = 0;
    for (const location of locations) {
      if (options.shouldCancel?.()) return { success: true, jobs };

      runsAttempted += 1;
      let items: unknown[];
      try {
        items = await runActor({
          token,
          actorId,
          input: buildGoogleJobsInput({
            searchTerm,
            selectedCountry: options.selectedCountry,
            location,
            workplaceTypes: options.workplaceTypes,
            maxResults: maxJobsPerLocation,
          }),
          fetchImpl: options.fetchImpl,
        });
      } catch (error) {
        // Keep jobs from earlier runs when one run fails.
        runsFailed += 1;
        lastError =
          error instanceof Error
            ? error.message
            : "Unexpected error while running the Google Jobs Actor";
        continue;
      }

      let jobsFoundLocation = 0;
      for (const item of items) {
        if (jobsFoundLocation >= maxJobsPerLocation) break;
        const mapped = mapGoogleJobsItem(item);
        if (!mapped) continue;
        const key = mapped.sourceJobId ?? mapped.jobUrl;
        if (seen.has(key) || seen.has(mapped.jobUrl)) continue;
        seen.add(key);
        seen.add(mapped.jobUrl);
        jobs.push(mapped);
        jobsFoundLocation += 1;
        jobsFoundTerm += 1;
      }
    }

    options.onProgress?.({
      type: "term_complete",
      termIndex,
      termTotal: searchTerms.length,
      searchTerm,
      jobsFoundTerm,
    });
  }

  if (runsAttempted > 0 && runsFailed === runsAttempted) {
    return { success: false, jobs: [], error: lastError };
  }
  return { success: true, jobs };
}
