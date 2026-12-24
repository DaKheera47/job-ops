---
id: dou
title: DOU Extractor
description: Ukraine-only IT job discovery through the DOU public RSS feed.
sidebar_position: 11
---

## What it is

Original website: [DOU](https://jobs.dou.ua/)

This extractor reads the public DOU vacancies RSS feed (`GET https://jobs.dou.ua/vacancies/feeds/?search=<term>`) and maps each item into job-ops. No DOU account or API key is required, and the feed returns the full job body as HTML in each item, so descriptions are captured without detail-page scraping.

DOU is the canonical Ukrainian IT job board. Listings are written in Ukrainian and English and cover Kyiv, Lviv, Odesa, Kharkiv, Dnipro, and remote (`віддалено`) roles.

## Why it exists

DOU concentrates Ukrainian and Ukraine-remote tech roles that generic EU aggregators under-index. Its RSS feed exposes structured listing data — title, employer, salary, location, and the full job description — without browser automation or another credential, which keeps the extractor small and dependency-free.

## How to use it

1. Open **Jobs > Find jobs** and build or enter your search.
2. In **Configure your search**, enable **DOU** under sources.
3. Select **Ukraine** as the country (DOU runs only for Ukraine).
4. Set search terms, cities, and the usual result limit.
5. Select **Run search**.

Defaults and constraints:

- The extractor runs only when the selected country is `ukraine`; other countries return no jobs.
- Each search term is sent to DOU as the feed's `search` parameter. DOU honors server-side search but returns at most 25 items per request, so broad terms are capped per term.
- City filtering is applied locally. DOU lists Ukrainian cities in Cyrillic (`Київ`, `Львів`); you can type Latin names (`Kyiv`, `Lviv`) and the extractor matches them through Ukrainian transliteration. A city you type that no listing uses filters everything out.
- Remote listings are detected from the location segment `віддалено` and marked `isRemote`.
- `DOU_MAX_JOBS_PER_TERM` (or the shared result budget `jobspyResultsWanted`) controls the per-term cap; it defaults to 50.
- Salary is read from the title metadata where DOU publishes it (typically prefixed `від`, "from"); the prefix is dropped so the value reads as `$4000`.
- The job link and application link point to the DOU vacancy page. The employer board link is derived from the vacancy URL slug, which is not always the employer's display name.

## Common problems

### DOU does not appear or returns nothing

- Confirm the selected country is Ukraine. The extractor is gated to `ukraine` and returns zero jobs otherwise.
- Check that the running build contains the DOU extractor package and the shared `dou` source catalog entry.
- Check `GET /api/dou/health` for runtime discovery or upstream errors.

### Fewer jobs than expected

- DOU's feed returns at most 25 items per search term. Broaden the search term or run several related terms to widen coverage.
- City filtering is exact-ish after transliteration. A misspelled or unrecognized city drops all results for that term; try the English or Ukrainian spelling, or clear the city filter.

### Salary or employer looks wrong

- DOU encodes employer, salary, and location in the item title as comma-separated metadata. Listings that omit salary simply have no salary value.
- Company display names in the title can differ from the URL slug, so the employer board link uses the slug from the vacancy URL rather than the display name.

## Related pages

- [Extractors Overview](/docs/next/extractors/overview)
- [Pipeline Run](/docs/next/features/pipeline-run)
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
