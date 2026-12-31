import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildGoogleJobsInput,
  buildGoogleJobsRunUrl,
  mapGoogleJobsItem,
  runGoogleJobs,
} from "../src/run";

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

function row(id: number, extra: Record<string, unknown> = {}) {
  return {
    job_title: "Software Engineer",
    company_name: "Acme",
    location: "Berlin, Germany",
    is_remote: false,
    source_url:
      "https://www.google.com/search?q=software+engineer&ibp=htl%3Bjobs#job-" +
      id,
    apply_link: "https://careers.example.com/jobs/" + id,
    job_id: "job-" + id,
    ...extra,
  };
}

describe("Google Jobs extractor", () => {
  const originalToken = process.env.APIFY_TOKEN;
  const originalActor = process.env.GOOGLE_JOBS_APIFY_ACTOR_ID;
  const originalLimit = process.env.GOOGLE_JOBS_MAX_JOBS_PER_TERM;

  beforeEach(() => {
    process.env.APIFY_TOKEN = "test-token";
    delete process.env.GOOGLE_JOBS_APIFY_ACTOR_ID;
    delete process.env.GOOGLE_JOBS_MAX_JOBS_PER_TERM;
  });

  afterEach(() => {
    if (originalToken === undefined) delete process.env.APIFY_TOKEN;
    else process.env.APIFY_TOKEN = originalToken;
    if (originalActor === undefined)
      delete process.env.GOOGLE_JOBS_APIFY_ACTOR_ID;
    else process.env.GOOGLE_JOBS_APIFY_ACTOR_ID = originalActor;
    if (originalLimit === undefined)
      delete process.env.GOOGLE_JOBS_MAX_JOBS_PER_TERM;
    else process.env.GOOGLE_JOBS_MAX_JOBS_PER_TERM = originalLimit;
  });

  it("builds the synchronous dataset URL for the default Actor", () => {
    expect(buildGoogleJobsRunUrl("khadinakbar/google-jobs-scraper")).toBe(
      "https://api.apify.com/v2/acts/khadinakbar~google-jobs-scraper/run-sync-get-dataset-items?timeout=120",
    );
  });

  it("builds Actor input from the term, country, city and remote filter", () => {
    expect(
      buildGoogleJobsInput({
        searchTerm: "backend engineer",
        selectedCountry: "germany",
        location: "Berlin",
        workplaceTypes: ["remote"],
        maxResults: 250,
      }),
    ).toEqual({
      searchQueries: ["backend engineer"],
      maxResults: 100,
      country: "DE",
      location: "Berlin",
      remoteOnly: true,
    });
  });

  it("does not send the remote filter for mixed workplace types", () => {
    const input = buildGoogleJobsInput({
      searchTerm: "data engineer",
      selectedCountry: "worldwide",
      workplaceTypes: ["remote", "hybrid"],
      maxResults: 20,
    });

    expect(input).toEqual({
      searchQueries: ["data engineer"],
      maxResults: 20,
    });
  });

  it("maps Google Jobs fields into a normalized job", () => {
    expect(
      mapGoogleJobsItem({
        job_title: "Backend Engineer",
        company_name: "Clera",
        location: "Berlin, Germany",
        is_remote: true,
        employment_type: "Full-time",
        salary_range: "EUR 80,000 to EUR 100,000 a year",
        salary_min: 80000,
        salary_max: 100000,
        salary_period: "YEAR",
        salary_currency: "EUR",
        posted_at: "2026-12-20T00:00:00.000Z",
        date_posted: "10 days ago",
        job_description: "Build APIs.",
        apply_link: "https://careers.example.com/backend",
        source_url: "https://www.google.com/search?ibp=htl%3Bjobs#backend",
        job_id: "abc123",
        geo: { country_code: "DE" },
        company_info: { industry: "Software", size: "51 to 200" },
      }),
    ).toEqual({
      source: "googlejobs",
      sourceJobId: "abc123",
      title: "Backend Engineer",
      employer: "Clera",
      jobUrl: "https://www.google.com/search?ibp=htl%3Bjobs#backend",
      applicationLink: "https://careers.example.com/backend",
      location: "Berlin, Germany",
      locationEvidence: {
        location: "Berlin, Germany",
        country: "Germany",
        isRemote: true,
        source: "googlejobs",
      },
      jobDescription: "Build APIs.",
      datePosted: "2026-12-20T00:00:00.000Z",
      salary: "EUR 80,000 to EUR 100,000 a year",
      salaryInterval: "year",
      salaryMinAmount: 80000,
      salaryMaxAmount: 100000,
      salaryCurrency: "EUR",
      jobType: "Full-time",
      isRemote: true,
      companyIndustry: "Software",
      companyNumEmployees: "51 to 200",
    });
  });

  it("falls back to highlights and apply options when description and links are missing", () => {
    const mapped = mapGoogleJobsItem({
      job_title: "Nurse",
      apply_options: [{ title: "Indeed", link: "https://indeed.example/1" }],
      highlights: {
        qualifications: ["Registered nurse"],
        benefits: ["Health insurance"],
      },
    });

    expect(mapped?.jobUrl).toBe("https://indeed.example/1");
    expect(mapped?.applicationLink).toBe("https://indeed.example/1");
    expect(mapped?.employer).toBe("Unknown Employer");
    expect(mapped?.jobDescription).toBe(
      "Qualifications:\n- Registered nurse\n\nBenefits:\n- Health insurance",
    );
  });

  it("skips rows without a title or a usable link", () => {
    expect(mapGoogleJobsItem({ company_name: "Acme" })).toBeNull();
    expect(
      mapGoogleJobsItem({ job_title: "Engineer", apply_link: "javascript:x" }),
    ).toBeNull();
  });

  it("does not call Apify when APIFY_TOKEN is missing", async () => {
    delete process.env.APIFY_TOKEN;
    const fetchImpl = vi.fn();

    const result = await runGoogleJobs({
      searchTerms: ["engineer"],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({
      success: false,
      jobs: [],
      error: "Missing Apify credentials (APIFY_TOKEN)",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends the token only in the Authorization header and maps results", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse([row(1), row(2)]));

    const result = await runGoogleJobs({
      searchTerms: ["software engineer"],
      selectedCountry: "germany",
      maxJobsPerTerm: 10,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(2);
    expect(result.jobs[0]?.source).toBe("googlejobs");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).not.toContain("test-token");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-token",
    );
    expect(JSON.parse(String(init.body))).toEqual({
      searchQueries: ["software engineer"],
      maxResults: 10,
      country: "DE",
    });
  });

  it("runs once per term and city, splits the limit, and removes duplicates", async () => {
    // Each run answers with at most the requested maxResults rows.
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const { maxResults } = JSON.parse(String(init?.body)) as {
        maxResults: number;
      };
      return jsonResponse([row(1), row(2), row(3)].slice(0, maxResults));
    });

    const result = await runGoogleJobs({
      searchTerms: ["engineer", "developer"],
      locations: ["Berlin", "Germany", "Hamburg"],
      maxJobsPerTerm: 4,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const bodies = fetchImpl.mock.calls.map((call) =>
      JSON.parse(String((call as unknown as [string, RequestInit])[1].body)),
    );
    expect(bodies.map((body) => body.location)).toEqual([
      "Berlin",
      "Hamburg",
      "Berlin",
      "Hamburg",
    ]);
    expect(bodies.every((body) => body.maxResults === 2)).toBe(true);
    expect(result.jobs.map((job) => job.sourceJobId)).toEqual([
      "job-1",
      "job-2",
    ]);
  });

  it("keeps jobs from earlier runs when a later run fails", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([row(1)]))
      .mockResolvedValueOnce(jsonResponse({ error: "failed" }, 500));

    const result = await runGoogleJobs({
      searchTerms: ["engineer", "developer"],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
  });

  it("fails with the last error when every run fails", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 402));

    const result = await runGoogleJobs({
      searchTerms: ["engineer"],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result).toEqual({
      success: false,
      jobs: [],
      error: "Google Jobs Actor request failed with status 402",
    });
  });

  it("stops before the next run when cancelled", async () => {
    let cancelled = false;
    const fetchImpl = vi.fn(async () => {
      cancelled = true;
      return jsonResponse([row(1)]);
    });

    const result = await runGoogleJobs({
      searchTerms: ["engineer", "developer"],
      shouldCancel: () => cancelled,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.jobs).toHaveLength(1);
  });

  it("uses GOOGLE_JOBS_MAX_JOBS_PER_TERM when no run limit is given", async () => {
    process.env.GOOGLE_JOBS_MAX_JOBS_PER_TERM = "7";
    const fetchImpl = vi.fn(async () => jsonResponse([]));

    await runGoogleJobs({
      searchTerms: ["engineer"],
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const init = (
      fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    )[1];
    expect(JSON.parse(String(init.body)).maxResults).toBe(7);
  });
});
