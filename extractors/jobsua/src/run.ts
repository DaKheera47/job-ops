import { normalizeCountryKey } from "@shared/location-support.js";
import { matchesRequestedCity } from "@shared/search-cities.js";
import type { CreateJobInput, JobLocationEvidence } from "@shared/types/jobs";

const JOBSUA_BASE_URL = "https://jobs.ua";
const JOBSUA_SITEMAP_INDEX_URL = `${JOBSUA_BASE_URL}/sitemap.xml`;

export type JobsuaProgressEvent =
  | {
      type: "scan_start";
      candidatesTotal: number;
    }
  | {
      type: "scan_progress";
      candidatesScanned: number;
      jobsFound: number;
    };

export interface RunJobsuaOptions {
  searchTerms?: string[];
  selectedCountry?: string;
  cityLocations?: string[];
  maxJobs?: number;
  maxCandidates?: number;
  onProgress?: (event: JobsuaProgressEvent) => void;
  shouldCancel?: () => boolean;
  fetchImpl?: typeof fetch;
}

export interface JobsuaResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
}

interface JobsuaCandidate {
  jobUrl: string;
  sourceJobId: string;
  slugText: string;
}

const JOBSUA_REQUEST_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
};

function toPositiveIntOrFallback(
  value: number | string | undefined,
  fallback: number,
): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;

  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.floor(parsed));
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"',
    rsquo: "’",
    lsquo: "‘",
    rdquo: "”",
    ldquo: "“",
    hellip: "…",
    ndash: "–",
    mdash: "—",
  };

  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    const key = String(entity).toLowerCase();
    if (key.startsWith("#x")) {
      const parsed = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(parsed) ? String.fromCodePoint(parsed) : match;
    }
    if (key.startsWith("#")) {
      const parsed = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(parsed) ? String.fromCodePoint(parsed) : match;
    }
    return named[key] ?? match;
  });
}

function htmlToPlainText(value: string | undefined): string {
  if (!value) return "";

  const withBreaks = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|ul|ol|blockquote)>/gi, "\n\n")
    .replace(/<(p|div|h[1-6]|li|ul|ol|blockquote)[^>]*>/gi, "\n");

  const text = decodeHtmlEntities(withBreaks).replace(/<[^>]+>/g, "");
  return text
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// jobs.ua job URLs are "/job-<slug>-<numeric-id>". The slug is a
// latinized-Ukrainian phrase (e.g. "job-recruitment-officer-3857248"), so it is
// the only place a search term can be matched without fetching the page. We
// keep the dash-separated phrase as lowercased text and drop the trailing id.
export function parseCandidate(loc: string): JobsuaCandidate | null {
  const match = loc.match(/\/job-([a-z0-9_-]+)-(\d+)\/?$/i);
  if (!match) return null;

  const [, slug, id] = match;
  const slugText = slug.replace(/-/g, " ").toLowerCase();
  return {
    jobUrl: loc.endsWith("/") ? loc : `${loc}`,
    sourceJobId: id,
    slugText,
  };
}

function parseSitemapLocs(xml: string): string[] {
  const locs: string[] = [];
  for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/gi)) {
    locs.push(decodeHtmlEntities(match[1]).trim());
  }
  return locs;
}

// The sitemap index lists a Ukrainian jobs sitemap ("NNNN_jobs.xml") plus a
// Russian mirror ("NNNN_jobs_rus.xml") with the same job ids. Take only the
// Ukrainian one to avoid duplicate detail fetches.
export function pickJobsSitemapUrls(indexLocs: string[]): string[] {
  const jobs = indexLocs.filter((loc) =>
    /\/sitemap\/.*jobs(_rus)?\.xml$/i.test(loc),
  );
  const ukrainian = jobs.filter((loc) => !/_rus\.xml$/i.test(loc));
  return ukrainian.length > 0 ? ukrainian : jobs;
}

export function matchesTermInSlug(slugText: string, terms: string[]): boolean {
  if (terms.length === 0) return true;
  // A slug describes one job, so it can only ever match ONE search term.
  // Requiring every term (the previous behavior) meant a multi-term profile
  // matched nothing at all.
  return terms.some((term) => {
    const needle = term.trim().toLowerCase();
    if (!needle) return true;
    return slugText.includes(needle);
  });
}

// og:title encodes the city in the Ukrainian locative case, e.g.
// "Recruitment Officer в  Одесі, вакансія від компанії V.Ships Offshore
// Ukraine". Extract the city between "в" and the following comma.
export function extractCityFromOgTitle(ogTitle: string | undefined): string {
  if (!ogTitle) return "";
  const match = ogTitle.match(/\sв\s+([^,]+),/u);
  if (!match) return "";
  return match[1].replace(/\s+/g, " ").trim();
}

// Ukrainian oblique (locative) city forms differ from the nominative in both
// suffix and stem vowel, so transliterating "Львові" to "lvovi" does not reduce
// to "lviv". A canonical table keyed by the Latin nominative — with the Cyrillic
// nominative AND locative as aliases — is the reliable way to resolve the
// locative city jobs.ua emits, and lets a user type Latin ("Odesa") or
// Cyrillic ("Одеса") and land in the same bucket.
const UKRAINIAN_CITY_ALIASES: Record<string, string[]> = {
  kyiv: ["kyiv", "kiev", "київ", "киев", "києві"],
  lviv: ["lviv", "львів", "львові"],
  odesa: ["odesa", "odessa", "одеса", "одесса", "одесі"],
  kharkiv: ["kharkiv", "kharkov", "харків", "харьков", "харкові"],
  dnipro: ["dnipro", "dnepr", "дніпро", "днепр", "дніпрі"],
  zaporizhzhia: ["zaporizhzhia", "zaporizhia", "запоріжжя", "запоріжжі"],
  kryvyi_rih: ["kryvyi rih", "kryvyi roh", "кривий рог", "кривому розі"],
  mykolaiv: ["mykolaiv", "nikolaev", "миколаїв", "николаев", "миколаєві"],
  ternopil: ["ternopil", "тернопіль", "тернополь", "тернопілі"],
  vinnytsia: ["vinnytsia", "vinnytsya", "вінниця", "вінниці"],
  chernihiv: ["chernihiv", "chernigov", "чернігів", "чернигов", "чернігові"],
  cherkasy: ["cherkasy", "cherkassy", "черкаси", "черкасах"],
  poltava: ["poltava", "полтава", "полтаві"],
  zhytomyr: ["zhytomyr", "житомир", "житомер", "житомирі"],
  ivano_frankivsk: [
    "ivano-frankivsk",
    "ivano frankivsk",
    "івано-франківськ",
    "івано-франківську",
  ],
  uzhhorod: ["uzhhorod", "uzhgord", "ужгород", "ужгороді"],
  khmelnytskyi: [
    "khmelnytskyi",
    "khmelnitsky",
    "хмельницький",
    "хмельницькому",
  ],
  sumy: ["sumy", "суми", "сумах"],
  lutsk: ["lutsk", "луцьк", "луцьку"],
  rivne: ["rivne", "рівне", "рівному"],
  kropyvnytskyi: [
    "kropyvnytskyi",
    "kropyvnytsky",
    "кропивницький",
    "кропивницькому",
  ],
};

// Transliteration used as a fallback for cities outside the canonical table so
// a Latin-typed request can still match a minor Cyrillic city. National
// Ukrainian transliteration; soft sign (ь) and apostrophe drop.
const UKRAINIAN_LATIN: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "h",
  ґ: "g",
  д: "d",
  е: "e",
  є: "ye",
  ж: "zh",
  з: "z",
  и: "y",
  і: "i",
  ї: "yi",
  й: "j",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ю: "yu",
  я: "ya",
  ь: "",
  "'": "",
  "`": "",
};

function transliterateUkrainianToLatin(value: string): string {
  let out = "";
  for (const char of value) {
    const lower = char.toLowerCase();
    const mapped = UKRAINIAN_LATIN[lower];
    if (mapped !== undefined) {
      out += char === lower ? mapped : mapped.toUpperCase();
      continue;
    }
    out += char;
  }
  return out;
}

function normalizeCityKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .replace(/^[,.\s]+|[,.\s]+$/g, "");
}

function canonicalizeCity(raw: string): string {
  const key = normalizeCityKey(raw);
  if (!key) return "";
  for (const [canonical, aliases] of Object.entries(UKRAINIAN_CITY_ALIASES)) {
    if (aliases.includes(key)) return canonical;
  }
  return key;
}

function cityMatchVariants(jobCity: string): string[] {
  const variants = new Set<string>();
  if (jobCity) {
    variants.add(jobCity);
    variants.add(transliterateUkrainianToLatin(jobCity));
  }
  return [...variants];
}

export function matchesRequestedCityAny(
  jobCity: string,
  requestedCities: string[],
  isRemote = false,
): boolean {
  if (requestedCities.length === 0) return true;
  // Remote jobs satisfy a city-scoped search under the "selected cities plus
  // remote worldwide" scope, matching the lobbyx extractor's semantics.
  if (isRemote) return true;
  const jobCanonical = canonicalizeCity(jobCity);
  return requestedCities.some((requested) => {
    if (canonicalizeCity(requested) === jobCanonical) return true;
    return cityMatchVariants(jobCity).some((variant) =>
      matchesRequestedCity(variant, requested),
    );
  });
}

// jobs.ua titles mark remote work inline ("(Remote)", "віддалено"); there is no
// TELECOMMUTE flag in the JobPosting JSON-LD.
function detectRemote(title: string): boolean {
  return /\bremote\b|\bвіддалено\b|\bудаленно\b/i.test(title);
}

function employmentTypeToJobType(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    return value.trim().toLowerCase().replace(/_/g, "-");
  }
  if (Array.isArray(value)) {
    const first = value.find((v) => typeof v === "string" && v.trim());
    if (first) return String(first).trim().toLowerCase().replace(/_/g, "-");
  }
  return undefined;
}

function organizationName(org: unknown): string | undefined {
  if (typeof org === "string" && org.trim()) return org.trim();
  if (org && typeof org === "object") {
    const name = (org as Record<string, unknown>).name;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return undefined;
}

function parseIsoDateTime(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  // jobs.ua emits "YYYY-MM-DD HH:MM:SS" (no timezone). Render as a bare ISO
  // date-time so downstream parsers accept it without mislabelling a timezone.
  return trimmed.replace(" ", "T");
}

function formatSalary(amount: number, currency: string): string {
  const rounded = Math.round(amount);
  return currency ? `${rounded} ${currency}` : `${rounded}`;
}

interface SalaryFields {
  salary?: string;
  salaryMinAmount?: number;
  salaryCurrency?: string;
  salaryInterval?: string;
}

function readBaseSalary(base: unknown): SalaryFields {
  if (!base || typeof base !== "object") return {};
  const obj = base as Record<string, unknown>;
  const currency =
    typeof obj.currency === "string" ? obj.currency.trim() : undefined;

  let amountValue: unknown = obj.value;
  if (amountValue && typeof amountValue === "object") {
    amountValue = (amountValue as Record<string, unknown>).value;
  }

  const amount =
    typeof amountValue === "number"
      ? amountValue
      : typeof amountValue === "string"
        ? Number.parseFloat(amountValue)
        : Number.NaN;

  if (!Number.isFinite(amount) || amount <= 0) return {};

  return {
    salary: formatSalary(amount, currency ?? ""),
    salaryMinAmount: amount,
    salaryCurrency: currency,
    salaryInterval: "monthly",
  };
}

function buildLocationEvidence(args: {
  city: string;
  isRemote: boolean;
}): JobLocationEvidence | undefined {
  if (args.city) {
    return {
      location: args.city,
      country: "ukraine",
      source: "jobsua",
      evidenceQuality: "approximate",
    };
  }
  if (args.isRemote) {
    return {
      location: "Remote (Ukraine)",
      country: "ukraine",
      source: "jobsua",
      evidenceQuality: "approximate",
    };
  }
  return undefined;
}

export function extractJobPosting(
  html: string,
): Record<string, unknown> | null {
  for (const match of html.matchAll(
    /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      const parsed = JSON.parse(decodeHtmlEntities(match[1]));
      const objects = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of objects) {
        if (obj && typeof obj === "object" && obj["@type"] === "JobPosting") {
          return obj as Record<string, unknown>;
        }
      }
    } catch {
      // Malformed JSON-LD block; skip it.
    }
  }
  return null;
}

function extractOgTitle(html: string): string | undefined {
  const match = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i,
  );
  return match ? decodeHtmlEntities(match[1]).trim() : undefined;
}

export function postingToJob(args: {
  candidate: JobsuaCandidate;
  posting: Record<string, unknown>;
  ogTitle: string | undefined;
}): CreateJobInput | null {
  const { candidate, posting, ogTitle } = args;

  const title = typeof posting.title === "string" ? posting.title.trim() : "";
  const employer = organizationName(posting.hiringOrganization);
  if (!title || !employer) return null;

  const city = extractCityFromOgTitle(ogTitle);
  const isRemote = detectRemote(title);
  const salary = readBaseSalary(posting.baseSalary);
  const location = city || (isRemote ? "Remote (Ukraine)" : undefined);

  return {
    source: "jobsua",
    sourceJobId: candidate.sourceJobId,
    title,
    employer,
    jobUrl: candidate.jobUrl,
    applicationLink: candidate.jobUrl,
    jobUrlDirect: candidate.jobUrl,
    location,
    locationEvidence: buildLocationEvidence({ city, isRemote }),
    jobDescription: htmlToPlainText(
      typeof posting.description === "string" ? posting.description : undefined,
    ),
    datePosted: parseIsoDateTime(posting.datePosted),
    deadline: parseIsoDateTime(posting.validThrough),
    jobType: employmentTypeToJobType(posting.employmentType),
    isRemote,
    salary: salary.salary,
    salaryMinAmount: salary.salaryMinAmount,
    salaryCurrency: salary.salaryCurrency,
    salaryInterval: salary.salaryInterval,
    salarySource: "jobs.ua listing",
  };
}

async function fetchText(
  fetchImpl: typeof fetch,
  url: string,
): Promise<string> {
  const response = await fetchImpl(url, { headers: JOBSUA_REQUEST_HEADERS });
  if (!response.ok) {
    throw new Error(`Jobs.ua request failed with ${response.status}`);
  }
  return response.text();
}

async function fetchCandidates(
  fetchImpl: typeof fetch,
): Promise<JobsuaCandidate[]> {
  const indexXml = await fetchText(fetchImpl, JOBSUA_SITEMAP_INDEX_URL);
  const jobsSitemapUrls = pickJobsSitemapUrls(parseSitemapLocs(indexXml));
  if (jobsSitemapUrls.length === 0) {
    throw new Error("Jobs.ua sitemap index listed no jobs sitemap.");
  }

  const seen = new Set<string>();
  const candidates: JobsuaCandidate[] = [];
  for (const sitemapUrl of jobsSitemapUrls) {
    const sitemapXml = await fetchText(fetchImpl, sitemapUrl);
    for (const loc of parseSitemapLocs(sitemapXml)) {
      const candidate = parseCandidate(loc);
      if (!candidate || seen.has(candidate.sourceJobId)) continue;
      seen.add(candidate.sourceJobId);
      candidates.push(candidate);
    }
  }
  return candidates;
}

export async function runJobsua(
  options: RunJobsuaOptions = {},
): Promise<JobsuaResult> {
  // Jobs.ua is a Ukrainian board; run only when Ukraine is the selected country.
  if (normalizeCountryKey(options.selectedCountry) !== "ukraine") {
    return { success: true, jobs: [] };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const searchTerms = options.searchTerms ?? [];
  const cityLocations = options.cityLocations ?? [];
  const maxJobs = toPositiveIntOrFallback(options.maxJobs, 50);
  const maxCandidates = toPositiveIntOrFallback(options.maxCandidates, 400);

  try {
    const allCandidates = await fetchCandidates(fetchImpl);
    const termMatched = allCandidates.filter((candidate) =>
      matchesTermInSlug(candidate.slugText, searchTerms),
    );

    options.onProgress?.({
      type: "scan_start",
      candidatesTotal: Math.min(termMatched.length, maxCandidates),
    });

    const jobs: CreateJobInput[] = [];
    const seen = new Set<string>();
    let scanned = 0;

    for (const candidate of termMatched) {
      if (options.shouldCancel?.()) return { success: true, jobs };
      if (jobs.length >= maxJobs) break;
      if (scanned >= maxCandidates) break;
      if (seen.has(candidate.sourceJobId)) continue;

      scanned += 1;

      let html: string;
      try {
        html = await fetchText(fetchImpl, candidate.jobUrl);
      } catch {
        // A single failed detail page must not abort the crawl.
        continue;
      }

      const posting = extractJobPosting(html);
      if (!posting) continue;

      const ogTitle = extractOgTitle(html);
      const city = extractCityFromOgTitle(ogTitle);
      const title = typeof posting.title === "string" ? posting.title : "";
      if (!matchesRequestedCityAny(city, cityLocations, detectRemote(title))) {
        continue;
      }

      const job = postingToJob({ candidate, posting, ogTitle });
      if (!job) continue;

      seen.add(candidate.sourceJobId);
      jobs.push(job);

      options.onProgress?.({
        type: "scan_progress",
        candidatesScanned: scanned,
        jobsFound: jobs.length,
      });
    }

    return { success: true, jobs };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Unexpected error while running Jobs.ua extractor.";
    return { success: false, jobs: [], error: message };
  }
}
