import { describe, expect, it, vi } from "vitest";
import {
  buildFreeHireSearchUrl,
  fetchFreeHirePage,
  mapFreeHireJob,
  runFreeHire,
} from "../src/run";

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

describe("FreeHire extractor", () => {
  it("builds a filtered public agent search URL", () => {
    const url = buildFreeHireSearchUrl({
      searchTerm: "backend engineer",
      selectedCountry: "uk",
      locations: ["London"],
      workplaceTypes: ["remote", "hybrid"],
      limit: 250,
    });

    expect(url.pathname).toBe("/api/v1/agent/jobs/search");
    expect(url.searchParams.get("q")).toBe("backend engineer");
    expect(url.searchParams.get("countries")).toBe("GB");
    expect(url.searchParams.get("cities")).toBe("London");
    expect(url.searchParams.get("work_mode")).toBe("remote,hybrid");
    expect(url.searchParams.get("description_format")).toBe("markdown");
    expect(url.searchParams.get("limit")).toBe("100");
    // offset=0 is left out: freehire rate-limits requests carrying offset separately.
    expect(url.searchParams.has("offset")).toBe(false);
  });

  it("maps FreeHire fields into a normalized job", () => {
    expect(
      mapFreeHireJob({
        public_slug: "senior-go-engineer-acme-1a2b",
        external_id: "123",
        url: "https://boards.greenhouse.io/acme/jobs/123",
        title: "Senior Go Engineer",
        company: "Acme",
        location: "Remote — EU",
        description: "## About the role",
        posted_at: "2026-06-18T00:00:00Z",
        work_mode: "remote",
        skills: ["go", "postgresql"],
        enrichment: {
          seniority: "senior",
          category: "backend",
          employment_type: "full_time",
          experience_years_min: 5,
          domains: ["fintech"],
          company_size: "51-200",
          salary_min: 90000,
          salary_max: 130000,
          salary_currency: "EUR",
          salary_period: "year",
        },
      }),
    ).toEqual(
      expect.objectContaining({
        source: "freehire",
        sourceJobId: "senior-go-engineer-acme-1a2b",
        title: "Senior Go Engineer",
        employer: "Acme",
        jobUrl: "https://boards.greenhouse.io/acme/jobs/123",
        applicationLink: "https://boards.greenhouse.io/acme/jobs/123",
        jobDescription: "## About the role",
        datePosted: "2026-06-18T00:00:00Z",
        salary: "EUR 90,000–130,000/year",
        salaryMinAmount: 90000,
        salaryMaxAmount: 130000,
        salaryCurrency: "EUR",
        jobType: "full_time",
        isRemote: true,
        jobLevel: "senior",
        jobFunction: "backend",
        skills: "go, postgresql",
        companyIndustry: "fintech",
        companyNumEmployees: "51-200",
        experienceRange: "5+ years",
      }),
    );
  });

  it("links through apply_url when the public API leaves url empty", () => {
    const redirect =
      "https://freehire.me/api/v1/go/software-engineer-glory-zj5meifq?src=web";
    const job = mapFreeHireJob({
      public_slug: "software-engineer-glory-zj5meifq",
      url: "",
      apply_url: redirect,
      title: "Software Engineer",
      company: "GLORY",
    });
    expect(job).toMatchObject({ jobUrl: redirect, applicationLink: redirect });
    expect(job?.jobUrlDirect).toBeUndefined();
    expect(
      mapFreeHireJob({ url: "", apply_url: "", title: "X", company: "Y" }),
    ).toBeNull();
  });

  it("searches titles only for pipeline runs, full text for other callers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: [] }));
    await runFreeHire({
      searchTerms: ["backend engineer"],
      fetchImpl: fetchMock,
    });
    await fetchFreeHirePage({
      searchTerm: "backend engineer",
      limit: 10,
      fetchImpl: fetchMock,
    });
    const fields = fetchMock.mock.calls.map((call) =>
      (call[0] as URL).searchParams.get("q_fields"),
    );
    expect(fields).toEqual(["title", null]);
  });

  it("keeps only location evidence the display location supports", () => {
    const row = {
      url: "https://example.com/jobs/1",
      title: "Counter Representative",
      company: "Acme",
    };
    const evidence = (extra: Record<string, unknown>) =>
      mapFreeHireJob({ ...row, ...extra })?.locationEvidence;

    // A US state abbreviation tagged as a country is resolved by the location.
    expect(
      evidence({
        location: "CHESTERFIELD, MO, US",
        countries: ["mo", "us"],
        cities: ["Chesterfield"],
      }),
    ).toEqual({
      location: "CHESTERFIELD, MO, US",
      country: "United States",
      city: "Chesterfield",
      source: "freehire",
    });
    // Of several named cities, the one the location names first wins.
    expect(
      evidence({
        location: "London, Islington",
        countries: ["gb"],
        cities: ["Islington", "London"],
      }),
    ).toEqual(
      expect.objectContaining({ country: "United Kingdom", city: "London" }),
    );
    // A geocoded city the location never names is dropped.
    expect(
      evidence({ location: "Belen, NM", countries: ["us"], cities: ["Belém"] }),
    ).toEqual({
      location: "Belen, NM",
      country: "United States",
      source: "freehire",
    });
    // Several countries the location can't decide between stay unknown.
    expect(
      evidence({ location: "Remote — EU", countries: ["de", "fr"] }),
    ).toEqual({ location: "Remote — EU", source: "freehire" });
    expect(evidence({})).toBeUndefined();
  });

  it("fetches once per term and de-duplicates upstream URLs", async () => {
    const row = {
      public_slug: "job-1",
      url: "https://example.com/jobs/1",
      title: "Software Engineer",
      company: "Acme",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: [row] }))
      .mockResolvedValueOnce(jsonResponse({ data: [row] }));

    const result = await runFreeHire({
      searchTerms: ["software", "engineer"],
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({ success: true, jobs: [expect.any(Object)] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns upstream pagination for live consumers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [
          {
            public_slug: "job-1",
            url: "https://example.com/jobs/1",
            title: "Software Engineer",
            company: "Acme",
          },
        ],
        meta: { limit: 20, offset: 40, total: 1234 },
      }),
    );

    const result = await fetchFreeHirePage({
      searchTerm: "software engineer",
      limit: 20,
      offset: 40,
      timeoutMs: 5_000,
      fetchImpl: fetchMock,
    });

    expect(result).toMatchObject({ limit: 20, offset: 40, total: 1234 });
    expect(result.jobs).toHaveLength(1);
    const requestedUrl = fetchMock.mock.calls[0][0] as URL;
    expect(requestedUrl.searchParams.get("offset")).toBe("40");
  });

  it("retries a failed term once and keeps the other terms' jobs", async () => {
    const row = (n: number) => ({
      url: `https://example.com/jobs/${n}`,
      title: "Software Engineer",
      company: "Acme",
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 429))
      .mockResolvedValueOnce(jsonResponse({ data: [row(1)] }))
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse({ data: [row(3)] }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await runFreeHire({
      searchTerms: ["one", "two", "three"],
      fetchImpl: fetchMock,
      retryDelayMs: 0,
    });

    expect(result.success).toBe(true);
    expect(result.jobs.map((job) => job.jobUrl)).toEqual([
      "https://example.com/jobs/1",
      "https://example.com/jobs/3",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('term "two" failed'),
    );
    warn.mockRestore();
  });

  it("warns when a page has jobs but none can be mapped", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await fetchFreeHirePage({
      searchTerm: "x",
      limit: 10,
      fetchImpl: vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ data: [{ title: "X", company: "Y", url: "" }] }),
        ),
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("none could be mapped"),
    );
    warn.mockRestore();
  });

  it("returns a status-only error for failed upstream requests", async () => {
    const result = await runFreeHire({
      fetchImpl: vi.fn().mockResolvedValue(jsonResponse({}, 503)),
    });

    expect(result).toEqual({
      success: false,
      jobs: [],
      error: "FreeHire request failed with status 503",
    });
  });
});
