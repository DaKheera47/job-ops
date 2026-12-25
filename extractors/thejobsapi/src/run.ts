import { getCountryIso2Code } from "@shared/location-support.js";
import type { CreateJobInput } from "@shared/types/jobs";

const THEJOBSAPI_JOBS_URL = "https://api.thejobsapi.com/v1/jobs";
const SAMPLE_URL = "https://api.thejobsapi.com/v1/demo/jobs";
const THEJOBSAPI_KEYS_URL = "https://thejobsapi.com/dashboard/keys";
const THEJOBSAPI_PRICING_URL = "https://thejobsapi.com/pricing";
const THEJOBSAPI_SIGN_UP_URL = "https://thejobsapi.com/sign-up";
const THEJOBSAPI_MAX_PAGE_SIZE = 100;
// Upper bound on requests per search term and city. Pages can be short or
// empty while a cursor is still set.
const THEJOBSAPI_MAX_REQUESTS = 5;
const THEJOBSAPI_MAX_RETRY_WAIT_MS = 30_000;
const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });

// The Jobs API covers these countries, one per search.
export const THEJOBSAPI_COUNTRY_CODE_BY_KEY: Record<string, string> = {
  australia: "AU",
  canada: "CA",
  germany: "DE",
  "united kingdom": "GB",
  "united states": "US",
};

export const THEJOBSAPI_SUPPORTED_COUNTRY_KEYS = Object.keys(
  THEJOBSAPI_COUNTRY_CODE_BY_KEY,
);

type WorkplaceType = "remote" | "hybrid" | "onsite";

export interface TheJobsApiProgressEvent {
  type: "term_start" | "term_complete";
  termIndex: number;
  termTotal: number;
  searchTerm: string;
  jobsFoundTerm?: number;
  sampleSize?: number;
}

export interface RunTheJobsApiOptions {
  apiKey?: string;
  sample?: boolean;
  searchTerms?: string[];
  selectedCountry?: string;
  locations?: string[];
  workplaceTypes?: WorkplaceType[];
  maxJobsPerTerm?: number;
  onProgress?: (event: TheJobsApiProgressEvent) => void;
  shouldCancel?: () => boolean;
  fetchImpl?: typeof fetch;
  /** Wait before the one retry of a failed request (default 1s). */
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface TheJobsApiResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
  sourceErrors?: string[];
}

export interface TheJobsApiPage {
  jobs: CreateJobInput[];
  rowCount: number;
  sampleSize?: number;
  nextCursor: string | undefined;
}

/** Rejected key, ended trial, country outside the plan or used-up allowance. */
export class TheJobsApiFatalError extends Error {}

export class TheJobsApiRequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

type UnknownRecord = Record<string, unknown>;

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

function asId(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value)
    : asString(value);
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

function asWorkplaceType(value: unknown): WorkplaceType | undefined {
  if (value === "remote" || value === "hybrid" || value === "onsite") {
    return value;
  }
  return value === "on_site" ? "onsite" : undefined;
}

function countryNameFromCode(code: string | undefined): string | undefined {
  if (!code || !/^[a-z]{2}$/i.test(code)) return undefined;
  const upper = code.toUpperCase();
  try {
    const name = REGION_NAMES.of(upper);
    return name && name !== upper ? name : undefined;
  } catch {
    return undefined;
  }
}

function foldForMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

export function getTheJobsApiCountryCode(
  country: string | null | undefined,
): string | null {
  const code = getCountryIso2Code(country);
  return code && Object.values(THEJOBSAPI_COUNTRY_CODE_BY_KEY).includes(code)
    ? code
    : null;
}

const SALARY_INTERVAL_BY_PERIOD: Record<string, string> = {
  HOUR: "hourly",
  DAY: "daily",
  WEEK: "weekly",
  MONTH: "monthly",
  YEAR: "yearly",
};

// Employer-stated pay in its own currency and period, never annualised.
function formatSalary(salary: UnknownRecord | null): string | undefined {
  const minimum = asNumber(salary?.min);
  const maximum = asNumber(salary?.max);
  if (minimum === undefined && maximum === undefined) return undefined;

  const format = (value: number) =>
    new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(value);
  const amount =
    minimum !== undefined && maximum !== undefined && minimum !== maximum
      ? `${format(minimum)}–${format(maximum)}`
      : minimum !== undefined && maximum !== undefined
        ? format(minimum)
        : minimum !== undefined
          ? `from ${format(minimum)}`
          : `up to ${format(maximum as number)}`;
  const currency = asString(salary?.currency);
  const period = asString(salary?.period)?.toLowerCase();

  return `${currency ? `${currency} ` : ""}${amount}${period ? `/${period}` : ""}`;
}

const JOB_TYPE_LABELS: Record<string, string> = {
  FULL_TIME: "Full-time",
  PART_TIME: "Part-time",
  CONTRACTOR: "Contract",
  TEMPORARY: "Temporary",
  INTERN: "Internship",
  VOLUNTEER: "Volunteer",
  PER_DIEM: "Per diem",
};

function formatJobType(value: unknown): string | undefined {
  const types = asStringList(value).map(
    (type) => JOB_TYPE_LABELS[type.toUpperCase()] ?? type,
  );
  return types.length > 0 ? [...new Set(types)].join(", ") : undefined;
}

export function mapTheJobsApiJob(
  value: unknown,
  preferredCity?: string,
): CreateJobInput | null {
  const row = asRecord(value);
  const title = asString(row?.title);
  const employer = asString(row?.organization);
  // `url` is the original posting; `apply_url` is only set when the employer
  // has a separate application link.
  const jobUrl = asHttpUrl(row?.url);
  if (!row || !title || !employer || !jobUrl) return null;
  const status = asString(row.status);
  if (status && status !== "active") return null;

  // A job can list several locations; prefer the one in the searched city.
  const places = (Array.isArray(row.locations) ? row.locations : [])
    .map(asRecord)
    .filter((place): place is UnknownRecord => Boolean(place));
  const wantedState = preferredCity?.split(",")[1]?.trim().toUpperCase();
  const wantedCity = preferredCity
    ? foldForMatch(preferredCity.split(",")[0])
    : undefined;
  const place =
    (wantedCity
      ? places.find((candidate) => {
          const city = asString(candidate.city);
          return (
            city &&
            foldForMatch(city) === wantedCity &&
            (!wantedState ||
              !candidate.state ||
              asString(candidate.state)?.toUpperCase() === wantedState)
          );
        })
      : undefined) ??
    places[0] ??
    null;
  const location = asString(place?.label);
  const city = asString(place?.city);
  const region =
    asString(place?.state) ??
    asString(place?.province) ??
    asString(place?.region);
  const country = countryNameFromCode(asString(place?.country));

  const statedWorkplaceType = asWorkplaceType(row.work_arrangement);
  const isRemote = row.remote === true || statedWorkplaceType === "remote";
  const workplaceType =
    statedWorkplaceType ?? (isRemote ? "remote" : undefined);
  const pay = asRecord(row.salary);
  // A zero floor with a positive ceiling means only the upper bound is known.
  const salary =
    pay?.min === 0 && (asNumber(pay.max) ?? 0) > 0
      ? { ...pay, min: undefined }
      : pay;
  const period = asString(salary?.period)?.toUpperCase();

  return {
    source: "thejobsapi",
    sourceJobId: asId(row.id),
    title,
    employer,
    jobUrl,
    jobUrlDirect: jobUrl,
    applicationLink: asHttpUrl(row.apply_url) ?? jobUrl,
    location,
    locationEvidence:
      location || city || country || workplaceType || isRemote
        ? {
            location,
            city,
            country,
            regionHints: region ? [region] : undefined,
            workplaceType,
            isRemote,
            isHybrid: workplaceType === "hybrid",
            source: "thejobsapi",
          }
        : undefined,
    jobDescription: asString(row.description_text),
    datePosted: asString(row.posted_at) ?? asString(row.first_seen_at),
    salary: formatSalary(salary),
    salarySource: asString(salary?.source),
    salaryInterval: period ? SALARY_INTERVAL_BY_PERIOD[period] : undefined,
    salaryMinAmount: asNumber(salary?.min),
    salaryMaxAmount: asNumber(salary?.max),
    salaryCurrency: asString(salary?.currency),
    jobType: formatJobType(row.employment_types),
    isRemote,
    workFromHomeType: workplaceType,
  };
}

export function buildTheJobsApiSearchUrl(args: {
  sample?: boolean;
  searchTerm: string;
  countryCode: string;
  location?: string;
  workplaceTypes?: WorkplaceType[];
  limit: number;
  cursor?: string;
}): URL {
  const url = new URL(args.sample ? SAMPLE_URL : THEJOBSAPI_JOBS_URL);
  // Pipeline terms are job titles; matching descriptions too pulls in off-role postings.
  if (args.searchTerm) url.searchParams.set("title", args.searchTerm);
  if (!args.sample) {
    url.searchParams.set("country", args.countryCode);
    if (args.location) url.searchParams.set("city", args.location);
    url.searchParams.set("description", "text");
  }

  // The API only filters remote in or out; hybrid and onsite are filtered locally.
  const types = args.workplaceTypes ?? [];
  if (types.length > 0) {
    if (types.every((type) => type === "remote")) {
      url.searchParams.set("remote", "true");
    } else if (!types.includes("remote")) {
      url.searchParams.set("remote", "false");
    }
  }

  url.searchParams.set(
    "limit",
    String(
      Math.min(THEJOBSAPI_MAX_PAGE_SIZE, Math.max(1, Math.floor(args.limit))),
    ),
  );
  if (args.cursor) url.searchParams.set("cursor", args.cursor);
  return url;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return Number(value) * 1_000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

async function readProblem(response: Response): Promise<UnknownRecord | null> {
  try {
    return asRecord((await response.json()) as unknown);
  } catch {
    return null;
  }
}

async function toRequestError(
  response: Response,
  countryCode: string,
): Promise<Error> {
  const problem = await readProblem(response);
  switch (response.status) {
    case 401:
      return new TheJobsApiFatalError(
        `The Jobs API rejected the API key. Check THEJOBSAPI_KEY or create a key at ${THEJOBSAPI_KEYS_URL}`,
      );
    case 402:
      return new TheJobsApiFatalError(
        `The Jobs API free trial has ended and no plan is active. Choose a plan at ${THEJOBSAPI_PRICING_URL}`,
      );
    case 403:
      return new TheJobsApiFatalError(
        `The Jobs API plan for this key does not include ${countryNameFromCode(countryCode) ?? countryCode}, or its access is suspended. See ${THEJOBSAPI_PRICING_URL}`,
      );
    case 429: {
      const quota = asString(problem?.quota_exceeded);
      if (quota) {
        const kind = quota === "job" || quota === "request" ? `${quota} ` : "";
        return new TheJobsApiFatalError(
          `The Jobs API ${kind}allowance for this period is used up. It resets with the plan period. See ${THEJOBSAPI_PRICING_URL}`,
        );
      }
      return new TheJobsApiRequestError(
        "The Jobs API rate limit was reached",
        true,
        parseRetryAfterMs(response.headers?.get("retry-after") ?? null),
      );
    }
    case 400:
      // Usually a city the API does not know or cannot tell apart.
      return new TheJobsApiRequestError(
        'The Jobs API rejected the search. Check the search term, and add the region to the city, for example "Portland, OR"',
        false,
      );
    default:
      return new TheJobsApiRequestError(
        `The Jobs API request failed with status ${response.status}`,
        response.status >= 500,
        response.status >= 500
          ? parseRetryAfterMs(response.headers?.get("retry-after") ?? null)
          : undefined,
      );
  }
}

// The demo endpoint has no city parameter. Match all selected cities against
// the same page instead of downloading the sample again for every city.
function sampleCity(row: unknown, cities: string[]): string | undefined {
  const locations = asRecord(row)?.locations;
  if (!Array.isArray(locations)) return;
  return cities.find((location) => {
    const [city, state] = location.split(",").map(foldForMatch);
    return locations.some((place) => {
      const value = asRecord(place);
      return (
        foldForMatch(asString(value?.city) ?? "") === city &&
        (!state || foldForMatch(asString(value?.state) ?? "") === state)
      );
    });
  });
}

export async function fetchTheJobsApiPage(options: {
  sampleCities?: string[];
  sample?: boolean;
  apiKey: string;
  searchTerm: string;
  countryCode: string;
  location?: string;
  workplaceTypes?: WorkplaceType[];
  limit: number;
  cursor?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<TheJobsApiPage> {
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(
      buildTheJobsApiSearchUrl(options),
      {
        headers: {
          Accept: "application/json",
          ...(options.sample
            ? {}
            : { Authorization: `Bearer ${options.apiKey}` }),
        },
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      },
    );
  } catch (error) {
    const timedOut =
      (error as { name?: unknown } | null)?.name === "TimeoutError";
    throw new TheJobsApiRequestError(
      timedOut
        ? "The Jobs API request timed out"
        : "The Jobs API could not be reached",
      true,
    );
  }
  if (
    options.sample &&
    !response.ok &&
    response.status < 500 &&
    response.status !== 429
  ) {
    throw new TheJobsApiRequestError(
      `The Jobs API sample request failed (HTTP ${response.status})`,
      false,
    );
  }
  if (!response.ok) throw await toRequestError(response, options.countryCode);

  let payload: UnknownRecord | null;
  try {
    payload = asRecord((await response.json()) as unknown);
  } catch {
    payload = null;
  }
  if (!Array.isArray(payload?.jobs)) {
    throw new TheJobsApiRequestError(
      "The Jobs API returned an invalid jobs response",
      false,
    );
  }

  const jobs = payload.jobs
    .map((row) => {
      if (options.sample && options.sampleCities?.length) {
        const match = sampleCity(row, options.sampleCities);
        return match ? mapTheJobsApiJob(row, match) : null;
      }
      return mapTheJobsApiJob(row, options.location);
    })
    .filter((job): job is CreateJobInput => Boolean(job));
  if (
    !options.sampleCities?.length &&
    payload.jobs.length > 0 &&
    jobs.length === 0
  ) {
    // A changed field would otherwise make every job unmappable, silently.
    console.warn(
      `The Jobs API returned ${payload.jobs.length} jobs for "${options.searchTerm}" but none could be mapped`,
    );
  }

  const size = options.sample ? asRecord(payload.sample)?.size : undefined;
  return {
    jobs,
    ...(typeof size === "number" ? { sampleSize: size } : {}),
    rowCount: payload.jobs.length,
    nextCursor: asId(payload.next_cursor),
  };
}

function matchesWorkplaceTypes(
  job: CreateJobInput,
  workplaceTypes: WorkplaceType[] | undefined,
): boolean {
  if (!workplaceTypes?.length) return true;
  const workplaceType = asWorkplaceType(job.workFromHomeType);
  return !workplaceType || workplaceTypes.includes(workplaceType);
}

export async function runTheJobsApi(
  options: RunTheJobsApiOptions = {},
): Promise<TheJobsApiResult> {
  const apiKey = options.sample ? "" : (options.apiKey?.trim() ?? "");
  if (!options.sample && !apiKey) {
    return {
      success: false,
      jobs: [],
      error: `Missing The Jobs API key (THEJOBSAPI_KEY). Start a free trial at ${THEJOBSAPI_SIGN_UP_URL}`,
    };
  }
  // fetch rejects such a key with an error that quotes it.
  if (!options.sample && !/^[\x21-\x7e]+$/.test(apiKey)) {
    return {
      success: false,
      jobs: [],
      error: `The Jobs API key (THEJOBSAPI_KEY) contains spaces or invalid characters. Copy it again from ${THEJOBSAPI_KEYS_URL}`,
    };
  }

  const countryCode = getTheJobsApiCountryCode(options.selectedCountry);
  if (options.sample && countryCode !== "US") {
    return {
      success: false,
      jobs: [],
      error: "The free sample covers United States jobs only.",
    };
  }
  if (!countryCode) {
    return {
      success: false,
      jobs: [],
      error: `The Jobs API does not cover ${options.selectedCountry?.trim() || "this country"}. Supported countries: United States, Canada, United Kingdom, Australia and Germany`,
    };
  }

  const searchTerms = options.searchTerms?.length
    ? options.searchTerms
    : options.sample
      ? [""]
      : ["software engineer"];
  const maxJobsPerTerm = Number.isFinite(options.maxJobsPerTerm)
    ? Math.max(1, Math.floor(options.maxJobsPerTerm as number))
    : 50;
  // Country names in the city list are covered by the country filter.
  const cities = (options.locations ?? [])
    .map((location) => location.trim())
    .filter((location) => location && !getCountryIso2Code(location));
  const locations: Array<string | undefined> =
    !options.sample && cities.length ? cities : [undefined];
  const retryDelayMs = options.retryDelayMs ?? 1_000;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const jobs: CreateJobInput[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  const sourceErrors: string[] = [];
  let searchesRun = 0;
  let searchesFailed = 0;

  const finish = (fatalError?: string): TheJobsApiResult => {
    const errors = fatalError ? [...sourceErrors, fatalError] : sourceErrors;
    if (errors.length === 0) return { success: true, jobs };
    if (jobs.length === 0 && (fatalError || searchesFailed === searchesRun)) {
      return { success: false, jobs: [], error: errors[errors.length - 1] };
    }
    return { success: true, jobs, sourceErrors: errors };
  };

  try {
    for (const [index, searchTerm] of searchTerms.entries()) {
      if (options.shouldCancel?.()) return finish();

      const termIndex = index + 1;
      options.onProgress?.({
        type: "term_start",
        termIndex,
        termTotal: searchTerms.length,
        searchTerm,
      });

      let jobsFoundTerm = 0;
      let sampleSize: number | undefined;
      let remaining = maxJobsPerTerm;
      for (const [cityIndex, location] of locations.entries()) {
        if (remaining <= 0) break;
        if (options.shouldCancel?.()) return finish();
        searchesRun += 1;

        let requests = 0;
        let allowance = Math.ceil(remaining / (locations.length - cityIndex));
        let cursor: string | undefined;
        const fetchPageWithRetry = async (
          args: Parameters<typeof fetchTheJobsApiPage>[0],
        ): Promise<TheJobsApiPage | undefined> => {
          requests += 1;
          try {
            return await fetchTheJobsApiPage(args);
          } catch (error) {
            if (
              !(error instanceof TheJobsApiRequestError) ||
              !error.retryable
            ) {
              throw error;
            }
            const waitMs = error.retryAfterMs ?? retryDelayMs;
            if (
              requests >= THEJOBSAPI_MAX_REQUESTS ||
              waitMs > THEJOBSAPI_MAX_RETRY_WAIT_MS
            ) {
              throw error;
            }
            await sleep(waitMs);
            if (options.shouldCancel?.()) return;
            requests += 1;
            return fetchTheJobsApiPage(args);
          }
        };

        try {
          while (requests < THEJOBSAPI_MAX_REQUESTS && allowance > 0) {
            if (options.shouldCancel?.()) return finish();

            const page = await fetchPageWithRetry({
              apiKey,
              sample: options.sample,
              sampleCities: options.sample ? cities : undefined,
              searchTerm,
              countryCode,
              location,
              workplaceTypes: options.workplaceTypes,
              // Every job returned counts against the plan.
              limit: allowance,
              cursor,
              fetchImpl: options.fetchImpl,
            });

            if (!page) return finish();
            sampleSize = page.sampleSize ?? sampleSize;
            // Duplicates and filtered rows also count against the plan.
            const rows = page.jobs.slice(0, allowance);
            allowance -= page.rowCount;
            remaining -= page.rowCount;
            for (const job of rows) {
              if (job.sourceJobId && seenIds.has(job.sourceJobId)) continue;
              if (seenUrls.has(job.jobUrl)) continue;
              if (!matchesWorkplaceTypes(job, options.workplaceTypes)) continue;
              if (job.sourceJobId) seenIds.add(job.sourceJobId);
              seenUrls.add(job.jobUrl);
              jobs.push(job);
              jobsFoundTerm += 1;
            }

            // Unmappable jobs still count against the plan, so stop paging.
            if (!options.sample && page.rowCount > 0 && page.jobs.length === 0)
              break;
            if (!page.nextCursor || page.nextCursor === cursor) break;
            cursor = page.nextCursor;
          }
        } catch (error) {
          if (error instanceof TheJobsApiFatalError) {
            return finish(error.message);
          }
          // One failed search should not drop the jobs the others found.
          searchesFailed += 1;
          const message =
            error instanceof TheJobsApiRequestError
              ? error.message
              : "The Jobs API search failed unexpectedly";
          const scope = location
            ? `"${searchTerm}" in ${location}`
            : `"${searchTerm}"`;
          sourceErrors.push(`${message} (${scope})`);
        }
      }

      options.onProgress?.({
        type: "term_complete",
        termIndex,
        termTotal: searchTerms.length,
        searchTerm,
        jobsFoundTerm,
        ...(sampleSize === undefined ? {} : { sampleSize }),
      });
    }

    return finish();
  } catch {
    return finish("Unexpected error while running The Jobs API extractor");
  }
}
