import {
  normalizeCountryKey,
  SUPPORTED_COUNTRY_INPUTS,
} from "@shared/location-support.js";
import { resolveSearchCities } from "@shared/search-cities.js";
import type {
  ExtractorManifest,
  ExtractorRuntimeContext,
} from "@shared/types/extractors";
import type { CreateJobInput } from "@shared/types/jobs";
import { detailSchema, origin, pageSchema, readCard, toJob } from "./listing";

const maxPageSize = 48;
const maxPages = 5;

function request(url: URL) {
  return fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "JobOps (+https://github.com/DaKheera47/job-ops)",
    },
    signal: AbortSignal.timeout(20_000),
  });
}

async function fetchDetail(slug: string) {
  try {
    const response = await request(
      new URL(`/api/jobs/${encodeURIComponent(slug)}`, origin),
    );
    if (response.status === 404) return null;
    if (!response.ok) return undefined;
    const detail = detailSchema.safeParse(await response.json());
    if (detail.success)
      return detail.data.status === "closed" || !detail.data.canApply
        ? null
        : detail.data;
  } catch {
    // A temporary detail failure leaves the search card usable.
  }
  return undefined;
}

// JobOps treats "worldwide" as a job's explicit eligibility. Cerulean
// supplies the workplace country, so advertise individual countries only.
const supportedCountries = SUPPORTED_COUNTRY_INPUTS.filter(
  (country) => country !== "worldwide" && country !== "usa/ca",
);
const countryNames = new Set<string>(
  supportedCountries.map(normalizeCountryKey),
);

interface SearchArea {
  country: string;
  location: string;
  regions: string[];
}

function searchAreas(context: ExtractorRuntimeContext): SearchArea[] {
  const plan = context.sourceLocationPlan;
  const selected = normalizeCountryKey(
    plan ? plan.requestedCountry : context.selectedCountry,
  );
  const country = selected === "worldwide" ? "" : selected;
  const cities = plan
    ? plan.requestedCities
    : resolveSearchCities({
        single:
          context.settings.searchCities ?? context.settings.jobspyLocation,
      });
  const places = cities.filter((city) => {
    const name = normalizeCountryKey(city);
    return name && name !== country && name !== "worldwide";
  });
  if (!places.length) return [{ country, location: "", regions: [] }];
  return places.map((entry) => {
    const [location, ...regions] = entry
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const last = normalizeCountryKey(regions.at(-1));
    // With a country selected a suffix may instead be a region (Georgia, US).
    // Preserve it for matching the card's region if it differs from the country.
    let effectiveCountry = country;
    if (
      last &&
      (last === country ||
        (!country && countryNames.has(last) && last.length > 2))
    ) {
      effectiveCountry = last;
      regions.pop();
    }
    return { country: effectiveCountry, location, regions };
  });
}

async function searchArea(
  term: string,
  area: SearchArea,
  budget: number,
  known: Set<string>,
  found: Map<string, CreateJobInput>,
  context: ExtractorRuntimeContext,
) {
  const url = new URL("/api/search", origin);
  url.searchParams.set("query", term);
  if (area.country) url.searchParams.set("country", area.country);
  if (area.location) url.searchParams.set("location", area.location);
  const start = found.size;
  url.searchParams.set("limit", String(Math.min(maxPageSize, budget)));
  let offset = 0;
  for (let page = 0; page < maxPages && found.size - start < budget; page++) {
    if (context.shouldCancel?.()) return;
    url.searchParams.set("offset", String(offset));
    const response = await request(url);
    if (!response.ok)
      throw new Error(`Cerulean search returned HTTP ${response.status}`);
    const parsed = pageSchema.safeParse(
      await response.json().catch(() => null),
    );
    if (!parsed.success)
      throw new Error("Cerulean returned an invalid search response");
    const { results, hasMore } = parsed.data;
    for (const raw of results) {
      if (context.shouldCancel?.() || found.size - start >= budget) return;
      const row = readCard(raw);
      if (!row || found.has(row.url)) continue;
      if (
        !area.regions.every(
          (region) =>
            row.region?.localeCompare(region, "en", { sensitivity: "base" }) ===
            0,
        )
      )
        continue;
      const detail = known.has(row.url)
        ? undefined
        : await fetchDetail(row.slug);
      if (detail !== null) found.set(row.url, toJob(row, detail));
    }
    if (!hasMore || !results.length) return;
    offset += results.length;
  }
}

export const manifest: ExtractorManifest = {
  id: "cerulean",
  displayName: "Cerulean",
  providesSources: ["cerulean"],
  locationCapabilities: {
    cerulean: { supportedCountryKeys: supportedCountries },
  },
  async run(context) {
    const found = new Map<string, CreateJobInput>();
    if (context.shouldCancel?.()) return { success: true, jobs: [] };
    const known = new Set(await context.getExistingJobUrls?.());
    const requested = Number.parseInt(
      context.settings.jobspyResultsWanted ?? "",
      10,
    );
    const perTerm = requested > 0 ? requested : 50;
    const areas = searchAreas(context);
    const terms = [
      ...new Set(
        context.searchTerms.map((term) => term.trim()).filter(Boolean),
      ),
    ];
    try {
      for (const [i, term] of terms.entries()) {
        const start = found.size;
        context.onProgress?.({
          phase: "list",
          currentUrl: term,
          termsProcessed: i,
          termsTotal: terms.length,
          detail: term,
        });
        for (const [index, area] of areas.entries()) {
          if (context.shouldCancel?.())
            return { success: true, jobs: [...found.values()] };
          const remaining = perTerm - (found.size - start);
          if (remaining <= 0) break;
          await searchArea(
            term,
            area,
            Math.ceil(remaining / (areas.length - index)),
            known,
            found,
            context,
          );
        }
        context.onProgress?.({
          phase: "list",
          currentUrl: term,
          termsProcessed: i + 1,
          termsTotal: terms.length,
          jobCardsFound: found.size,
          detail: term,
        });
      }
      return { success: true, jobs: [...found.values()] };
    } catch (error) {
      return {
        success: false,
        jobs: [],
        error:
          error instanceof Error ? error.message : "Cerulean search failed",
      };
    }
  },
};

export default manifest;
