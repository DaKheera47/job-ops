import { normalizeCountryKey } from "@shared/location-support.js";
import { matchesRequestedCity } from "@shared/search-cities.js";
import type { CreateJobInput, JobLocationEvidence } from "@shared/types/jobs";

const LOBBYX_BASE_URL = "https://thelobbyx.com";

export type LobbyxProgressEvent =
  | {
      type: "page_start";
      pageIndex: number;
      searchTerm: string;
    }
  | {
      type: "page_complete";
      pageIndex: number;
      searchTerm: string;
      jobsFoundTerm: number;
    };

export interface RunLobbyxOptions {
  searchTerms?: string[];
  selectedCountry?: string;
  cityLocations?: string[];
  maxJobs?: number;
  fetchDetailPages?: boolean;
  onProgress?: (event: LobbyxProgressEvent) => void;
  shouldCancel?: () => boolean;
  fetchImpl?: typeof fetch;
}

export interface LobbyxResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
}

interface LobbyxListingCard {
  employer: string;
  title: string;
  jobUrl: string;
  slug: string;
  isOpen: boolean;
  isRemote: boolean;
  employmentType?: string;
  sector?: string;
  specialty?: string;
  city?: string;
}

const LOBBYX_REQUEST_HEADERS = {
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

// Lobby X encodes each listing as a WordPress post wrapper div whose class list
// carries machine-readable state: "tors-status-is-open" marks an active
// vacancy, and taxonomy categories encode format (office/hybrid/remote),
// employment type, sector, and specialty. Reading these is what makes the
// listing page structured enough to avoid per-job detail fetches for filtering.
function parseListingCard(
  wrapperClass: string,
  href: string,
  bodyHtml: string,
) {
  const classes = wrapperClass.split(/\s+/);
  const isOpen = classes.includes("tors-status-is-open");

  const titleMatch = bodyHtml.match(
    /<h4[^>]*square-content__title[^>]*>([\s\S]*?)<\/h4>/i,
  );
  const contentMatch = bodyHtml.match(
    /<h4[^>]*square-content__content[^>]*>([\s\S]*?)<\/h4>/i,
  );

  const employer = titleMatch
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
    : "";
  const title = contentMatch
    ? decodeHtmlEntities(contentMatch[1].replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
    : "";

  let isRemote = false;
  let employmentType: string | undefined;
  let sector: string | undefined;
  let specialty: string | undefined;
  let city: string | undefined;

  for (const cls of classes) {
    if (cls === "category-remote") isRemote = true;
    const cat = cls.startsWith("category-")
      ? cls.slice("category-".length)
      : null;
    if (!cat) continue;
    if (["remote", "office", "hybrid"].includes(cat)) continue;
    if (["simple", "sphere", "zayniatist", "format"].includes(cat)) continue;
    if (
      ["full-time", "part-time", "project-based", "internship"].includes(cat)
    ) {
      employmentType ??= cat;
      continue;
    }
    // First taxonomy category after the structural ones is the sector
    // (ngo/gov/miltech/business/media); the next is the specialty (it/hr/...).
    if (!sector) {
      sector = cat;
    } else if (!specialty && cat !== sector) {
      specialty = cat;
    }
  }

  const slugMatch = href.match(/\/tor\/([^/]+)\/?/);
  const slug = slugMatch?.[1];
  if (!slug || !employer || !title) return null;

  return {
    employer,
    title,
    jobUrl: `${LOBBYX_BASE_URL}/tor/${slug}/`,
    slug,
    isOpen,
    isRemote,
    employmentType,
    sector,
    specialty,
    city,
  } satisfies LobbyxListingCard;
}

export function parseLobbyxListing(html: string): LobbyxListingCard[] {
  const cards: LobbyxListingCard[] = [];
  const itemPattern =
    /<div[^>]*class="[^"]*post_item[^"]*tors[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;

  for (const match of html.matchAll(itemPattern)) {
    const wrapperAttr = match[0].slice(0, match[0].indexOf(">"));
    const classAttr = wrapperAttr.match(/class="([^"]*)"/)?.[1] ?? "";
    const body = match[1];

    const href = body.match(/<a[^>]*href="([^"]*\/tor\/[^"]+)"/i)?.[1];
    if (!href) continue;

    const card = parseListingCard(classAttr, href, body);
    if (card) cards.push(card);
  }

  return dedupeCards(cards);
}

function dedupeCards(cards: LobbyxListingCard[]): LobbyxListingCard[] {
  const seen = new Set<string>();
  const out: LobbyxListingCard[] = [];
  for (const card of cards) {
    if (seen.has(card.slug)) continue;
    seen.add(card.slug);
    out.push(card);
  }
  return out;
}

export function buildListingUrl(args: {
  cityLocations: string[];
  pageIndex: number;
}): string {
  const [firstCity] = args.cityLocations;
  const citySlug = firstCity ? slugifyCity(firstCity) : undefined;
  const path = citySlug ? `/city/${citySlug}/` : "/";
  const page = args.pageIndex > 1 ? `page/${args.pageIndex}/` : "";
  return `${LOBBYX_BASE_URL}${path}${page}`;
}

// Lobby X city archives are WordPress taxonomies keyed by romanized Ukrainian
// names ("kyiv", "lviv"). Users type Latin names, so we normalize to the same
// ascii slug used in the site's own URLs.
function slugifyCity(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildLocationEvidence(args: {
  city?: string;
  isRemote: boolean;
}): JobLocationEvidence | undefined {
  if (args.city) {
    return {
      location: args.city,
      country: "ukraine",
      source: "lobbyx",
      evidenceQuality: "approximate",
    };
  }
  if (args.isRemote) {
    return {
      location: "Remote (Ukraine)",
      country: "ukraine",
      source: "lobbyx",
      evidenceQuality: "approximate",
    };
  }
  return undefined;
}

function matchesTerm(card: LobbyxListingCard, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const haystack =
    `${card.title} ${card.employer} ${card.sector ?? ""} ${card.specialty ?? ""}`.toLowerCase();
  return terms.some((term) => haystack.includes(term.trim().toLowerCase()));
}

function matchesRequestedCityAny(
  card: LobbyxListingCard,
  requestedCities: string[],
): boolean {
  if (requestedCities.length === 0) return true;
  if (card.isRemote) return true;
  if (!card.city) return false;
  return requestedCities.some((city) => matchesRequestedCity(card.city, city));
}

async function fetchDetailDescription(
  fetchImpl: typeof fetch,
  jobUrl: string,
): Promise<string> {
  const response = await fetchImpl(jobUrl, { headers: LOBBYX_REQUEST_HEADERS });
  if (!response.ok) return "";
  const html = await response.text();
  if (/вже закрита/i.test(html)) return "";
  const container = html.match(
    /<div[^>]*class="[^"]*vacancy-description[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i,
  );
  return container ? htmlToPlainText(container[1]) : "";
}

function cardToJob(
  card: LobbyxListingCard,
  description: string,
): CreateJobInput {
  const location =
    card.city ?? (card.isRemote ? "Remote (Ukraine)" : undefined);
  return {
    source: "lobbyx",
    sourceJobId: card.slug,
    title: card.title,
    employer: card.employer,
    jobUrl: card.jobUrl,
    applicationLink: card.jobUrl,
    jobUrlDirect: card.jobUrl,
    location,
    locationEvidence: buildLocationEvidence({
      city: card.city,
      isRemote: card.isRemote,
    }),
    jobDescription: description,
    isRemote: card.isRemote,
    jobType: card.employmentType,
    jobFunction: card.specialty ?? card.sector,
  };
}

export async function runLobbyx(
  options: RunLobbyxOptions = {},
): Promise<LobbyxResult> {
  if (normalizeCountryKey(options.selectedCountry) !== "ukraine") {
    return { success: true, jobs: [] };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const searchTerms = options.searchTerms ?? [];
  const cityLocations = options.cityLocations ?? [];
  const maxJobs = toPositiveIntOrFallback(options.maxJobs, 50);
  const fetchDetails = options.fetchDetailPages ?? true;

  const jobs: CreateJobInput[] = [];
  const seen = new Set<string>();

  try {
    for (let pageIndex = 1; pageIndex <= 10; pageIndex += 1) {
      if (options.shouldCancel?.()) return { success: true, jobs };
      if (jobs.length >= maxJobs) break;

      options.onProgress?.({ type: "page_start", pageIndex, searchTerm: "" });

      const listingUrl = buildListingUrl({ cityLocations, pageIndex });
      const response = await fetchImpl(listingUrl, {
        headers: LOBBYX_REQUEST_HEADERS,
      });
      // A WordPress city archive 404s on page/2/ once it has no further pages.
      // Only a missing page 1 means the city slug is bad; aborting on a
      // pagination 404 would discard the jobs already parsed from page 1.
      if (response.status === 404 && pageIndex > 1) break;
      if (!response.ok) {
        throw new Error(`Lobby X listing request failed with ${response.status}`);
      }
      const html = await response.text();
      const archiveCity = cityLocations[0]
        ? cityLocations[0].trim()
        : undefined;
      const cards = parseLobbyxListing(html).map((card) =>
        card.city ? card : { ...card, city: archiveCity },
      );

      let jobsFoundTerm = 0;
      for (const card of cards) {
        if (options.shouldCancel?.()) return { success: true, jobs };
        if (jobs.length >= maxJobs) break;
        if (!card.isOpen) continue;
        if (!matchesTerm(card, searchTerms)) continue;
        if (!matchesRequestedCityAny(card, cityLocations)) continue;
        if (seen.has(card.slug)) continue;
        seen.add(card.slug);

        const description = fetchDetails
          ? await fetchDetailDescription(fetchImpl, card.jobUrl)
          : "";

        jobs.push(cardToJob(card, description));
        jobsFoundTerm += 1;
      }

      options.onProgress?.({
        type: "page_complete",
        pageIndex,
        searchTerm: "",
        jobsFoundTerm,
      });

      if (cards.length === 0) break;
    }

    return { success: true, jobs };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Unexpected error while running Lobby X extractor.";
    return { success: false, jobs: [], error: message };
  }
}
