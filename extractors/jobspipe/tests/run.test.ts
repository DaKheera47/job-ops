import { describe, expect, it, vi } from "vitest";
import {
  buildJobsPipeSearchBody,
  mapJobsPipeJob,
  runJobsPipe,
} from "../src/run";

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as Response;
}

const posting = {
  id: 4567,
  job_title: "Senior Backend Engineer",
  url: "https://boards.greenhouse.io/acme/jobs/4567",
  final_url: "https://acme.com/careers/4567/apply",
  company: "Acme",
  company_domain: "acme.com",
  company_object: {
    url: "https://acme.com",
    logo: "https://logo.example/acme.png",
    employee_count: 240,
    description: "Acme makes rockets.",
  },
  date_posted: "2026-12-01T10:00:00Z",
  location: "Austin, TX, United States",
  country: "United States",
  cities: ["Austin"],
  remote: false,
  hybrid: true,
  work_arrangement: "hybrid",
  salary_string: "$150,000 - $180,000 a year",
  salary_currency: "USD",
  min_annual_salary: 150000,
  max_annual_salary: 180000,
  seniority: "senior",
  employment_statuses: ["full_time"],
  description: "Build the API.",
  job_function: "Engineering",
  experience_years_min: 5,
};

describe("JobsPipe extractor", () => {
  it("builds a search body from the run settings", () => {
    expect(
      buildJobsPipeSearchBody({
        searchTerm: "backend engineer",
        selectedCountry: "united states",
        locations: ["Austin"],
        workplaceTypes: ["remote", "hybrid"],
        limit: 250,
      }),
    ).toEqual({
      job_title_or: ["backend engineer"],
      posted_at_max_age_days: 30,
      limit: 100,
      max_per_company: 5,
      job_country_code_or: ["US"],
      city_or: ["Austin"],
      work_arrangement_or: ["remote", "hybrid"],
    });
  });

  it("leaves the workplace filter out when every type is selected", () => {
    const body = buildJobsPipeSearchBody({
      searchTerm: "designer",
      workplaceTypes: ["remote", "hybrid", "onsite"],
      limit: 10,
    });
    expect(body).not.toHaveProperty("work_arrangement_or");
    expect(body).not.toHaveProperty("job_country_code_or");
  });

  it("maps a JobsPipe posting into a normalized job", () => {
    expect(mapJobsPipeJob(posting)).toEqual(
      expect.objectContaining({
        source: "jobspipe",
        sourceJobId: "4567",
        title: "Senior Backend Engineer",
        employer: "Acme",
        employerUrl: "https://acme.com/",
        jobUrl: "https://boards.greenhouse.io/acme/jobs/4567",
        jobUrlDirect: "https://acme.com/careers/4567/apply",
        applicationLink: "https://acme.com/careers/4567/apply",
        location: "Austin, TX, United States",
        datePosted: "2026-12-01T10:00:00Z",
        salary: "$150,000 - $180,000 a year",
        salaryInterval: "yearly",
        salaryMinAmount: 150000,
        salaryMaxAmount: 180000,
        salaryCurrency: "USD",
        jobType: "full_time",
        isRemote: false,
        jobLevel: "senior",
        companyNumEmployees: "240",
        experienceRange: "5+ years",
        workFromHomeType: "hybrid",
      }),
    );
    expect(mapJobsPipeJob(posting)?.locationEvidence).toEqual(
      expect.objectContaining({
        country: "United States",
        city: "Austin",
        isHybrid: true,
        source: "jobspipe",
      }),
    );
  });

  it("maps the documented API example, falling back to USD pay", () => {
    // From the JobsPipe OpenAPI example for POST /v1/jobs/search.
    const example = {
      id: "jp_7f3a9c21",
      job_title: "Senior Python Engineer",
      company: "Acme Robotics",
      company_domain: "acme.com",
      location: "Remote (US)",
      country_code: "US",
      remote: true,
      date_posted: "2026-06-24",
      min_annual_salary_usd: 160000,
      max_annual_salary_usd: 210000,
      url: "https://acme.com/careers/senior-python-engineer",
      final_url: null,
      work_arrangement: "remote",
      job_function: "Engineering",
    };
    expect(mapJobsPipeJob(example)).toEqual(
      expect.objectContaining({
        sourceJobId: "jp_7f3a9c21",
        jobUrl: "https://acme.com/careers/senior-python-engineer",
        applicationLink: "https://acme.com/careers/senior-python-engineer",
        jobUrlDirect: undefined,
        employerUrl: "https://acme.com",
        salaryMinAmount: 160000,
        salaryMaxAmount: 210000,
        salaryCurrency: "USD",
        salaryInterval: "yearly",
        isRemote: true,
      }),
    );
  });

  it("skips postings without a title, company or link", () => {
    expect(mapJobsPipeJob({ ...posting, job_title: "" })).toBeNull();
    expect(mapJobsPipeJob({ ...posting, company: undefined })).toBeNull();
    expect(
      mapJobsPipeJob({ ...posting, url: "", final_url: "nope" }),
    ).toBeNull();
  });

  it("fails without an API key and never calls the API", async () => {
    const fetchImpl = vi.fn();
    const result = await runJobsPipe({
      apiKey: " ",
      searchTerms: ["engineer"],
      fetchImpl,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("JOBSPIPE_API_KEY");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends the key, dedupes across terms and reports progress", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(jsonResponse({ data: [posting], metadata: {} }));
    const onProgress = vi.fn();

    const result = await runJobsPipe({
      apiKey: "jp_live_test",
      searchTerms: ["backend engineer", "api engineer"],
      maxJobsPerTerm: 20,
      fetchImpl,
      onProgress,
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.jobspipe.dev/v1/jobs/search");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer jp_live_test");
    expect(JSON.parse(init.body).limit).toBe(20);
    expect(onProgress).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "term_complete", jobsFoundTerm: 0 }),
    );
  });

  it("retries a failed term once and keeps other terms' jobs", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 502))
      .mockResolvedValueOnce(jsonResponse({}, 502))
      .mockResolvedValueOnce(jsonResponse({ data: [posting] }));

    const result = await runJobsPipe({
      apiKey: "jp_live_test",
      searchTerms: ["broken", "works"],
      fetchImpl,
      retryDelayMs: 0,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(result).toEqual(
      expect.objectContaining({ success: true, jobs: [expect.anything()] }),
    );
  });

  it("stops at a rejected key without retrying or trying more terms", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResponse({}, 401));

    const result = await runJobsPipe({
      apiKey: "jp_live_bad",
      searchTerms: ["one", "two"],
      fetchImpl,
      retryDelayMs: 0,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.error).toContain("API key");
  });

  it("keeps the jobs already found when credits run out", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: [posting] }))
      .mockResolvedValueOnce(jsonResponse({}, 402));

    const result = await runJobsPipe({
      apiKey: "jp_live_test",
      searchTerms: ["one", "two", "three"],
      fetchImpl,
      retryDelayMs: 0,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
  });
});
