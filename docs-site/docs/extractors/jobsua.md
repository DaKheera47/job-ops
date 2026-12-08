---
id: jobsua
title: Jobs.ua Extractor
description: Ukraine-only job discovery through the Jobs.ua sitemap and per-vacancy JobPosting JSON-LD.
sidebar_position: 12
---

## What it is

Original website: [Jobs.ua](https://jobs.ua/)

This extractor crawls Jobs.ua, one of the largest general Ukrainian job boards. Jobs.ua renders its search results client-side (JavaScript), so the listing pages themselves are not scrapeable — instead the extractor reads the public sitemap (`https://jobs.ua/sitemap.xml` → the Ukrainian `NNNN_jobs.xml` jobs sitemap) to enumerate every live vacancy, then fetches each candidate's detail page, where a structured `JobPosting` JSON-LD block carries the title, employer, salary, employment type, dates, and full description.

No Jobs.ua account or API key is required.

## Why it exists

Jobs.ua covers the broad Ukrainian labour market — not just IT — and publishes salary, posting date, and expiry that other boards omit. Because the data is server-rendered as `JobPosting` JSON-LD on each vacancy page, the extractor gets clean structured fields without browser automation, while the sitemap sidesteps the JS-only listing pages.

## How to use it

1. Open **Jobs > Find jobs** and build or enter your search.
2. In **Configure your search**, enable **Jobs.ua** under sources.
3. Select **Ukraine** as the country (Jobs.ua runs only for Ukraine).
4. Set search terms, cities, and the usual result limit.
5. Select **Run search**.

Defaults and constraints:

- The extractor runs only when the selected country is `ukraine`; other countries return no jobs.
- Search terms are matched against the vacancy URL slug (a latinized Ukrainian phrase such as `job-recruitment-officer-3857248`), so the filter runs before any detail page is fetched. Multi-word terms must all appear in the slug.
- City filtering is applied locally. Jobs.ua encodes the city in the page's `og:title` in the Ukrainian locative case (`Одесі`, `Львові`); the extractor resolves a known-city table so you can type Latin (`Odesa`, `Lviv`) or Cyrillic (`Одеса`, `Львів`) nominative forms.
- Remote listings are detected from an inline title marker (`(Remote)`, `віддалено`, `удаленно`) and marked `isRemote`.
- `JOBSUA_MAX_JOBS` (or the shared result budget `jobspyResultsWanted`) controls the cap; it defaults to 50. Detail pages are fetched one at a time until the cap is reached, so the crawl stops early once you have enough.
- Salary is read from `baseSalary` and rendered as `<amount> <currency>` (typically UAH). A `0` salary is treated as "not published".
- The job link and application link point to the Jobs.ua vacancy page.

## Common problems

### Jobs.ua does not appear or returns nothing

- Confirm the selected country is Ukraine. The extractor is gated to `ukraine` and returns zero jobs otherwise.
- Check that the running build contains the Jobs.ua extractor package and the shared `jobsua` source catalog entry.
- Check `GET /api/jobsua/health` for runtime discovery or upstream errors.

### Search returns nothing

- Terms are matched against the URL slug, which is a latinized Ukrainian phrase. English terms match only when the posting itself was written with an English title (e.g. `backend-engineer`). A Ukrainian-titled vacancy may not match an English term — try the English title the employer used, or broaden the term.
- City filtering resolves known Ukrainian cities only. A city outside the table falls back to transliteration; if it still does not match, clear the city filter.

### Salary or dates look wrong

- Salary comes from `baseSalary`; postings that publish no salary show no value.
- Dates are published as bare local date-times (no timezone) and are surfaced as-is.

## Related pages

- [Extractors Overview](/docs/next/extractors/overview)
- [Pipeline Run](/docs/next/features/pipeline-run)
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
