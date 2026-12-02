---
id: cerulean
title: Cerulean
description: Search roles at luxury houses by title, country and city.
sidebar_position: 12
---

## What it is

Cerulean is the job board for luxury professionals. JobOps searches its public API and links each result to the listing on Cerulean, where you can read the role and apply.

## Why it exists

Use this source to find roles such as a watchmaker in Switzerland, a client advisor in Paris or a store manager in Singapore.

## How to use it

1. Open **Jobs > Find jobs** and enter a search term such as `watchmaker`.
2. Under **Configure your search**, select **Cerulean**. Choose a country, such as Switzerland, and optionally add cities. Use the full region name when qualifying a city, for example `Portland, Oregon`.
3. Select **Run search**. No account or API key is required for Cerulean.

JobOps sends the search term, country, city and pagination to Cerulean. It looks up each new listing by its slug for the full description, qualifications and pay when available. Search and detail requests run one at a time. The result limit applies per term and is shared across the selected locations. Each location reads up to five pages of up to 48 listings.

## Common problems

If a search returns few results, broaden the title or remove the city. Choose a specific country to enable Cerulean. The API supplies a workplace location, leaving remote, hybrid and worldwide work eligibility unspecified. If a detail request fails temporarily, JobOps keeps the search excerpt. If Cerulean reports that the role has closed, has disappeared or is no longer accepting applications, JobOps skips it.

## Related pages

- [Extractor overview](/docs/next/extractors/overview)
- [Cerulean developer reference](https://ceruleanjobs.com/about/developers/)
