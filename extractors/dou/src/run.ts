import { normalizeCountryKey } from "@shared/location-support.js";
import { matchesRequestedCity } from "@shared/search-cities.js";
import type { CreateJobInput, JobLocationEvidence } from "@shared/types/jobs";

const DOU_BASE_URL = "https://jobs.dou.ua";
const DOU_FEED_URL = `${DOU_BASE_URL}/vacancies/feeds/`;

export type DouProgressEvent =
  | {
      type: "term_start";
      termIndex: number;
      termTotal: number;
      searchTerm: string;
    }
  | {
      type: "term_complete";
      termIndex: number;
      termTotal: number;
      searchTerm: string;
      jobsFoundTerm: number;
    };

export interface RunDouOptions {
  searchTerms?: string[];
  selectedCountry?: string;
  cityLocations?: string[];
  maxJobsPerTerm?: number;
  onProgress?: (event: DouProgressEvent) => void;
  shouldCancel?: () => boolean;
  fetchImpl?: typeof fetch;
}

export interface DouResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
}

interface DouFeedItem {
  title?: string;
  link?: string;
  description?: string;
  pubDate?: string;
  guid?: string;
}

interface DouParsedVacancy {
  jobTitle: string;
  employer: string;
  salary?: string;
  locationList: string[];
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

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

// DOU renders its full job body as HTML in the RSS <description>. Collapse it
// to readable paragraphs by mapping block tags to newlines before stripping.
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

// DOU titles use the Ukrainian preposition "в" ("at") as the title/company
// separator: "<Job Title> в <Company>[, <salary>][, <location>…]". The preposition
// is the Cyrillic letter в (U+0432) flanked by spaces — not a Latin "v" and not an
// em dash. Everything after it is comma-separated metadata: the employer first,
// then an optional salary, then one or more locations (remote shown as "віддалено").
const DOU_TITLE_SEPARATOR = /\s[вВ]\s/;

// DOU double-escapes whitespace entities in titles (e.g. "&amp;nbsp;" decodes
// once to a literal "&nbsp;"), so metadata segments need a second decode pass
// plus whitespace collapsing before use.
function cleanMetadataSegment(segment: string): string {
  return decodeHtmlEntities(segment).replace(/\s+/g, " ").trim();
}

// Salary is prefixed with "від" ("from"); drop it so the value reads "$4000".
function normalizeSalary(segment: string): string {
  return cleanMetadataSegment(segment)
    .replace(/^від\s+/i, "")
    .trim();
}

function parseDouTitle(title: string): DouParsedVacancy | null {
  const match = DOU_TITLE_SEPARATOR.exec(title);
  if (!match) return null;

  const jobTitle = cleanMetadataSegment(title.slice(0, match.index));
  const metaSegments = title
    .slice(match.index + match[0].length)
    .split(",")
    .map(cleanMetadataSegment)
    .filter(Boolean);

  if (!jobTitle || metaSegments.length === 0) return null;

  // The employer is always the first metadata segment; salary, when present,
  // only ever appears after it. Guard against a company name that contains
  // digits (e.g. a military unit number) being misread as a salary.
  const salaryIndex = metaSegments.findIndex(
    (segment, index) => index > 0 && /\$\s?\d|USD|€|EUR|₴|UAH/i.test(segment),
  );
  const hasSalary = salaryIndex > 0;

  const employer = metaSegments[0];
  const salary = hasSalary
    ? normalizeSalary(metaSegments[salaryIndex])
    : undefined;
  const locationList = metaSegments.filter(
    (_, index) => index !== 0 && !(hasSalary && index === salaryIndex),
  );

  return {
    jobTitle,
    employer,
    salary,
    locationList,
  };
}

function buildLocation(locationList: string[]): string | undefined {
  return locationList.length > 0 ? locationList.join(", ") : undefined;
}

function buildLocationEvidence(args: {
  locationList: string[];
  location?: string;
}): JobLocationEvidence | undefined {
  const location = args.location ?? args.locationList[0];
  if (!location) return undefined;

  return {
    location,
    country: "ukraine",
    source: "dou",
    evidenceQuality: "approximate",
    sourceNotes:
      args.locationList.length > 1
        ? [`locations:${args.locationList.join("|")}`]
        : undefined,
  };
}

function isRemoteLocation(locationList: string[]): boolean {
  return locationList.some(
    (segment) => normalizeLocationToken(segment) === "віддалено",
  );
}

function normalizeLocationToken(value: string): string {
  return value.trim().toLowerCase().normalize("NFKC").replace(/\s+/g, " ");
}

// DOU lists Ukrainian cities in Cyrillic ("Київ", "Львів"), while users type
// Latin ("Kyiv", "Lviv"). The shared matcher has no transliteration, so we
// transliterate DOU locations to Latin before comparing. Ukrainian national
// transliteration system; the soft sign (ь) and apostrophe (') drop.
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

function cityVariants(segment: string): string[] {
  const transliterated = transliterateUkrainianToLatin(segment);
  return transliterated === segment ? [segment] : [segment, transliterated];
}

function matchesRequestedCityAny(
  jobLocations: string[],
  requestedCities: string[],
): boolean {
  if (requestedCities.length === 0) return true;
  return jobLocations.some((segment) =>
    cityVariants(segment).some((variant) =>
      requestedCities.some((city) => matchesRequestedCity(variant, city)),
    ),
  );
}

function extractJobId(link: string): string | undefined {
  const match = link.match(/\/vacancies\/(\d+)/);
  return match?.[1];
}

function extractSlug(link: string): string | undefined {
  const match = link.match(/\/companies\/([^/]+)\/vacancies/);
  return match?.[1];
}

function buildJobUrl(link: string): string | undefined {
  const jobId = extractJobId(link);
  const slug = extractSlug(link);
  if (!jobId || !slug) return undefined;
  return `${DOU_BASE_URL}/companies/${slug}/vacancies/${jobId}/`;
}

function extractSourceJobId(guid: string | undefined, link: string): string {
  if (guid) {
    const idFromGuid = extractJobId(guid);
    if (idFromGuid) return idFromGuid;
  }
  const idFromLink = extractJobId(link);
  return idFromLink ?? link;
}

interface MappedDouItem {
  job: CreateJobInput;
  locationList: string[];
}

export function mapDouItem(item: DouFeedItem): MappedDouItem | null {
  const title = getString(item.title);
  const link = getString(item.link);
  if (!title || !link) return null;

  const parsed = parseDouTitle(title);
  if (!parsed) return null;

  const slug = extractSlug(link);
  const jobUrl = buildJobUrl(link);
  if (!jobUrl || !slug) return null;

  const companyBoardUrl = `${DOU_BASE_URL}/companies/${slug}/vacancies/`;
  const location = buildLocation(parsed.locationList);

  const job: CreateJobInput = {
    source: "dou",
    sourceJobId: extractSourceJobId(getString(item.guid), link),
    title: parsed.jobTitle,
    employer: parsed.employer,
    jobUrl,
    applicationLink: jobUrl,
    jobUrlDirect: jobUrl,
    employerUrl: companyBoardUrl,
    companyUrlDirect: companyBoardUrl,
    location,
    locationEvidence: buildLocationEvidence({
      locationList: parsed.locationList,
      location,
    }),
    salary: parsed.salary,
    salarySource: "DOU listing",
    datePosted: getString(item.pubDate),
    jobDescription: htmlToPlainText(item.description),
    isRemote: isRemoteLocation(parsed.locationList),
  };

  return { job, locationList: parsed.locationList };
}

// Minimal XML extractor scoped to RSS <item> blocks. DOU feeds are well-formed
// RSS 2.0; we only need the five standard child elements, so a full XML parser
// dependency is unnecessary here.
export function parseDouFeed(xml: string): DouFeedItem[] {
  const items: DouFeedItem[] = [];
  const itemPattern = /<item>([\s\S]*?)<\/item>/g;

  for (const match of xml.matchAll(itemPattern)) {
    const body = match[1];
    items.push({
      title: readTag(body, "title"),
      link: readTag(body, "link"),
      description: readTag(body, "description"),
      pubDate: readTag(body, "pubDate"),
      guid: readTag(body, "guid"),
    });
  }

  return items;
}

function readTag(xml: string, tag: string): string | undefined {
  const match = xml.match(new RegExp(`<${tag}>(.*?)</${tag}>`, "is"));
  const raw = match?.[1];
  if (raw === undefined) return undefined;
  return decodeHtmlEntities(raw).trim();
}

function buildFeedUrl(searchTerm: string): string {
  const url = new URL(DOU_FEED_URL);
  if (searchTerm.trim()) {
    url.searchParams.set("search", searchTerm.trim());
  }
  return url.toString();
}

async function fetchFeed(
  fetchImpl: typeof fetch,
  searchTerm: string,
): Promise<DouFeedItem[]> {
  const response = await fetchImpl(buildFeedUrl(searchTerm), {
    headers: {
      accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    },
  });

  if (!response.ok) {
    throw new Error(`DOU request failed with ${response.status}`);
  }

  return parseDouFeed(await response.text());
}

export async function runDou(options: RunDouOptions = {}): Promise<DouResult> {
  // DOU is a Ukrainian board; run only when Ukraine is the selected country.
  if (normalizeCountryKey(options.selectedCountry) !== "ukraine") {
    return { success: true, jobs: [] };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const searchTerms =
    options.searchTerms && options.searchTerms.length > 0
      ? options.searchTerms
      : ["software engineer"];
  const cityLocations = options.cityLocations ?? [];
  const maxJobsPerTerm = toPositiveIntOrFallback(options.maxJobsPerTerm, 50);
  const jobs: CreateJobInput[] = [];
  const seen = new Set<string>();

  try {
    for (const [index, searchTerm] of searchTerms.entries()) {
      if (options.shouldCancel?.()) {
        return { success: true, jobs };
      }

      options.onProgress?.({
        type: "term_start",
        termIndex: index + 1,
        termTotal: searchTerms.length,
        searchTerm,
      });

      const items = await fetchFeed(fetchImpl, searchTerm);

      let jobsFoundTerm = 0;
      for (const item of items) {
        if (options.shouldCancel?.()) {
          return { success: true, jobs };
        }
        if (jobsFoundTerm >= maxJobsPerTerm) break;

        const mapped = mapDouItem(item);
        if (!mapped) continue;
        // Remote jobs satisfy a city-scoped search under the "selected cities
        // plus remote worldwide" scope, matching the lobbyx extractor's
        // semantics; DOU marks remote as "віддалено" in the title metadata.
        if (
          cityLocations.length > 0 &&
          !mapped.job.isRemote &&
          !matchesRequestedCityAny(mapped.locationList, cityLocations)
        ) {
          continue;
        }

        const dedupeKey = mapped.job.sourceJobId || mapped.job.jobUrl;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        jobs.push(mapped.job);
        jobsFoundTerm += 1;
      }

      options.onProgress?.({
        type: "term_complete",
        termIndex: index + 1,
        termTotal: searchTerms.length,
        searchTerm,
        jobsFoundTerm,
      });
    }

    return { success: true, jobs };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Unexpected error while running DOU extractor.";

    return { success: false, jobs: [], error: message };
  }
}
