import { getCountryIso2Code } from "@shared/location-support.js";
import type { CreateJobInput } from "@shared/types/jobs";

const JOBSPIPE_SEARCH_URL = "https://api.jobspipe.dev/v1/jobs/search";
// Postings older than this are rarely still worth applying to.
const MAX_AGE_DAYS = 30;

type WorkplaceType = "remote" | "hybrid" | "onsite";

export interface JobsPipeProgressEvent {
  type: "term_start" | "term_complete";
  termIndex: number;
  termTotal: number;
  searchTerm: string;
  jobsFoundTerm?: number;
}

export interface RunJobsPipeOptions {
  apiKey?: string;
  searchTerms?: string[];
  selectedCountry?: string;
  locations?: string[];
  workplaceTypes?: WorkplaceType[];
  maxJobsPerTerm?: number;
  onProgress?: (event: JobsPipeProgressEvent) => void;
  shouldCancel?: () => boolean;
  fetchImpl?: typeof fetch;
  /** Wait before the one retry of a failed term (default 1s). */
  retryDelayMs?: number;
}

export interface JobsPipeResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
}

export interface JobsPipeSearchArgs {
  searchTerm: string;
  selectedCountry?: string;
  locations?: string[];
  workplaceTypes?: WorkplaceType[];
  limit: number;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function asString(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map(asString).filter((item): item is string => Boolean(item))
    : [];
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

function workplaceOf(row: UnknownRecord): WorkplaceType | undefined {
  const arrangement = asString(row.work_arrangement);
  if (
    arrangement === "remote" ||
    arrangement === "hybrid" ||
    arrangement === "onsite"
  ) {
    return arrangement;
  }
  if (row.remote === true) return "remote";
  if (row.hybrid === true) return "hybrid";
  return undefined;
}

export function buildJobsPipeSearchBody(args: JobsPipeSearchArgs) {
  const body: Record<string, unknown> = {
    job_title_or: [args.searchTerm],
    posted_at_max_age_days: MAX_AGE_DAYS,
    limit: Math.min(100, Math.max(1, Math.floor(args.limit))),
    // Stops one employer's near-identical openings from filling the page.
    max_per_company: 5,
  };
  const countryCode = getCountryIso2Code(args.selectedCountry);
  if (countryCode) body.job_country_code_or = [countryCode];
  if (args.locations?.length) body.city_or = args.locations;
  if (args.workplaceTypes?.length && args.workplaceTypes.length < 3) {
    body.work_arrangement_or = args.workplaceTypes;
  }
  return body;
}

export function mapJobsPipeJob(value: unknown): CreateJobInput | null {
  const row = asRecord(value);
  const title = asString(row?.job_title);
  const employer = asString(row?.company);
  const postingUrl = asHttpUrl(row?.url);
  // An off-site apply link, when the board gives one.
  const directUrl = asHttpUrl(row?.final_url);
  const jobUrl = postingUrl ?? directUrl;
  if (!row || !title || !employer || !jobUrl) return null;

  const company = asRecord(row.company_object);
  const workplace = workplaceOf(row);
  const location = asString(row.location) ?? asString(row.short_location);
  const country = asString(row.country);
  const city = asStringList(row.cities)[0];
  const employmentTypes = asStringList(row.employment_statuses);
  const experienceYears = asNumber(row.experience_years_min);
  const domain = asString(row.company_domain);
  const employerUrl =
    asHttpUrl(company?.url) ?? (domain ? `https://${domain}` : undefined);
  // Pay in the posting's own currency when stated, else the USD conversion.
  const localPay =
    asNumber(row.min_annual_salary) !== undefined ||
    asNumber(row.max_annual_salary) !== undefined;
  const salaryMin = localPay
    ? asNumber(row.min_annual_salary)
    : asNumber(row.min_annual_salary_usd);
  const salaryMax = localPay
    ? asNumber(row.max_annual_salary)
    : asNumber(row.max_annual_salary_usd);
  const hasPay = salaryMin !== undefined || salaryMax !== undefined;

  return {
    source: "jobspipe",
    sourceJobId: asString(row.id),
    title,
    employer,
    employerUrl,
    jobUrl,
    jobUrlDirect: directUrl,
    applicationLink: directUrl ?? jobUrl,
    location,
    locationEvidence:
      location || country || city
        ? {
            location,
            country,
            city,
            workplaceType: workplace,
            isRemote: workplace === "remote",
            isHybrid: workplace === "hybrid",
            source: "jobspipe",
          }
        : undefined,
    jobDescription: asString(row.description),
    datePosted: asString(row.date_posted),
    salary: asString(row.salary_string),
    salaryInterval: hasPay ? "yearly" : undefined,
    salaryMinAmount: salaryMin,
    salaryMaxAmount: salaryMax,
    salaryCurrency: localPay
      ? asString(row.salary_currency)
      : hasPay
        ? "USD"
        : undefined,
    jobType:
      employmentTypes.length > 0 ? employmentTypes.join(", ") : undefined,
    isRemote: workplace === "remote",
    jobLevel: asString(row.seniority),
    jobFunction: asString(row.job_function),
    companyNumEmployees: asString(company?.employee_count),
    companyLogo: asHttpUrl(company?.logo),
    companyDescription: asString(company?.description),
    experienceRange:
      experienceYears === undefined ? undefined : `${experienceYears}+ years`,
    workFromHomeType: workplace,
  };
}

/** A bad key or an empty balance: retrying, or trying the next term, can't help. */
class JobsPipeAccountError extends Error {}

export async function fetchJobsPipePage(
  args: JobsPipeSearchArgs & {
    apiKey: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<CreateJobInput[]> {
  const response = await (args.fetchImpl ?? fetch)(JOBSPIPE_SEARCH_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${args.apiKey}`,
    },
    body: JSON.stringify(buildJobsPipeSearchBody(args)),
    signal: AbortSignal.timeout(args.timeoutMs ?? 30_000),
  });
  if (response.status === 401 || response.status === 403) {
    throw new JobsPipeAccountError(
      "JobsPipe rejected the API key (JOBSPIPE_API_KEY)",
    );
  }
  if (response.status === 402) {
    throw new JobsPipeAccountError("JobsPipe account is out of credits");
  }
  if (!response.ok) {
    throw new Error(`JobsPipe request failed with status ${response.status}`);
  }

  const payload = asRecord((await response.json()) as unknown);
  if (!Array.isArray(payload?.data)) {
    throw new Error("JobsPipe returned an invalid jobs response");
  }

  const jobs: CreateJobInput[] = [];
  for (const value of payload.data) {
    const job = mapJobsPipeJob(value);
    if (job) jobs.push(job);
  }
  if (payload.data.length > 0 && jobs.length === 0) {
    console.warn(
      `JobsPipe returned ${payload.data.length} jobs for "${args.searchTerm}" but none could be mapped`,
    );
  }
  return jobs;
}

export async function runJobsPipe(
  options: RunJobsPipeOptions = {},
): Promise<JobsPipeResult> {
  const apiKey = (options.apiKey ?? process.env.JOBSPIPE_API_KEY)?.trim();
  if (!apiKey) {
    return {
      success: false,
      jobs: [],
      error: "Missing JobsPipe credentials (JOBSPIPE_API_KEY)",
    };
  }

  const searchTerms = options.searchTerms?.length
    ? options.searchTerms
    : ["software engineer"];
  const maxJobsPerTerm = Number.isFinite(options.maxJobsPerTerm)
    ? Math.max(1, Math.floor(options.maxJobsPerTerm as number))
    : 50;
  const retryDelayMs = options.retryDelayMs ?? 1_000;
  const jobs: CreateJobInput[] = [];
  const seenUrls = new Set<string>();
  let failedTerms = 0;
  let lastError = "";

  for (const [index, searchTerm] of searchTerms.entries()) {
    if (options.shouldCancel?.()) return { success: true, jobs };

    const termIndex = index + 1;
    options.onProgress?.({
      type: "term_start",
      termIndex,
      termTotal: searchTerms.length,
      searchTerm,
    });

    // One page per term: every posting read costs a JobsPipe credit, so the
    // per-term limit is also the spend limit.
    const fetchPage = () =>
      fetchJobsPipePage({
        apiKey,
        searchTerm,
        selectedCountry: options.selectedCountry,
        locations: options.locations,
        workplaceTypes: options.workplaceTypes,
        limit: maxJobsPerTerm,
        fetchImpl: options.fetchImpl,
      });

    let pageJobs: CreateJobInput[] = [];
    try {
      pageJobs = await fetchPage().catch(async (error: unknown) => {
        if (error instanceof JobsPipeAccountError) throw error;
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        return fetchPage();
      });
    } catch (error) {
      if (error instanceof JobsPipeAccountError) {
        return jobs.length > 0
          ? { success: true, jobs }
          : { success: false, jobs: [], error: error.message };
      }
      failedTerms += 1;
      lastError = error instanceof Error ? error.message : String(error);
      console.warn(`JobsPipe term "${searchTerm}" failed: ${lastError}`);
    }

    let jobsFoundTerm = 0;
    for (const job of pageJobs) {
      if (seenUrls.has(job.jobUrl)) continue;
      seenUrls.add(job.jobUrl);
      jobs.push(job);
      jobsFoundTerm += 1;
    }

    options.onProgress?.({
      type: "term_complete",
      termIndex,
      termTotal: searchTerms.length,
      searchTerm,
      jobsFoundTerm,
    });
  }

  if (failedTerms > 0 && failedTerms === searchTerms.length) {
    return { success: false, jobs: [], error: lastError };
  }
  return { success: true, jobs };
}
