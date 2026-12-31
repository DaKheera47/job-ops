---
id: freshremoteroles
title: FreshRemoteRoles Extractor
description: Find remote jobs using the public FreshRemoteRoles feed.
sidebar_position: 12
---

## Getting started

Select **FreshRemoteRoles** in the pipeline and include remote work in your workplace preferences. The [public feed](https://freshremoteroles.com/developers/api) needs no account or API key.

For example, select **United Kingdom** and search for **engineer**. The feed includes roles open to UK applicants, including worldwide roles. City filters do not narrow this remote feed.

## Matching and limits

- Each search term matches a case-insensitive substring of the title, company or technology labels. Try separate terms for alternative titles.
- All terms share one scan of up to five pages (500 listings). Each new job counts toward its first matching term with room under the results limit (`jobspyResultsWanted`, default 50). A narrow search may return fewer matches.
- JobOps skips known URLs and repeated job IDs. Open the FreshRemoteRoles listing for the full description and application instructions.
- Requests within a scan are spaced at least 2.1 seconds apart. The provider allows 30 requests per minute per IP, so avoid overlapping runs. If a request fails or the feed snapshot changes, the run discards partial results. Try again later.
