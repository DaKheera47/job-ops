---
id: jobspipe
title: JobsPipe
description: Job postings from 60+ sources in 160+ countries through the JobsPipe job search API.
sidebar_position: 10
---

[JobsPipe](https://jobspipe.dev/?utm_source=job-ops&utm_medium=integration&utm_campaign=providers) is a job postings API. It collects live postings from job boards, public employment services and company career sites, then normalizes them into one schema. This extractor searches it with your pipeline's search terms, country, cities and workplace types.

## Why it exists

One source that covers many countries and boards, with salary, seniority, workplace type and company details already parsed. It needs no browser, scraper or proxy.

## Setup

1. Create an account at [jobspipe.dev](https://jobspipe.dev/?utm_source=job-ops&utm_medium=integration&utm_campaign=providers) and copy an API key (it starts with `jp_live_`).
2. Add it to your `.env`:

```
JOBSPIPE_API_KEY=jp_live_xxxxxxxxxxxx
```

Once `JOBSPIPE_API_KEY` is set and the app has restarted, JobsPipe appears in the pipeline source list.

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `JOBSPIPE_API_KEY` | Yes | — | JobsPipe API key |

The number of results per search term comes from the shared `jobspyResultsWanted` setting (up to 100 per term).

## How it searches

- Each search term becomes one `POST /v1/jobs/search` request, matched against job titles.
- The selected country and cities are passed as filters. Workplace types are passed when you select fewer than all three. Postings whose workplace type isn't known are then left out, so expect fewer results.
- Only postings from the last 30 days are requested, newest first, with at most 5 per company so one employer can't fill a page.
- Results are de-duplicated by URL across terms. The apply link prefers the employer's own form when the board gives one.

## Cost

JobsPipe charges one credit per posting returned, so the per-term result limit is also your spend limit. A run with 3 search terms at 50 results each reads at most 150 postings. There is a free plan to try it. See [pricing](https://jobspipe.dev/pricing?utm_source=job-ops&utm_medium=integration&utm_campaign=providers) for paid plans.

## Common problems

**JobsPipe source not showing in the pipeline UI**
Ensure `JOBSPIPE_API_KEY` is set and the app has been restarted. The source is gated on the key being present.

**"JobsPipe rejected the API key"**
The key is wrong or was revoked. Copy it again from your JobsPipe dashboard.

**"JobsPipe account is out of credits"**
The run stops at the first term that hits an empty balance and keeps the jobs already found. Add credits or lower the results per term.

## Related pages

- [Extractors Overview](/docs/next/extractors/overview)
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
- [Adzuna](/docs/next/extractors/adzuna) — another API-based extractor that requires credentials
