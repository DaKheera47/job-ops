---
id: workua
title: Work.ua Extractor
description: Ukraine-only job discovery through Work.ua listing pages, run in a Camoufox browser behind Cloudflare.
sidebar_position: 13
---

## What it is

Original website: [Work.ua](https://www.work.ua/)

This extractor crawls Work.ua, one of the largest general Ukrainian job boards. Work.ua protects its pages with a Cloudflare managed challenge, and its vacancy detail pages carry no structured data — so the extractor runs in a real browser and reads the **listing pages**, where every job card already carries the title, employer, salary, posting date, employment mode, and a description preview. It paginates those listing pages instead of fetching each vacancy individually.

No Work.ua account or API key is required.

## Why it exists

Work.ua covers the broad Ukrainian labour market — not just IT — and publishes salary ranges, posting dates, and remote markers that other boards omit. Because the listing cards are server-rendered with all the needed fields, one paginated listing pass yields many jobs without visiting each detail page. The browser is required only to pass Cloudflare; the parsing itself is plain HTML.

## How to use it

1. Open **Jobs > Find jobs** and build or enter your search.
2. In **Configure your search**, enable **Work.ua** under sources.
3. Select **Ukraine** as the country (Work.ua runs only for Ukraine).
4. Set search terms, cities, and the usual result limit.
5. Select **Run search**.

Defaults and constraints:

- The extractor runs only when the selected country is `ukraine`; other countries return no jobs.
- City filtering is server-side: a city becomes a URL slug (`/jobs-kyiv/`, `/jobs-lviv/`, `/jobs-odesa/`, `/jobs-kharkiv/`, `/jobs-dnipro/`). Pass a Latin slug that Work.ua recognises; unknown cities fall back to the nationwide listing.
- Search terms are sent as a keyword query (`?search=<term>`). An empty term lists the category page.
- Remote listings are detected from the inline `Дистанційно` marker (and a `/remote/` URL segment) and marked `isRemote`.
- `WORKUA_MAX_JOBS` (or the shared result budget `jobspyResultsWanted`) controls the cap; it defaults to 50. Listing pages are walked one at a time until the cap is reached.
- Salary is read from the card's strong span and rendered as a monthly range (typically UAH, sometimes USD/EUR); the minimum of the published range is stored.
- The job link and application link point to the Work.ua vacancy page.

## Common problems

### Work.ua does not appear or returns nothing

- Confirm the selected country is Ukraine. The extractor is gated to `ukraine` and returns zero jobs otherwise.
- Check that the running build contains the Work.ua extractor package, the shared `workua` source catalog entry, and the Camoufox runtime (this extractor launches a browser, unlike the HTTP-only extractors).
- Check `GET /api/workua/health` for runtime discovery or upstream errors.

### A run reports a challenge

- Work.ua sits behind a Cloudflare managed challenge. The extractor retries the challenge and caches the clearance cookie between runs. If the challenge cannot be solved in the run environment, the run fails with a `challengeRequired` signal rather than returning a partial result.
- Camoufox must be installed in the runtime (the Docker image bakes it in). A missing browser fails the run with a launch error.

### Search returns nothing

- City slugs are Latin-transliterated and must match a Work.ua page. If a city returns nothing, clear the city filter or use a slug Work.ua publishes.
- English terms match only postings written with an English title; a Ukrainian-titled vacancy may not match an English term.

### Salary or dates look wrong

- Salary comes from the card's strong span; postings that publish no salary show no value, and a range is stored as its minimum.
- Dates are parsed from the card's published date (a Ukrainian genitive month, e.g. `від 6 березня 2026`) and surfaced as an ISO timestamp.

## Related pages

- [Extractors Overview](/docs/next/extractors/overview)
- [Pipeline Run](/docs/next/features/pipeline-run)
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
