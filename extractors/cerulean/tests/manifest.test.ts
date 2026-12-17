import type { ExtractorRuntimeContext } from "@shared/types/extractors";
import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "../src/manifest";

const base: ExtractorRuntimeContext = {
  source: "cerulean",
  selectedSources: ["cerulean"],
  searchTerms: ["watchmaker"],
  selectedCountry: "Switzerland",
  settings: { jobspyResultsWanted: "2" },
};
const row = (slug: string) => ({
  title: "Watchmaker",
  slug,
  url: `https://ceruleanjobs.com/jobs/${slug}/`,
  brand: { name: "Example house" },
  description: "Search excerpt",
  city: "Genève",
  country: "Switzerland",
  region: "Genève",
  pay: "CHF 65,000/year",
  datePosted: "2026-11-30T12:00:00Z",
  department: "manufacturing-artisanal",
});
const page = (slugs: string[], hasMore = false) =>
  Response.json({ results: slugs.map(row), hasMore });
afterEach(() => vi.unstubAllGlobals());

describe("Cerulean discovery", () => {
  it("offers country searches without promising worldwide work eligibility", () => {
    const countries =
      manifest.locationCapabilities?.cerulean?.supportedCountryKeys;
    expect(countries).toContain("switzerland");
    expect(countries).not.toContain("worldwide");
  });

  it("passes the search to Cerulean, credits the source and maps the full role", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page(["new", "stored"]))
      .mockResolvedValueOnce(
        Response.json({
          status: "open",
          canApply: true,
          description: "Full description",
          responsibilities: ["Restore movements"],
          qualifications: ["Watchmaking diploma"],
          skills: ["Polishing"],
          compensation: { min: 65000, currency: "CHF", period: "annual" },
        }),
      );
    vi.stubGlobal("fetch", fetch);
    const result = await manifest.run({
      ...base,
      settings: { searchCities: "Genève, Switzerland" },
      getExistingJobUrls: async () => [row("stored").url],
    });
    expect(result.success).toBe(true);
    const [url, options] = fetch.mock.calls[0];
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      query: "watchmaker",
      location: "Genève",
      country: "switzerland",
      offset: "0",
      limit: "48",
    });
    expect(options.headers["User-Agent"]).toContain("DaKheera47/job-ops");
    expect(fetch.mock.calls[1][0].pathname).toBe("/api/jobs/new");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.jobs[0]).toMatchObject({
      source: "cerulean",
      employer: "Example house",
      jobUrl: row("new").url,
      applicationLink: row("new").url,
      location: "Genève, Switzerland",
      skills: "Polishing",
      salary: "CHF 65,000/year",
      salaryMinAmount: 65000,
      salaryInterval: "yearly",
      jobFunction: "manufacturing-artisanal",
    });
    for (const text of [
      "Full description",
      "Restore movements",
      "Watchmaking diploma",
      "Cerulean",
      row("new").url,
    ])
      expect(result.jobs[0].jobDescription).toContain(text);
    expect(result.jobs[0].isRemote).toBeUndefined();
    expect(result.jobs[1].jobDescription).toContain("Search excerpt");
  });

  it("skips malformed, duplicate and withdrawn rows and advances by the raw page size", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          results: [
            { ...row("outside"), url: "https://example.com/jobs/outside/" },
            row("closed"),
            row("gone"),
            row("no-apply"),
          ],
          hasMore: true,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ status: "closed", canApply: false }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ status: "open", canApply: false }))
      .mockResolvedValueOnce(page(["open", "open", "outage"]))
      .mockResolvedValueOnce(
        Response.json({
          status: "open",
          canApply: true,
          description: "Still open",
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const result = await manifest.run(base);
    expect(result.jobs.map((job) => job.sourceJobId)).toEqual([
      "open",
      "outage",
    ]);
    expect(result.jobs[1].jobDescription).toContain("Search excerpt");
    expect(fetch.mock.calls[4][0].searchParams.get("offset")).toBe("4");
    expect(fetch).toHaveBeenCalledTimes(7);
  });

  it("enforces a per-term limit across multiple cities and overlapping terms", async () => {
    let pageCount = 0;
    const fetch = vi.fn(async (url: URL) => {
      if (url.pathname !== "/api/search")
        return Response.json({ status: "open", canApply: true });
      const id = String(++pageCount);
      return page(["shared", id], true);
    });
    vi.stubGlobal("fetch", fetch);
    const { jobs } = await manifest.run({
      ...base,
      searchTerms: ["watchmaker", "horologist"],
      settings: { searchCities: "Paris|Lyon|Nice", jobspyResultsWanted: "2" },
      selectedCountry: "France",
    });
    expect(jobs).toHaveLength(4);
    expect(new Set(jobs.map((job) => job.jobUrl)).size).toBe(4);
    expect(
      fetch.mock.calls.filter(([url]) => url.pathname === "/api/search"),
    ).toHaveLength(4);
  });

  it("keeps a city without a selected country and scopes a city with an explicit country", async () => {
    const fetch = vi.fn(async (_url: URL) => page([]));
    vi.stubGlobal("fetch", fetch);
    await manifest.run({
      ...base,
      selectedCountry: "",
      settings: { searchCities: "Singapore|Paris, France" },
    });
    expect(
      fetch.mock.calls.map(([url]) => [
        url.searchParams.get("location"),
        url.searchParams.get("country"),
      ]),
    ).toEqual([
      ["Singapore", null],
      ["Paris", "france"],
    ]);
  });

  it("honors a region in a qualified city before fetching details", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          results: [
            {
              ...row("maine"),
              city: "Portland",
              region: "Maine",
              country: "United States",
            },
            {
              ...row("oregon"),
              city: "Portland",
              region: "Oregon",
              country: "United States",
            },
          ],
          hasMore: false,
        }),
      )
      .mockResolvedValueOnce(Response.json({ status: "open", canApply: true }));
    vi.stubGlobal("fetch", fetch);
    const result = await manifest.run({
      ...base,
      selectedCountry: "United States",
      settings: { searchCities: "Portland, Oregon, United States" },
    });
    expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["oregon"]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("stops before any request when cancelled and between requests during a run", async () => {
    let cancelled = true;
    const fetch = vi.fn(async () => {
      cancelled = true;
      return page(["one"]);
    });
    vi.stubGlobal("fetch", fetch);
    const ctx = { ...base, shouldCancel: () => cancelled };
    expect(await manifest.run(ctx)).toEqual({ success: true, jobs: [] });
    expect(fetch).not.toHaveBeenCalled();
    cancelled = false;
    expect(await manifest.run(ctx)).toEqual({ success: true, jobs: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    new Response("upstream body", { status: 503 }),
    new Response("private upstream body"),
    Response.json({ wrong: [] }),
  ])("reports failed search responses without returning their contents", async (response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    const result = await manifest.run(base);
    expect(result.success).toBe(false);
    expect(result.error).toContain("Cerulean");
    expect(result.error).not.toContain("upstream body");
  });
});
