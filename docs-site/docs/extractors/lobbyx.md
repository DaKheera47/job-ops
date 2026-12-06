---
id: lobbyx
title: Lobby X Extractor
description: Ukraine-only "sector of change" job discovery through Lobby X listing and detail pages.
sidebar_position: 11
---

## What it is

Original website: [Lobby X](https://thelobbyx.com/)

This extractor reads Lobby X, a Ukrainian recruiting platform for the "sector of change" — NGOs, reform teams, independent media, the military, defense tech, and progressive business, with a focus on veterans. It has no public API and no feed, so it reads the rendered **listing pages** directly and, for the jobs it keeps, fetches each **detail page** for the full description. No credential is required.

## Why it exists

Lobby X concentrates Ukrainian roles in a niche that generic IT and EU aggregators miss: public-sector reform, non-profits, procurement, miltech, and veteran reintegration. Its listing pages encode machine-readable state in the markup (open/closed status, work format, employment type, sector, and specialty), which lets the extractor filter locally without touching every job, and fetches detail pages only for the jobs that survive filtering.

## How to use it

1. Open **Jobs > Find jobs** and build or enter your search.
2. In **Configure your search**, enable **Lobby X** under sources.
3. Select **Ukraine** as the country (Lobby X runs only for Ukraine).
4. Set search terms and, optionally, a city.
5. Select **Run search**.

Defaults and constraints:

- The extractor runs only when the selected country is `ukraine`; other countries return no jobs.
- With no city selected, it crawls the homepage listing, paginating WordPress `/page/N/` pages up to a limit.
- With a city selected, it crawls that city's archive (`/city/<slug>/`), where city slugs are romanized (`kyiv`, `lviv`). The archive keys every listing on the page, so the selected city is applied to all results on that page.
- Search terms are matched locally against title, employer, sector, and specialty; Lobby X has no server-side search that the extractor can use.
- Closed vacancies (marked in the listing markup) are skipped, and a detail page that says the vacancy is already closed is dropped.
- `LOBBYX_MAX_JOBS` (or the shared budget `jobspyResultsWanted`) caps the number of jobs returned; it defaults to 50.
- Lobby X listing pages do not publish salary or a posting date, so those fields are left empty. Work format (`remote`/`hybrid`/`office`) and employment type are read from the listing markup.

## Common problems

### Lobby X does not appear or returns nothing

- Confirm the selected country is Ukraine. The extractor is gated to `ukraine`.
- Check that the running build contains the Lobby X extractor package and the shared `lobbyx` source catalog entry.
- Check `GET /api/lobbyx/health` for runtime discovery or upstream errors.

### A run returns fewer jobs than requested

- Lobby X has no server-side search. A term that matches nothing in titles, employers, or categories returns nothing; broaden the term or clear it to take the whole listing.
- City filtering keys on the whole city archive. A city Lobby X does not have an archive for returns nothing.

### Cloudflare or a blocked request

- Lobby X sits behind Cloudflare. A `403` or challenge response fails that run without exposing the upstream body. Retry later, or temporarily disable Lobby X while keeping other sources enabled.

## Related pages

- [Extractors Overview](/docs/next/extractors/overview)
- [Pipeline Run](/docs/next/features/pipeline-run)
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
