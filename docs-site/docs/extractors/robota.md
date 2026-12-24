---
id: robota
title: Robota.ua
description: Technical notes for the Robota.ua extractor.
sidebar_position: 12
---

Robota.ua is a Ukrainian job board. The extractor discovers roles from the site's server-rendered `/zapros/<term>/<city>` listing pages, which embed every field needed for a normalized job directly in the card markup — so it does not fetch individual vacancy detail pages.

## How it works

1. **Country gate.** The extractor runs only when the selected country resolves to Ukraine; otherwise it returns an empty result set.
2. **Search URL construction.** For each search term × city combination it builds `https://robota.ua/zapros/<urlencoded-term>/<city-slug>`. Ukrainian city names are mapped to the site's Latin slugs (`Київ` → `kyiv`, `Львів` → `lviv`, …); an unknown city falls back to a Latinized form, and no city means nationwide (`ukraine`).
3. **Pagination.** Additional pages are appended as `/params;page=N`. Pagination stops when a page returns fewer than a full set of cards.
4. **Card parsing.** Each vacancy is a single top-level `<a class="card ... new-design-card" href="/company<id>/vacancy<id>">`. The parser reads the title from the `h2`, the employer from the `santa-mr-20` span, the city from the following span (stripping a `(віддалено)` suffix), salary from the currency-bearing span (`₴` / `USD` / `EUR`), remote status from the `Віддалена робота` label, a relative posted time (`N днів тому`) converted to an approximate ISO timestamp, and a short description from the hidden preview paragraph.

## Location evidence

Every card carries its own city independent of the search URL, so location evidence stays `approximate` even for nationwide searches. Remote-only listings without a city are recorded as `Remote (Ukraine)` with `weak` evidence.

## Runtime requirement

Robota.ua sits behind Cloudflare and blocks requests from datacenter IPs. The extractor therefore runs in an in-process browser (Camoufox via the shared browser tooling, with cookie persistence and challenge handling) rather than plain HTTP. It must run from a network location that can reach the site — a residential or otherwise permitted egress — so CI/Docker environments that egress from blocked IP ranges may see a `challengeRequired` result rather than jobs.

## Controls

- `ROBOTA_MAX_JOBS` — maximum jobs collected per run (default `50`). Falls back to `JOBSPY_RESULTS_WANTED` when unset.

## Health check

`GET /api/robota/health` runs a minimal live probe (one job, Ukraine). A `200` means at least one valid job was returned; a `503` means the probe failed, returned nothing, or hit an unresolved challenge; a `404` means the source id is not registered.

## Related

- [Extractors Overview](/docs/next/extractors/overview)
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
