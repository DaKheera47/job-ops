---
id: google-jobs
title: Google Jobs
description: Google Jobs search through the Apify google-jobs-scraper actor.
sidebar_position: 12
---

Google Jobs aggregates listings from company career pages and many job boards. This extractor uses the [Apify](https://apify.com) platform to run the `khadinakbar/google-jobs-scraper` actor, which searches Google Jobs and returns structured job data.

## Why Apify?

Google Jobs has no public API. The Apify actor returns structured results, so no local browser or proxy setup is needed.

## Setup

1. Create an Apify account at [https://apify.com](https://apify.com).
2. Go to **Account → Integrations** and copy your **API token**.
3. Add it to your `.env`:

```
APIFY_TOKEN=apify_api_xxxxxxxxxxxx
```

That's it. Once `APIFY_TOKEN` is set, the Google Jobs source appears in the pipeline source list. The same token is used by the [Seek](/docs/next/extractors/seek) extractor.

## How it works

- Each search term is sent as one Actor run. When cities are selected, each city is searched separately and the per-term result limit is split across the cities. City entries that are country names are covered by the country filter instead.
- The selected country is sent as an ISO 3166-1 alpha-2 code, for example `DE` or `GB`.
- When **Remote** is the only workplace type, the Actor's `remoteOnly` option is set.
- The per-term limit comes from the shared result limit of the run. Without one, `GOOGLE_JOBS_MAX_JOBS_PER_TERM` is used, which defaults to 50. Each Actor run returns at most 100 results.
- The job link points to the listing's Google Jobs page when the Actor returns one, otherwise to the apply link. The application link is the apply link from the listing.
- Title, company, location, salary, employment type, posting date, description and remote flag are mapped when the Actor returns them. The description is only filled for some listings.
- Results are de-duplicated by job id and URL across terms and cities.
- If one Actor run fails, jobs from the other runs are kept. If every run fails, the source reports the error.
- Runs happen one at a time. Each run is stopped after 120 seconds.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `APIFY_TOKEN` | Yes | none | Apify API token for running actors |
| `GOOGLE_JOBS_MAX_JOBS_PER_TERM` | No | `50` | Max results per search term when the run does not set a result limit |
| `GOOGLE_JOBS_APIFY_ACTOR_ID` | No | `khadinakbar/google-jobs-scraper` | Override the Apify actor |

## Cost

The `khadinakbar/google-jobs-scraper` actor charges per saved job result plus a small fee per run. Prices depend on the Apify plan, so check the actor page for current pricing: [https://apify.com/khadinakbar/google-jobs-scraper](https://apify.com/khadinakbar/google-jobs-scraper). On the free Apify plan, a run returns at most 25 results.

## Common problems

**Google Jobs source not showing in pipeline UI**
Ensure `APIFY_TOKEN` is set in your environment and the app has been restarted. The source is gated on the token being present.

**Actor run fails with status 402 or 403**
Check that the Apify account has enough credit and that `GOOGLE_JOBS_APIFY_ACTOR_ID` points to a published public actor.

**Fewer results than expected**
On the free Apify plan, a run returns at most 25 results. Broaden the search term or location.

## Related pages

- [Extractors Overview](/docs/next/extractors/overview)
- [Seek](/docs/next/extractors/seek), the other Apify-based extractor
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
