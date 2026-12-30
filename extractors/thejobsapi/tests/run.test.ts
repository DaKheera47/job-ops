import { describe, expect, it, vi } from "vitest";
import {
  buildTheJobsApiSearchUrl,
  getTheJobsApiCountryCode,
  mapTheJobsApiJob,
  type RunTheJobsApiOptions,
  runTheJobsApi,
} from "../src/run";

const TEST_KEY = "test-key";

function jsonResponse(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => data,
  } as Response;
}

function row(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: "Software Engineer",
    organization: "Acme",
    url: `https://careers.acme.example/jobs/${id}`,
    apply_url: null,
    status: "active",
    posted_at: "2026-12-01T09:00:00.000Z",
    locations: [
      { label: "Toronto, ON", city: "Toronto", province: "ON", country: "CA" },
    ],
    remote: false,
    work_arrangement: null,
    employment_types: ["FULL_TIME"],
    salary: null,
    description_text: "Build things.",
    ...extra,
  };
}

function page(rows: unknown[], nextCursor: string | null = null): Response {
  return jsonResponse({ jobs: rows, next_cursor: nextCursor });
}

function params(call: unknown[]): URLSearchParams {
  return new URL(String(call[0])).searchParams;
}

function run(
  fetchMock: (...args: unknown[]) => Promise<Response>,
  options: RunTheJobsApiOptions = {},
) {
  return runTheJobsApi({
    apiKey: TEST_KEY,
    searchTerms: ["engineer"],
    selectedCountry: "canada",
    sleep: async () => {},
    fetchImpl: fetchMock as unknown as typeof fetch,
    ...options,
  });
}

describe("The Jobs API extractor", () => {
  it("builds a title search for one country", () => {
    const url = buildTheJobsApiSearchUrl({
      searchTerm: '"data engineer" OR analyst',
      countryCode: "GB",
      location: "Glasgow, Scotland",
      workplaceTypes: ["remote"],
      limit: 250,
      cursor: "1834",
    });

    expect(url.origin).toBe("https://api.thejobsapi.com");
    expect(url.pathname).toBe("/v1/jobs");
    expect(url.searchParams.get("title")).toBe('"data engineer" OR analyst');
    expect(url.searchParams.get("country")).toBe("GB");
    expect(url.searchParams.get("city")).toBe("Glasgow, Scotland");
    expect(url.searchParams.get("remote")).toBe("true");
    expect(url.searchParams.get("description")).toBe("text");
    expect(url.searchParams.get("limit")).toBe("100");
    expect(url.searchParams.get("cursor")).toBe("1834");
  });

  it("only sends the remote filter when the selection is unambiguous", () => {
    const remote = (workplaceTypes?: Array<"remote" | "hybrid" | "onsite">) =>
      buildTheJobsApiSearchUrl({
        searchTerm: "nurse",
        countryCode: "US",
        workplaceTypes,
        limit: 10,
      }).searchParams.get("remote");

    expect(remote(["remote"])).toBe("true");
    expect(remote(["hybrid", "onsite"])).toBe("false");
    expect(remote(["remote", "hybrid"])).toBeNull();
    expect(remote(undefined)).toBeNull();
  });

  it("maps only the five covered countries", () => {
    expect(getTheJobsApiCountryCode("united states")).toBe("US");
    expect(getTheJobsApiCountryCode("UK")).toBe("GB");
    expect(getTheJobsApiCountryCode("france")).toBeNull();
    expect(getTheJobsApiCountryCode("worldwide")).toBeNull();
  });

  it("maps The Jobs API fields into a normalized job", () => {
    expect(
      mapTheJobsApiJob({
        id: 40528552,
        title: "Enterprise Account Executive, West",
        organization: "Acme Health",
        url: "https://careers.acme.example/jobs/40528552",
        apply_url: "https://careers.acme.example/jobs/40528552/apply",
        status: "active",
        posted_at: "2026-09-28T17:18:27.000Z",
        first_seen_at: "2026-10-09T04:34:47.000Z",
        locations: [
          {
            label: "Vancouver, BC",
            city: "Vancouver",
            province: "BC",
            country: "CA",
          },
        ],
        remote: true,
        work_arrangement: "remote",
        employment_types: ["FULL_TIME", "CONTRACTOR"],
        salary: {
          min: 102960,
          max: 120120,
          currency: "CAD",
          period: "YEAR",
          source: "employer",
        },
        description_text: "Sell to hospitals in western Canada.",
      }),
    ).toEqual({
      source: "thejobsapi",
      sourceJobId: "40528552",
      title: "Enterprise Account Executive, West",
      employer: "Acme Health",
      jobUrl: "https://careers.acme.example/jobs/40528552",
      jobUrlDirect: "https://careers.acme.example/jobs/40528552",
      applicationLink: "https://careers.acme.example/jobs/40528552/apply",
      location: "Vancouver, BC",
      locationEvidence: {
        location: "Vancouver, BC",
        city: "Vancouver",
        country: "Canada",
        regionHints: ["BC"],
        workplaceType: "remote",
        isRemote: true,
        isHybrid: false,
        source: "thejobsapi",
      },
      jobDescription: "Sell to hospitals in western Canada.",
      datePosted: "2026-09-28T17:18:27.000Z",
      salary: "CAD 102,960–120,120/year",
      salarySource: "employer",
      salaryInterval: "yearly",
      salaryMinAmount: 102960,
      salaryMaxAmount: 120120,
      salaryCurrency: "CAD",
      jobType: "Full-time, Contract",
      isRemote: true,
      workFromHomeType: "remote",
    });
  });

  it("keeps a weekly ceiling without inventing a zero floor", () => {
    const job = mapTheJobsApiJob(
      row(1, {
        salary: { min: 0, max: 1200, currency: "USD", period: "WEEK" },
      }),
    );
    expect(job?.salary).toBe("USD up to 1,200/week");
    expect(job?.salaryInterval).toBe("weekly");
    expect(job?.salaryMinAmount).toBeUndefined();
    expect(job?.salaryMaxAmount).toBe(1200);
  });

  it("keeps hourly pay hourly and leaves a missing salary empty", () => {
    const hourly = mapTheJobsApiJob(
      row(1, { salary: { min: 28, max: 28, currency: "USD", period: "HOUR" } }),
    );
    expect(hourly?.salary).toBe("USD 28/hour");
    expect(hourly?.salaryInterval).toBe("hourly");

    const none = mapTheJobsApiJob(row(2));
    expect(none?.salary).toBeUndefined();
    expect(none?.salaryMinAmount).toBeUndefined();
  });

  it("prefers the location in the searched city", () => {
    const job = mapTheJobsApiJob(
      row(1, {
        apply_url: "javascript:alert(1)",
        work_arrangement: "on_site",
        locations: [
          { label: "Austin, TX", city: "Austin", state: "TX", country: "US" },
          {
            label: "München, BY",
            city: "München",
            region: "BY",
            country: "DE",
          },
        ],
      }),
      "Munchen, Bayern",
    );

    expect(job?.location).toBe("München, BY");
    expect(job?.locationEvidence?.country).toBe("Germany");
    expect(job?.workFromHomeType).toBe("onsite");
    expect(job?.applicationLink).toBe("https://careers.acme.example/jobs/1");
  });

  it("rejects rows without a title, company, or posting URL", () => {
    expect(mapTheJobsApiJob(row(1, { title: "" }))).toBeNull();
    expect(mapTheJobsApiJob(row(1, { organization: undefined }))).toBeNull();
    expect(mapTheJobsApiJob(row(1, { url: "javascript:alert(1)" }))).toBeNull();
    expect(mapTheJobsApiJob(row(1, { status: "expired" }))).toBeNull();
    expect(mapTheJobsApiJob(null)).toBeNull();
  });

  it("sends the key only in the Authorization header", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) => page([row(1)]));

    const result = await run(fetchMock);

    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(String(url)).not.toContain(TEST_KEY);
    expect(init.headers).toEqual({
      Accept: "application/json",
      Authorization: `Bearer ${TEST_KEY}`,
    });
    expect(result.jobs).toHaveLength(1);
  });

  it("does not call the API without a usable key or a covered country", async () => {
    const fetchMock = vi.fn();

    const missing = await run(fetchMock, { apiKey: " " });
    expect(missing.error).toContain("https://thejobsapi.com/sign-up");

    // fetch would reject this key with an error that quotes it.
    const invalid = await run(fetchMock, { apiKey: "secret-part\r\nX: y" });
    expect(invalid.success).toBe(false);
    expect(invalid.error).not.toContain("secret-part");

    const country = await run(fetchMock, { selectedCountry: "france" });
    expect(country.error).toContain("does not cover france");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks only for the jobs still needed and follows the cursor", async () => {
    const pages = [
      page([], "c1"),
      page([row(1), row(2)], "c2"),
      page([], "c3"),
      page([row(3)], null),
    ];
    const fetchMock = vi.fn(
      async (..._args: unknown[]) => pages.shift() as Response,
    );

    const result = await run(fetchMock, { maxJobsPerTerm: 10 });

    expect(result).toEqual({ success: true, jobs: expect.any(Array) });
    expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["1", "2", "3"]);
    expect(
      fetchMock.mock.calls.map((call) => params(call).get("cursor")),
    ).toEqual([null, "c1", "c2", "c3"]);
    expect(
      fetchMock.mock.calls.map((call) => params(call).get("limit")),
    ).toEqual(["10", "10", "8", "8"]);
  });

  it("bounds the requests of a search whose cursor never ends", async () => {
    let cursor = 0;
    const fetchMock = vi.fn(async (..._args: unknown[]) => {
      cursor += 1;
      return page([], `c${cursor}`);
    });

    const result = await run(fetchMock, {
      searchTerms: ["engineer", "designer"],
    });

    expect(result).toEqual({ success: true, jobs: [] });
    expect(fetchMock).toHaveBeenCalledTimes(10);
  });

  it("stops paging when no job on a page can be mapped", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (..._args: unknown[]) =>
      page([{ id: 1 }, { id: 2 }], "more"),
    );

    const result = await run(fetchMock);

    expect(result).toEqual({ success: true, jobs: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("splits the result limit across cities and skips country names", async () => {
    const fetchMock = vi.fn(async (...args: unknown[]) => {
      const offset = params(args).get("city") === "Toronto, ON" ? 0 : 1000;
      return page(
        Array.from({ length: 25 }, (_, index) => row(index + offset)),
        "more",
      );
    });

    const result = await run(fetchMock, {
      locations: ["Toronto, ON", "Canada", "Vancouver, BC"],
      maxJobsPerTerm: 50,
    });

    expect(result.jobs).toHaveLength(50);
    expect(
      fetchMock.mock.calls.map((call) => params(call).get("city")),
    ).toEqual(["Toronto, ON", "Vancouver, BC"]);
    expect(params(fetchMock.mock.calls[0]).get("limit")).toBe("25");
  });

  it("counts every billed row and shares an odd limit across cities", async () => {
    const replies = [page([row(1), row(1)], "next"), page([row(2)])];
    const fetchMock = vi.fn(
      async (..._args: unknown[]) => replies.shift() ?? page([]),
    );
    const result = await run(fetchMock, {
      maxJobsPerTerm: 3,
      locations: ["Toronto", "Vancouver"],
    });
    expect(
      fetchMock.mock.calls.map((call) => [
        params(call).get("city"),
        params(call).get("limit"),
      ]),
    ).toEqual([
      ["Toronto", "2"],
      ["Vancouver", "1"],
    ]);
    expect(result.jobs).toHaveLength(2);
  });

  it("counts retries toward the request limit", async () => {
    const replies = [
      jsonResponse({}, 503),
      page([], "1"),
      page([], "2"),
      page([], "3"),
      page([row(1)], "4"),
    ];
    const fetchMock = vi.fn(async () => replies.shift() ?? page([]));
    expect((await run(fetchMock)).jobs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("does not print arbitrary quota details from a failed request", async () => {
    const result = await run(async () =>
      jsonResponse({ quota_exceeded: TEST_KEY }, 429),
    );
    expect(result.error).toContain("allowance");
    expect(result.error).not.toContain(TEST_KEY);
  });

  it("de-duplicates across terms and skips malformed rows", async () => {
    const fetchMock = vi.fn(async (...args: unknown[]) =>
      params(args).get("title") === "engineer"
        ? page([row(1), { id: 9 }, null, row(2)])
        : page([
            row(2),
            row(3, { url: "https://careers.acme.example/jobs/1" }),
            row(4),
          ]),
    );

    const result = await run(fetchMock, {
      searchTerms: ["engineer", "developer"],
    });

    expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["1", "2", "4"]);
  });

  it("filters hybrid and onsite locally", async () => {
    const fetchMock = vi.fn(async (..._args: unknown[]) =>
      page([
        row(1, { work_arrangement: "hybrid" }),
        row(2, { work_arrangement: "onsite" }),
        row(3),
      ]),
    );

    const result = await run(fetchMock, { workplaceTypes: ["hybrid"] });

    expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["1", "3"]);
    expect(params(fetchMock.mock.calls[0]).get("remote")).toBe("false");
  });

  it.each([
    [401, {}, "rejected the API key"],
    [402, {}, "free trial has ended"],
    [403, {}, "does not include Canada"],
    [
      429,
      { quota_exceeded: "job" },
      "job allowance for this period is used up",
    ],
  ])("stops the run on %s and keeps the jobs already found", async (status, body, text) => {
    const fetchMock = vi.fn(async (...args: unknown[]) =>
      params(args).get("title") === "engineer"
        ? page([row(1)])
        : jsonResponse({ detail: "Upstream detail", ...body }, status),
    );

    const failed = await run(fetchMock, { searchTerms: ["designer", "nurse"] });
    expect(failed.success).toBe(false);
    expect(failed.error).toContain(text);
    expect(failed.error).toContain("https://thejobsapi.com/");
    expect(failed.error).not.toContain("Upstream detail");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const partial = await run(fetchMock, {
      searchTerms: ["engineer", "designer", "nurse"],
    });
    expect(partial.success).toBe(true);
    expect(partial.jobs).toHaveLength(1);
    expect(partial.sourceErrors).toEqual([expect.stringContaining(text)]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries a rate limit once after Retry-After", async () => {
    const sleep = vi.fn(async () => {});
    const responses = [
      jsonResponse({}, 429, { "retry-after": "7" }),
      page([row(1)]),
    ];
    const fetchMock = vi.fn(
      async (..._args: unknown[]) => responses.shift() as Response,
    );

    const result = await run(fetchMock, { sleep });

    expect(result.jobs).toHaveLength(1);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(7_000);

    const slow = vi.fn(async (..._args: unknown[]) =>
      jsonResponse({}, 429, { "retry-after": "3600" }),
    );
    const capped = await run(slow, { sleep });
    expect(capped.error).toContain("rate limit was reached");
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it("retries a server error or timeout once without exposing the cause", async () => {
    const responses = [jsonResponse({}, 503), page([row(1)])];
    const flaky = vi.fn(
      async (..._args: unknown[]) => responses.shift() as Response,
    );
    expect((await run(flaky)).jobs).toHaveLength(1);

    const timeout = vi.fn(async (..._args: unknown[]) => {
      throw new DOMException(`aborted Bearer ${TEST_KEY}`, "TimeoutError");
    });
    expect(await run(timeout)).toEqual({
      success: false,
      jobs: [],
      error: 'The Jobs API request timed out ("engineer")',
    });
    expect(timeout).toHaveBeenCalledTimes(2);
  });

  it("skips a rejected search and keeps the others", async () => {
    const fetchMock = vi.fn(async (...args: unknown[]) =>
      params(args).get("city") === "Springfield"
        ? jsonResponse({ detail: "Ambiguous city" }, 400)
        : page([row(1)]),
    );

    const result = await run(fetchMock, {
      selectedCountry: "united states",
      locations: ["Springfield", "Austin, TX"],
    });

    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(result.sourceErrors).toEqual([
      expect.stringContaining('("engineer" in Springfield)'),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails when every search fails or the response is not a jobs list", async () => {
    const down = vi.fn(async (..._args: unknown[]) => jsonResponse({}, 500));
    expect(await run(down, { searchTerms: ["engineer", "designer"] })).toEqual({
      success: false,
      jobs: [],
      error: 'The Jobs API request failed with status 500 ("designer")',
    });
    expect(down).toHaveBeenCalledTimes(4);

    const invalid = vi.fn(async (..._args: unknown[]) =>
      jsonResponse({ data: [] }),
    );
    expect((await run(invalid)).error).toContain("invalid jobs response");
  });

  it("stops between requests when the run is cancelled", async () => {
    let cancelled = false;
    const fetchMock = vi.fn(async (..._args: unknown[]) => {
      cancelled = true;
      return page([row(1)], "more");
    });

    const result = await run(fetchMock, { shouldCancel: () => cancelled });

    expect(result.jobs).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("free sample", () => {
  it("uses only the US demo endpoint even with a saved key", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ jobs: [], sample: { size: 431 }, next_cursor: "day.1" }),
      )
      .mockResolvedValueOnce(page([row(1)]));
    const progress = vi.fn();
    const result = await run(fetchMock, {
      sample: true,
      selectedCountry: "united states",
      workplaceTypes: ["remote"],
      onProgress: progress,
    });
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url.origin + url.pathname).toBe(
        "https://api.thejobsapi.com/v1/demo/jobs",
      );
      expect(new Headers(init.headers).has("authorization")).toBe(false);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        title: "engineer",
        remote: "true",
        limit: "50",
        ...(url.searchParams.has("cursor") ? { cursor: "day.1" } : {}),
      });
    }
    expect(params(fetchMock.mock.calls[1]).get("cursor")).toBe("day.1");
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ sampleSize: 431 }),
    );
  });
  it("filters namesake cities locally and follows a cursor after a filtered page", async () => {
    const place = (id: number, state: string) =>
      row(id, { locations: [{ city: "Portland", state, country: "US" }] });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(page([place(1, "ME")], "d.1"))
      .mockResolvedValueOnce(page([place(2, "OR")]));
    const result = await run(fetchMock, {
      sample: true,
      selectedCountry: "united states",
      locations: ["Portland, OR"],
    });
    expect(result.jobs.map((job) => job.jobUrl)).toEqual([
      "https://careers.acme.example/jobs/2",
    ]);
    expect(params(fetchMock.mock.calls[0]).has("city")).toBe(false);
  });
  it("never widens unsupported sample searches or falls back to a key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 403));
    expect((await run(fetchMock, { sample: true })).success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    const failed = await run(fetchMock, {
      sample: true,
      apiKey: undefined,
      selectedCountry: "united states",
    });
    expect(failed.error).toContain("403");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
