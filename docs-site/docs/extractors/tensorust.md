---
id: tensorust
title: LinkedIn via Tensorust
description: Monitor a bounded sample of public LinkedIn listings without a Python environment.
---

Choose **LinkedIn via Tensorust** in the automatic run source picker. The existing LinkedIn source uses JobSpy and remains separate. Select only one if you want to avoid overlapping results.

This source sends each search term and location to `tools.tensorust.com` for a free public lookup. Keep private details out of those fields. The request excludes your resume, scoring instructions, cookies, and API keys. No Python setup or Tensorust account is needed.

## Monitor a saved search

For a recurring search, configure your existing scheduler or n8n HTTP step to send an authenticated `POST /api/pipeline/run` to **your JobOps instance** with a JSON body like this:

```json
{
  "sources": ["tensorust"],
  "searchTerms": ["software engineer"],
  "country": "united kingdom",
  "cityLocations": ["London"]
}
```

Avoid overlapping runs. This starts the normal pipeline, including any downstream scoring or model usage configured in JobOps. The extractor does not schedule itself.

## Coverage

- The extractor searches up to six term/location pairs per run in order. If there are no cities it searches the selected country. Use small sets of terms and locations for each recurring run.
- The free endpoint returns up to ten cards per pair. A smaller positive `jobspyResultsWanted` lowers that limit. Jobs are identified by LinkedIn posting ID. A posting can fall outside the sample between runs.
- Cards may lack a salary or description. Public access can be restricted. The source stops on access or rate-limit errors and reports partial results.
- For an interactive comparison outside JobOps, the [Tensorust comparison page](https://tools.tensorust.com/linkedin-jobs?channel=jobops#intent=compare) offers a separate $4.99 seven-day pass without renewal. It does not increase JobOps limits or unlock restricted listings. No search data is included in this link.
