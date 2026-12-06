import { normalizeCountryKey } from "@shared/location-support.js";
import type { CreateJobInput, JobLocationEvidence } from "@shared/types/jobs";
import {
  createLaunchOptions,
  getCloudflareCookieStorageDir,
  invalidateCookies,
  isChallengePage,
  loadCookies,
  readCookieJar,
  saveCookies,
  waitForChallengeResolution,
} from "browser-utils";
import { type Browser, firefox, type Page } from "playwright";

const EXTRACTOR_ID = "workua";
const DEFAULT_MAX_JOBS = 50;
const NAVIGATION_TIMEOUT_MS = 60_000;
const CHALLENGE_TIMEOUT_MS = 30_000;
const PAGE_DELAY_MS = 1_200;
const MAX_PAGES = 40;
const REMOTE_SLUG = "remote";

export interface WorkuaListingCard {
  href: string;
  sourceJobId: string;
  title: string;
  employer: string;
  salary?: string;
  salaryMinAmount?: number;
  salaryCurrency?: string;
  datePosted?: string;
  isRemote?: boolean;
  description?: string;
}

export type WorkuaProgressEvent =
  | {
      type: "scan_start";
      termIndex: number;
      termTotal: number;
      searchTerm: string;
      location?: string;
    }
  | {
      type: "scan_progress";
      termIndex: number;
      termTotal: number;
      searchTerm: string;
      location?: string;
      pageNo: number;
      totalCollected: number;
    };

export interface RunWorkuaOptions {
  cookieStorageDir?: string;
  searchTerms?: string[];
  selectedCountry?: string;
  cities?: string[];
  maxJobs?: number;
  onProgress?: (event: WorkuaProgressEvent) => void;
  shouldCancel?: () => boolean;
}

export interface WorkuaResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
  challengeRequired?: string;
}

/**
 * Strip the Wayback Machine prefix (`/web/<timestamp>/`) so fixtures captured
 * from archive.org parse identically to live HTML. No-op on live pages.
 */
export function stripWaybackPrefix(href: string): string {
  return href.replace(/^\/web\/\d+(?:im_|if_|oh_)?\//, "");
}

function decodeEntities(text: string): string {
  if (!text) return "";
  return text
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&nbsp;/g, " ")
    .replace(/&thinsp;/g, " ")
    .replace(/&#8239;/g, " ")
    .replace(/&hellip;/g, "…")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function extractRawSalary(html: string): string | undefined {
  const match = html.match(
    /<span\s+class="strong-600">([^<]*(?:грн|₴|USD|EUR|дол|євро)[^<]*)<\/span>/i,
  );
  if (!match) return undefined;
  const text = decodeEntities(match[1]).replace(/\s+/g, " ").trim();
  return text || undefined;
}

function parseSalaryAmounts(
  salary: string | undefined,
): { min?: number; currency: string } | undefined {
  if (!salary) return undefined;
  const amounts = [...salary.matchAll(/\d[\d\s ]*\d|\d/g)].map((m) =>
    Number.parseInt(m[0].replace(/[\s ]/g, ""), 10),
  );
  if (amounts.length === 0) return undefined;
  const min = Math.min(...amounts);
  let currency = "UAH";
  if (/USD|дол/i.test(salary)) currency = "USD";
  else if (/EUR|євро/i.test(salary)) currency = "EUR";
  return { min: Number.isFinite(min) && min > 0 ? min : undefined, currency };
}

const UKR_MONTHS: Record<string, number> = {
  січня: 1,
  лютого: 2,
  березня: 3,
  квітня: 4,
  травня: 5,
  червня: 6,
  липня: 7,
  серпня: 8,
  вересня: 9,
  жовтня: 10,
  листопада: 11,
  грудня: 12,
};

function parsePostedDate(
  titleAttr: string,
  publishedAtIso: string | null,
): string | undefined {
  if (publishedAtIso) {
    const d = new Date(publishedAtIso);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const match = titleAttr.match(/від\s+(\d{1,2})\s+([а-яієїґ]+)\s+(\d{4})/i);
  if (!match) return undefined;
  const day = Number.parseInt(match[1], 10);
  const month = UKR_MONTHS[match[2].toLowerCase()];
  const year = Number.parseInt(match[3], 10);
  if (!month || !Number.isFinite(day) || !Number.isFinite(year))
    return undefined;
  const iso = new Date(Date.UTC(year, month - 1, day, 0, 0, 0)).toISOString();
  return iso;
}

export function parseWorkuaListingCards(html: string): WorkuaListingCard[] {
  if (!html || !/job-link/.test(html)) return [];

  // Each card is preceded by an `<a name="<id>"></a>` anchor. Cut the document
  // into one window per card so nested closing `</div>` tags don't need depth
  // tracking — each window holds exactly one card's elements.
  const starts: number[] = [];
  const anchorRe = /<a\s+name="\d+"(?:\s*\/?)?\s*>/g;
  for (;;) {
    const anchorMatch = anchorRe.exec(html);
    if (!anchorMatch) break;
    starts.push(anchorMatch.index);
  }

  // Fallback: no anchors (e.g. a single card in isolation) — split on the
  // job-link opening tag itself.
  if (starts.length === 0) {
    const linkRe = /<div[^>]*class="[^"]*\bjob-link\b[^"]*"/g;
    for (;;) {
      const linkMatch = linkRe.exec(html);
      if (!linkMatch) break;
      starts.push(linkMatch.index);
    }
  }

  const cards: WorkuaListingCard[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : html.length;
    const body = html.slice(start, end);

    const linkMatch = body.match(
      /<a[^>]*href="([^"]*\/jobs\/(\d+)\/[^"]*)"[^>]*title="([^"]*)"/i,
    );
    if (!linkMatch) continue;

    const href = stripWaybackPrefix(linkMatch[1]);
    const sourceJobId = linkMatch[2];
    const titleAttr = decodeEntities(linkMatch[3]);
    const title = titleAttr.split(",")[0].trim() || "Unknown Title";

    // Employer sits inside a `<span class="mr-xs">` wrapper, which separates it
    // from the salary span (also class="strong-600").
    const employerMatch = body.match(
      /<span class="mr-xs">\s*<span class="strong-600">([^<]{2,120})<\/span>/,
    );
    const employer = employerMatch
      ? decodeEntities(employerMatch[1]).trim()
      : "Unknown Employer";

    const salary = extractRawSalary(body);
    const salaryParts = parseSalaryAmounts(salary);

    const publishedMatch = body.match(
      /itemprop="datePublished"\s+content="([^"]+)"/,
    );
    const datePosted = parsePostedDate(titleAttr, publishedMatch?.[1] ?? null);

    const isRemote =
      /Дистанційно|Remote|віддалено/i.test(body) ||
      href.includes(`/${REMOTE_SLUG}/`);

    const descMatch = body.match(
      /<p[^>]*class="[^"]*ellipsis[^"]*"[^>]*>([\s\S]*?)<\/p>/,
    );
    const description = descMatch
      ? decodeEntities(descMatch[1].replace(/<[^>]+>/g, "")).trim()
      : undefined;

    cards.push({
      href,
      sourceJobId,
      title,
      employer,
      salary,
      salaryMinAmount: salaryParts?.min,
      salaryCurrency: salaryParts?.currency,
      datePosted,
      isRemote,
      description,
    });
  }

  return cards;
}

export function cardToJob(
  card: WorkuaListingCard,
  city: string | null,
): CreateJobInput {
  const jobUrl = card.href.startsWith("http")
    ? card.href
    : `https://www.work.ua${card.href}`;

  const location = city || (card.isRemote ? "Remote (Ukraine)" : "Ukraine");
  const locationEvidence: JobLocationEvidence = {
    rawLocation: city ?? null,
    location,
    countryKey: "ukraine",
    country: "ukraine",
    evidenceQuality: city ? "approximate" : "weak",
    source: "workua",
    sourceNotes: ["Work.ua is scoped to Ukraine in this extractor."],
  };

  return {
    source: "workua",
    sourceJobId: card.sourceJobId,
    title: card.title,
    employer: card.employer,
    jobUrl,
    applicationLink: jobUrl,
    salary: card.salary,
    salaryMinAmount: card.salaryMinAmount,
    salaryCurrency: card.salaryCurrency,
    salaryInterval: "monthly",
    datePosted: card.datePosted,
    isRemote: card.isRemote,
    location,
    locationEvidence,
    jobDescription: card.description,
  };
}

export function buildSearchUrls(args: {
  terms: string[];
  cities: Array<string | null>;
}): string[] {
  const urls: string[] = [];
  for (const city of args.cities) {
    for (const term of args.terms) {
      const base = city
        ? `https://www.work.ua/jobs-${city}/`
        : "https://www.work.ua/jobs/";
      const url = new URL(base);
      if (term) url.searchParams.set("search", term);
      urls.push(url.toString());
    }
  }
  return urls;
}

function resolveRunCities(cities: string[] | undefined): Array<string | null> {
  const normalized = (cities ?? [])
    .map((city) => city.trim().toLowerCase())
    .filter(Boolean);
  if (normalized.length === 0) return [null];
  return normalized;
}

async function assertNoBlockingChallenge(
  page: Page,
  url: string,
  storageDir: string,
): Promise<string | null> {
  if (await isChallengePage(page)) {
    const result = await waitForChallengeResolution(page, CHALLENGE_TIMEOUT_MS);
    if (result.status === "passed") {
      await saveCookies(page.context(), EXTRACTOR_ID, storageDir);
      return null;
    }
    await invalidateCookies(EXTRACTOR_ID, storageDir);
    return url;
  }
  return null;
}

async function launchBrowser(cookieStorageDir?: string): Promise<{
  browser: Browser;
  userAgent?: string;
}> {
  const storageDir = getCloudflareCookieStorageDir(cookieStorageDir);
  const cookieJar = await readCookieJar(EXTRACTOR_ID, storageDir);
  const { launchOptions } = await createLaunchOptions({ headless: true });
  const browser = await firefox.launch(launchOptions);
  return { browser, userAgent: cookieJar.userAgent };
}

async function collectForUrl(params: {
  browser: Browser;
  userAgent?: string;
  url: string;
  city: string | null;
  maxJobs: number;
  cookieStorageDir?: string;
  shouldCancel?: () => boolean;
  onPage: (pageNo: number, cards: WorkuaListingCard[]) => void;
}): Promise<{ cards: WorkuaListingCard[]; challengeRequired?: string }> {
  const storageDir = getCloudflareCookieStorageDir(params.cookieStorageDir);
  const context = await params.browser.newContext({
    viewport: { width: 1440, height: 900 },
    ...(params.userAgent ? { userAgent: params.userAgent } : {}),
  });
  await loadCookies(context, EXTRACTOR_ID, storageDir);
  const page = await context.newPage();
  const cards: WorkuaListingCard[] = [];

  try {
    let pageNo = 1;
    let currentUrl = params.url;

    while (pageNo <= MAX_PAGES && cards.length < params.maxJobs) {
      if (params.shouldCancel?.()) break;

      await page.goto(currentUrl, {
        waitUntil: "domcontentloaded",
        timeout: NAVIGATION_TIMEOUT_MS,
      });

      const challenge = await assertNoBlockingChallenge(
        page,
        currentUrl,
        storageDir,
      );
      if (challenge) {
        return { cards: [], challengeRequired: challenge };
      }

      const html = await page.content();
      const pageCards = parseWorkuaListingCards(html);
      cards.push(...pageCards);
      params.onPage(pageNo, pageCards);

      if (pageCards.length === 0) break;

      const nextHref = await page.evaluate(() => {
        const links = [...document.querySelectorAll("a[href]")];
        const next = links.find((a) =>
          /page=\d+/i.test(a.getAttribute("href") || ""),
        );
        return next ? next.getAttribute("href") : null;
      });

      if (!nextHref) break;

      pageNo += 1;
      currentUrl = nextHref.startsWith("http")
        ? stripWaybackPrefix(nextHref)
        : `https://www.work.ua${stripWaybackPrefix(nextHref)}`;
      await page.waitForTimeout(PAGE_DELAY_MS);
    }

    return { cards };
  } finally {
    await context.close();
  }
}

export async function runWorkua(
  options: RunWorkuaOptions = {},
): Promise<WorkuaResult> {
  if (normalizeCountryKey(options.selectedCountry) !== "ukraine") {
    return { success: true, jobs: [] };
  }

  const terms =
    options.searchTerms && options.searchTerms.length > 0
      ? options.searchTerms
      : [""];
  const cities = resolveRunCities(options.cities);
  const maxJobs = Math.max(1, options.maxJobs ?? DEFAULT_MAX_JOBS);

  const searchUrls = buildSearchUrls({ terms, cities });
  const total = searchUrls.length;
  const allJobs: CreateJobInput[] = [];
  const seen = new Set<string>();
  let browser: Browser | undefined;

  try {
    const launched = await launchBrowser(options.cookieStorageDir);
    browser = launched.browser;

    for (let i = 0; i < searchUrls.length; i += 1) {
      if (options.shouldCancel?.()) break;
      if (allJobs.length >= maxJobs) break;

      const url = searchUrls[i];
      const termIndex = i + 1;
      const city = cities[i % cities.length];
      const term = terms[i % terms.length];

      options.onProgress?.({
        type: "scan_start",
        termIndex,
        termTotal: total,
        searchTerm: term,
        location: city ?? undefined,
      });

      const result = await collectForUrl({
        browser,
        userAgent: launched.userAgent,
        url,
        city,
        maxJobs,
        cookieStorageDir: options.cookieStorageDir,
        shouldCancel: options.shouldCancel,
        onPage: (pageNo, pageCards) => {
          options.onProgress?.({
            type: "scan_progress",
            termIndex,
            termTotal: total,
            searchTerm: term,
            location: city ?? undefined,
            pageNo,
            totalCollected: allJobs.length + pageCards.length,
          });
        },
      });

      if (result.challengeRequired) {
        return {
          success: false,
          jobs: [],
          challengeRequired: result.challengeRequired,
        };
      }

      for (const card of result.cards) {
        if (seen.has(card.sourceJobId)) continue;
        seen.add(card.sourceJobId);
        allJobs.push(cardToJob(card, city));
        if (allJobs.length >= maxJobs) break;
      }
    }

    return { success: true, jobs: allJobs.slice(0, maxJobs) };
  } catch (error) {
    return {
      success: false,
      jobs: [],
      error:
        error instanceof Error
          ? error.message
          : "Unexpected error while running Work.ua extractor.",
    };
  } finally {
    await browser?.close();
  }
}
