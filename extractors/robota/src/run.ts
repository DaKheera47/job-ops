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

const EXTRACTOR_ID = "robota";
const BASE_URL = "https://robota.ua";
const DEFAULT_MAX_JOBS = 50;
const NAVIGATION_TIMEOUT_MS = 60_000;
const CHALLENGE_TIMEOUT_MS = 30_000;
const LISTING_RENDER_TIMEOUT_MS = 15_000;
const PAGE_DELAY_MS = 1_200;
const MAX_PAGES = 40;
const NATIONWIDE_SLUG = "ukraine";

export interface RobotaListingCard {
  href: string;
  sourceJobId: string;
  title: string;
  employer: string;
  city?: string;
  salary?: string;
  salaryMinAmount?: number;
  salaryCurrency?: string;
  datePosted?: string;
  isRemote?: boolean;
  description?: string;
}

export type RobotaProgressEvent =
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

export interface RunRobotaOptions {
  cookieStorageDir?: string;
  searchTerms?: string[];
  selectedCountry?: string;
  cities?: string[];
  maxJobs?: number;
  onProgress?: (event: RobotaProgressEvent) => void;
  shouldCancel?: () => boolean;
}

export interface RobotaResult {
  success: boolean;
  jobs: CreateJobInput[];
  error?: string;
  challengeRequired?: string;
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

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function extractSalary(html: string): {
  salary?: string;
  salaryMinAmount?: number;
  salaryCurrency?: string;
} {
  // Salary sits in a span whose text carries a currency marker, e.g.
  // "10 000 — 15 000 ₴" or "1 500 USD". The marker span is separate from the
  // "До оподаткування" (pre-tax) qualifier span.
  const match = html.match(/<span[^>]*>([^<]*(?:₴|грн|USD|EUR)[^<]*)<\/span>/i);
  if (!match) return {};
  const salary = stripTags(match[1]);
  if (!salary) return {};

  const amounts = [...salary.matchAll(/\d[\d\s ]*\d|\d/g)].map((m) =>
    Number.parseInt(m[0].replace(/[\s ]/g, ""), 10),
  );
  let currency = "UAH";
  if (/USD/i.test(salary)) currency = "USD";
  else if (/EUR/i.test(salary)) currency = "EUR";

  const min = amounts.length > 0 ? Math.min(...amounts) : undefined;
  return {
    salary,
    salaryMinAmount:
      min !== undefined && Number.isFinite(min) && min > 0 ? min : undefined,
    salaryCurrency: currency,
  };
}

// robota renders posted time as a relative Ukrainian phrase: "2 дні тому",
// "5 днів тому", "1 тиждень тому", "3 місяці тому". Ukrainian pluralizes these
// by count, so list each form explicitly — a `дн[іїв]?`-style pattern can't
// cover both "дні" and "днів". Convert to an approximate ISO timestamp.
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;

const RELATIVE_UNIT_MS: Record<string, number> = {
  хв: MINUTE_MS,
  хвилина: MINUTE_MS,
  хвилини: MINUTE_MS,
  хвилин: MINUTE_MS,
  день: DAY_MS,
  дні: DAY_MS,
  днів: DAY_MS,
  тиждень: WEEK_MS,
  тижні: WEEK_MS,
  тижнів: WEEK_MS,
  місяць: MONTH_MS,
  місяці: MONTH_MS,
  місяців: MONTH_MS,
};

export function parseRelativePosted(
  text: string,
  now: Date = new Date(),
): string | undefined {
  const match = text.match(
    /(\d+)\s+(хв|хвилина|хвилини|хвилин|день|дні|днів|тиждень|тижні|тижнів|місяць|місяці|місяців)\s+тому/i,
  );
  if (!match) return undefined;
  const count = Number.parseInt(match[1], 10);
  const unitMs = RELATIVE_UNIT_MS[match[2].toLowerCase()];
  if (!Number.isFinite(count) || unitMs === undefined) return undefined;
  return new Date(now.getTime() - count * unitMs).toISOString();
}

function extractPosted(html: string, now: Date): string | undefined {
  // Multiple `santa-typo-secondary` divs appear per card (the remote status
  // label and the posted time share the class), so scan them all and return
  // the first whose text actually parses as a relative-time phrase.
  for (const match of html.matchAll(
    /<div[^>]*class="[^"]*santa-typo-secondary[^"]*"[^>]*>([\s\S]*?)<\/div>/g,
  )) {
    const iso = parseRelativePosted(stripTags(match[1]), now);
    if (iso) return iso;
  }
  return undefined;
}

function extractDescription(html: string): string | undefined {
  const match = html.match(
    /<div[^>]*hidden[^>]*>\s*<p[^>]*class="[^"]*santa-typo-additional[^"]*"[^>]*>([\s\S]*?)<\/p>/,
  );
  if (!match) return undefined;
  const text = stripTags(match[1]);
  return text || undefined;
}

export function parseRobotaListingCards(
  html: string,
  now: Date = new Date(),
): RobotaListingCard[] {
  if (!html || !/new-design-card/.test(html)) return [];

  // Each vacancy is its own top-level `<a class="card ... new-design-card"
  // href="/company<id>/vacancy<id>">`. Cut the document into one window per
  // anchor so nested closing tags don't need depth tracking.
  const starts: number[] = [];
  const anchorRe =
    /<a[^>]*class="[^"]*new-design-card[^"]*"[^>]*href="\/company\d+\/vacancy(\d+)"/g;
  const ids: string[] = [];
  for (;;) {
    const anchorMatch = anchorRe.exec(html);
    if (!anchorMatch) break;
    starts.push(anchorMatch.index);
    ids.push(anchorMatch[1]);
  }

  const cards: RobotaListingCard[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    const end = i + 1 < starts.length ? starts[i + 1] : html.length;
    const body = html.slice(start, end);

    const hrefMatch = body.match(/<a[^>]*href="(\/company\d+\/vacancy\d+)"/);
    if (!hrefMatch) continue;

    const titleMatch = body.match(
      /<h2[^>]*class="[^"]*santa-typo-h3[^"]*"[^>]*>([\s\S]*?)<\/h2>/,
    );
    const title = titleMatch
      ? stripTags(titleMatch[1]) || "Unknown Title"
      : "Unknown Title";

    // Employer and city live in one flex row, separate from the salary block and
    // the remote status label (both siblings of that row). The employer span is
    // the one carrying a `santa-mr-20` margin class — a stable, per-card anchor
    // that never collides with the salary or "Віддалена робота" spans. The city is
    // the span immediately following it; a `(віддалено)` child marks
    // remote-with-office listings.
    const employerMatch = body.match(
      /<span[^>]*class="[^"]*santa-mr-20[^"]*"[^>]*>([\s\S]*?)<\/span>/,
    );
    const employer = employerMatch
      ? stripTags(employerMatch[1]) || "Unknown Employer"
      : "Unknown Employer";

    let city: string | undefined;
    if (employerMatch) {
      const afterEmployer = body.slice(
        (employerMatch.index ?? 0) + employerMatch[0].length,
      );
      // The first span after the employer may be a "Компанія з відзнакою"
      // (company-distinction) badge, which carries a `santa-typo-secondary`
      // class and an icon. Skip those; the real city span has neither.
      for (const spanMatch of afterEmployer.matchAll(
        /<span([^>]*)>([\s\S]*?)<\/span>/g,
      )) {
        if (/santa-typo-secondary/.test(spanMatch[1])) continue;
        const raw = stripTags(spanMatch[2])
          .replace(/\(віддалено\)/i, "")
          .trim();
        if (raw.length >= 2) {
          city = raw;
          break;
        }
      }
    }

    const isRemote =
      /alliance-vac-list-status-label[^>]*>[\s\S]*?Віддалена робота/i.test(
        body,
      ) || /\(віддалено\)/i.test(body);

    const salaryParts = extractSalary(body);
    const datePosted = extractPosted(body, now);
    const description = extractDescription(body);

    cards.push({
      href: hrefMatch[1],
      sourceJobId: hrefMatch[1].match(/vacancy(\d+)/)?.[1] ?? ids[i],
      title,
      employer,
      city,
      salary: salaryParts.salary,
      salaryMinAmount: salaryParts.salaryMinAmount,
      salaryCurrency: salaryParts.salaryCurrency,
      datePosted,
      isRemote,
      description,
    });
  }

  return cards;
}

export function cardToJob(
  card: RobotaListingCard,
  requestedCity: string | null,
): CreateJobInput {
  const jobUrl = card.href.startsWith("http")
    ? card.href
    : `${BASE_URL}${card.href}`;

  // Each card carries its own city regardless of the search URL, so location
  // evidence stays "approximate" even for nationwide searches. Fall back to the
  // requested city when the card itself has none.
  const city = card.city ?? requestedCity ?? null;
  const location = city || (card.isRemote ? "Remote (Ukraine)" : "Ukraine");
  const locationEvidence: JobLocationEvidence = {
    rawLocation: city,
    location,
    countryKey: "ukraine",
    country: "ukraine",
    evidenceQuality: city ? "approximate" : "weak",
    source: "robota",
    sourceNotes: ["Robota.ua is scoped to Ukraine in this extractor."],
  };

  return {
    source: "robota",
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

const CITY_SLUGS: Record<string, string> = {
  Київ: "kyiv",
  Київщина: "kyivska",
  Львів: "lviv",
  Одеса: "odesa",
  Харків: "kharkiv",
  Дніпро: "dnipro",
  Дніпропетровськ: "dnipro",
  Запоріжжя: "zaporizhzhia",
  Вінниця: "vinnytsia",
  Полтава: "poltava",
  Черкаси: "cherkasy",
  Житомир: "zhytomyr",
  Луцьк: "lutsk",
  Рівне: "rivne",
  "Івано-Франківськ": "ivano-frankivsk",
  Ужгород: "uzhhorod",
  Тернопіль: "ternopil",
  Хмельницький: "khmelnytskyi",
  Чернігів: "chernihiv",
  Чернівці: "chernivtsi",
  "Кривий Ріг": " kryvyi-rih",
};

function resolveCitySlug(city: string): string {
  const trimmed = city.trim();
  const exact = CITY_SLUGS[trimmed]?.trim().toLowerCase();
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  for (const [name, slug] of Object.entries(CITY_SLUGS)) {
    if (name.toLowerCase() === lower) return slug.trim().toLowerCase();
  }
  // Fall back to a latinized form; robota accepts ASCII slugs for major cities.
  return lower.replace(/\s+/g, "-");
}

export function buildSearchUrls(args: {
  terms: string[];
  cities: Array<string | null>;
}): string[] {
  const urls: string[] = [];
  for (const city of args.cities) {
    for (const term of args.terms) {
      const slug = city ? resolveCitySlug(city) : NATIONWIDE_SLUG;
      const encodedTerm = encodeURIComponent(term || "робота");
      urls.push(`${BASE_URL}/zapros/${encodedTerm}/${slug}`);
    }
  }
  return urls;
}

function buildPageUrl(baseUrl: string, pageNo: number): string {
  if (pageNo <= 1) return baseUrl;
  return `${baseUrl}/params;page=${pageNo}`;
}

function resolveRunCities(cities: string[] | undefined): Array<string | null> {
  const normalized = (cities ?? []).map((city) => city.trim()).filter(Boolean);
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
  onPage: (pageNo: number, cards: RobotaListingCard[]) => void;
}): Promise<{ cards: RobotaListingCard[]; challengeRequired?: string }> {
  const storageDir = getCloudflareCookieStorageDir(params.cookieStorageDir);
  const context = await params.browser.newContext({
    viewport: { width: 1440, height: 900 },
    ...(params.userAgent ? { userAgent: params.userAgent } : {}),
  });
  await loadCookies(context, EXTRACTOR_ID, storageDir);
  const page = await context.newPage();
  const cards: RobotaListingCard[] = [];

  try {
    let pageNo = 1;

    while (pageNo <= MAX_PAGES && cards.length < params.maxJobs) {
      if (params.shouldCancel?.()) break;

      await page.goto(buildPageUrl(params.url, pageNo), {
        waitUntil: "domcontentloaded",
        timeout: NAVIGATION_TIMEOUT_MS,
      });

      const challenge = await assertNoBlockingChallenge(
        page,
        buildPageUrl(params.url, pageNo),
        storageDir,
      );
      if (challenge) {
        return { cards: [], challengeRequired: challenge };
      }

      // robota ships a ~12 KB Cloudflare JS-detect shell at domcontentloaded
      // and renders the listing cards via JS ~2s later. Reading content()
      // immediately parses the empty shell as a real page — 0 cards, silent
      // "success: true, jobs: 0". Wait for the first card so the listings are
      // in the DOM. A genuinely empty search never renders one, so the
      // timeout is caught and we parse whatever is there (still 0 cards).
      try {
        await page.waitForSelector("a.new-design-card", {
          timeout: LISTING_RENDER_TIMEOUT_MS,
        });
      } catch {
        // Timeout means either a genuinely empty listing or a wall we don't
        // block on — parse the current DOM either way.
      }

      const html = await page.content();
      const pageCards = parseRobotaListingCards(html);
      cards.push(...pageCards);
      params.onPage(pageNo, pageCards);

      // robota shows ~20 cards per page; a short page means the last one.
      if (pageCards.length === 0 || pageCards.length < 20) break;

      pageNo += 1;
      await page.waitForTimeout(PAGE_DELAY_MS);
    }

    return { cards };
  } finally {
    await context.close();
  }
}

export async function runRobota(
  options: RunRobotaOptions = {},
): Promise<RobotaResult> {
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
          : "Unexpected error while running Robota.ua extractor.",
    };
  } finally {
    await browser?.close();
  }
}
