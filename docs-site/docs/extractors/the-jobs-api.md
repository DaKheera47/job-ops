---
id: the-jobs-api
title: The Jobs API Extractor
description: Free US sample and account search for the United States, Canada, the United Kingdom, Australia and Germany through The Jobs API, integrated into automatic pipeline runs.
sidebar_position: 12
---

## What it is

Original website: The [Jobs API](https://thejobsapi.com)

This extractor searches The [Jobs API](https://thejobsapi.com/docs/jobs) with `GET https://api.thejobsapi.com/v1/jobs` and maps the results into job-ops. Each job arrives with its full description, so there is no second request per job.

The source stays hidden until you enable the sample or configure an account key.

API reference: The [Jobs API](https://thejobsapi.com/docs) documentation

## Why it exists

The Jobs API collects postings from employers' own applicant tracking systems and careers pages in five countries. It returns the link to the original posting, structured city, region and country fields, the work arrangement, and the salary when the employer states one, without browser automation.

## How to use it

### Try with free sample jobs

Set `THEJOBSAPI_MODE=sample` in the server environment and restart job-ops. In **Jobs > Find jobs**, select **United States** and **The Jobs API**. Try one title and leave Cities blank for the widest search.

The [shared sample](https://thejobsapi.com/docs#us-preview) contains 500 US jobs refreshed daily at midnight UTC. This server setting applies to all workspaces. It sends no key, even if one is saved. Title matching uses plain text. The extractor filters cities locally within the requested results, so a narrow search can be empty. Use a state code to distinguish namesakes, for example `Portland, OR`. The health check requests one sample job.

### Connect your account

Leave `THEJOBSAPI_MODE=account` (the default) for full search. The free 14-day trial needs no card. Continuing after the trial requires a subscription.

1. [Start a free trial](https://thejobsapi.com/sign-up) or choose a plan on the [pricing page](https://thejobsapi.com/pricing), then create a key on the [API keys page](https://thejobsapi.com/dashboard/keys).
2. Add it to your `.env` and restart job-ops:

```bash
THEJOBSAPI_KEY=tja_live_xxxxxxxxxxxx
```

3. Open **Jobs > Find jobs**, select the United States, Canada, the United Kingdom, Australia or Germany, and enable **The Jobs API** under sources.
4. Set search terms, cities, workplace types and the usual result limit, then select **Run search**.

Defaults and constraints:

- The Jobs API is offered only for the five countries above. Each search reads one country.
- Search terms are sent one at a time as the `title` parameter, so they match job titles. The API's search syntax passes through: `"exact phrase"`, `OR`, `-exclude` and `prefix*`.
- Each selected city is searched separately as the `city` parameter, and the shared result limit is split across the selected cities. Add the region when a city name is ambiguous, for example `Toronto, ON` or `Glasgow, Scotland`.
- When **Remote** is the only workplace type, `remote=true` is sent. When **Remote** is not selected, `remote=false` is sent. Hybrid and onsite are filtered locally, and jobs that do not state an arrangement are kept.
- The job link is the original posting. The application link is the employer's separate application link when there is one.
- Salary is the employer's stated figure in its own currency and period, for example `CAD 102,960–120,120/year` or `USD 28/hour`. It is never estimated or annualised.

### Cost

On the trial and the monthly plans, every request and every job returned counts against the plan. The smallest plan is $15 a month for 10,000 jobs and 5,000 requests; check the [pricing page](https://thejobsapi.com/pricing) for current prices.

The extractor counts every returned record against the limit for that term, including duplicates and jobs excluded by local filters. It requests up to 100 jobs at a time and makes at most 5 requests per term and city, including retries. A run with 3 search terms, no city and a result limit of 50 uses at most 150 jobs. In account mode the health check at `GET /api/thejobsapi/health` searches the UK for up to one job. A key limited to a different country may fail the probe even if a search in that country works.

## Common problems

### The Jobs API does not appear under Sources

- Check the server mode and restart job-ops. Account mode requires `THEJOBSAPI_KEY`. Sample mode supports only the United States.
- Check that the selected country is one of the five supported countries.

### The run reports a rejected key, an ended trial or a plan limit

- `401`: the key is mistyped or revoked. Create a new one on the [API keys page](https://thejobsapi.com/dashboard/keys).
- `402`: the free trial has ended and no plan is active. Choose a plan on the [pricing page](https://thejobsapi.com/pricing).
- `403`: the plan does not include the selected country.
- `429` with a used-up allowance: the plan's jobs or requests for the period are used up.

In each case the run stops asking and keeps the jobs it already found. Other sources in the same run are not affected.

### A search term or city is skipped

- If a city search returns `400` or no jobs, check the city and country. Add the region, for example `Portland, OR`.
- A rate-limit `429`, a `5xx` response or a timeout is retried once. If the retry also fails, that search is skipped and reported, and the other search terms and cities still run.

## Related pages

- [Extractors Overview](/docs/next/extractors/overview)
- [Pipeline Run](/docs/next/features/pipeline-run)
- [Add an Extractor](/docs/next/workflows/add-an-extractor)
