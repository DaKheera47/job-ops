import {
  getCountryIso2Code,
  getCountryNameVariants,
  normalizeCountryKey,
  SUPPORTED_COUNTRY_KEYS,
} from "./location-support.js";

const SUPPORTED_COUNTRY_KEY_SET = new Set<string>(SUPPORTED_COUNTRY_KEYS);

const UNAMBIGUOUS_COUNTRY_SHORT_ALIASES = new Set(["uk", "us", "usa", "uae"]);

export function normalizeLocationToken(
  value: string | null | undefined,
): string {
  const normalized = value?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
  if (!normalized) return "";
  return normalizeCountryKey(normalized);
}

function tokenizeLocationRaw(value: string | null | undefined): string[] {
  const cleaned = (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.split(" ") : [];
}

export function parseSearchCitiesSetting(
  value: string | null | undefined,
): string[] {
  const trimmed = value?.trim();
  if (!trimmed) return [];
  const split = trimmed.includes("|")
    ? trimmed.split("|")
    : trimmed.includes("\n")
      ? trimmed.split("\n")
      : [trimmed];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of split) {
    const normalized = raw.trim();
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

interface ResolveSearchCitiesOptions {
  list?: string[] | null;
  single?: string | null;
  env?: string | null;
  fallback?: string | null;
}

export function resolveSearchCities(
  options: ResolveSearchCitiesOptions,
): string[] {
  // Priority order:
  // 1) explicit list (searchCities array in config)
  // 2) explicit single value
  // 3) environment fallback
  // 4) final hardcoded/default fallback
  if (options.list && options.list.length > 0) {
    const parsedList = parseSearchCitiesSetting(options.list.join("|"));
    if (parsedList.length > 0) return parsedList;
  }

  const fallbackCandidates = [options.single, options.env, options.fallback];
  for (const candidate of fallbackCandidates) {
    if (candidate === null || candidate === undefined) continue;
    const parsed = parseSearchCitiesSetting(candidate);
    if (parsed.length > 0) return parsed;
  }

  return [];
}

export function serializeSearchCitiesSetting(cities: string[]): string | null {
  if (cities.length === 0) return null;
  return cities.join("|");
}

export function shouldApplyStrictCityFilter(
  city: string,
  country: string,
): boolean {
  const normalizedCity = normalizeLocationToken(city);
  const normalizedCountry = normalizeCountryKey(country);
  if (!normalizedCity || !normalizedCountry) return false;
  return normalizedCity !== normalizedCountry;
}

export function matchesRequestedCity(
  jobLocation: string | undefined,
  requestedCity: string,
): boolean {
  return matchesRequestedLocationTokens(jobLocation, requestedCity);
}

function containsTokenSequence(
  haystack: readonly string[],
  needle: readonly string[],
): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;

  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    let matches = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }

  return false;
}

function matchesRequestedLocationTokens(
  jobLocation: string | undefined,
  requestedLocation: string,
): boolean {
  const rawJobTokens = tokenizeLocationRaw(jobLocation);
  const rawRequestedTokens = tokenizeLocationRaw(requestedLocation);
  if (containsTokenSequence(rawJobTokens, rawRequestedTokens)) return true;

  const normalizedJobTokens = tokenizeLocationRaw(
    normalizeLocationToken(jobLocation),
  );
  const normalizedRequestedTokens = tokenizeLocationRaw(
    normalizeLocationToken(requestedLocation),
  );
  return containsTokenSequence(normalizedJobTokens, normalizedRequestedTokens);
}

function matchesRequestedCountryCode(
  jobLocation: string | undefined,
  countryCode: string,
): boolean {
  const parts = (jobLocation ?? "")
    .split(",")
    .map((part) => normalizeLocationToken(part))
    .filter(Boolean);

  // A two-part location is ambiguous: city/country and city/subdivision use
  // the same shape (Berlin, DE vs Wilmington, DE).
  return parts.length !== 2 && getCountryIso2Code(parts.at(-1)) === countryCode;
}

export function matchesRequestedCountry(
  jobLocation: string | undefined,
  requestedCountry: string,
): boolean {
  const normalizedCountry = normalizeCountryKey(requestedCountry);
  if (!normalizedCountry) return false;

  const iso2 = getCountryIso2Code(normalizedCountry);
  if (iso2 && matchesRequestedCountryCode(jobLocation, iso2)) return true;

  return getCountryNameVariants(normalizedCountry).some((candidate) =>
    matchesRequestedLocationTokens(jobLocation, candidate),
  );
}

/**
 * Infer a canonical country key directly from explicit country text in a job
 * location string without guessing on ambiguous two-part city/state strings
 * (such as "San Francisco, CA" or "Berlin, DE").
 */
export function inferCountryKeyFromLocationText(
  location: string | null | undefined,
): string | null {
  if (!location?.trim()) return null;

  const rawParts = location
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (rawParts.length === 0) return null;

  for (let i = rawParts.length - 1; i >= 0; i -= 1) {
    const segment = rawParts[i].toLowerCase().replace(/\s+/g, " ").trim();
    if (!segment) continue;

    // Never treat a bare 2-letter code in a 2-part location as a country unless
    // it is an unambiguous country alias (e.g. UK, US), to avoid confusing US
    // states like CA/DE/IN/GA with ISO-2 country codes.
    if (
      rawParts.length === 2 &&
      i === 1 &&
      /^[a-z]{2}$/.test(segment) &&
      !UNAMBIGUOUS_COUNTRY_SHORT_ALIASES.has(segment)
    ) {
      continue;
    }

    const canonical = normalizeCountryKey(segment);
    if (
      canonical &&
      canonical !== "worldwide" &&
      canonical !== "usa/ca" &&
      SUPPORTED_COUNTRY_KEY_SET.has(canonical)
    ) {
      return canonical;
    }

    if (rawParts.length !== 2 && i === rawParts.length - 1) {
      const iso2 = getCountryIso2Code(segment);
      if (iso2) {
        const displayName = new Intl.DisplayNames(["en"], {
          type: "region",
        }).of(iso2);
        const fromIso2 = normalizeCountryKey(displayName);
        if (fromIso2 && SUPPORTED_COUNTRY_KEY_SET.has(fromIso2)) {
          return fromIso2;
        }
      }
    }
  }

  return null;
}
