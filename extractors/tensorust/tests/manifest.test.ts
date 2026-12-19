import { afterEach, describe, expect, it, vi } from "vitest";
import { manifest } from "../src/manifest";

const context = {
  source: "tensorust",
  selectedSources: ["tensorust"],
  settings: { searchCities: "London|Oxford", token: "never-send" },
  selectedCountry: "united kingdom",
  searchTerms: ["developer"],
};

const card = {
  title: "Engineer",
  companyName: "Example",
  jobId: "1234567",
  url: "https://example.org/ignored",
  salary: "£40,000 per year",
  postedDate: "2026-11-01",
};

function sample() {
  return Response.json({
    paid: false,
    jobs: [card, { ...card, jobId: "../invalid" }],
    warnings: [],
  });
}

describe("Tensorust discovery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends only free search fields and deduplicates by canonical posting URL", async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => sample());
    vi.stubGlobal("fetch", fetcher);
    const result = await manifest.run(context);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe(
      "https://tools.tensorust.com/api/linkedin-jobs?channel=jobops",
    );
    expect(request.redirect).toBe("error");
    expect(request.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(request.body))).toEqual({
      paid: false,
      source: "public",
      queries: [{ keywords: "developer", location: "London" }],
    });
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0]).toMatchObject({
      source: "tensorust",
      employer: "Example",
      title: card.title,
      salary: card.salary,
      jobUrl: "https://www.linkedin.com/jobs/view/1234567/",
      datePosted: card.postedDate,
    });
  });

  it("keeps completed rows and stops after a throttle without retries or raw errors", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(sample())
      .mockResolvedValueOnce(new Response("private", { status: 429 }));
    vi.stubGlobal("fetch", fetcher);
    const result = await manifest.run({
      ...context,
      searchTerms: ["one", "two"],
    });
    expect(result.success).toBe(true);
    expect(result.jobs).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.sourceErrors).toEqual([
      "Tensorust search stopped (HTTP 429).",
    ]);
  });

  it("distinguishes restricted listings from an empty public sample", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(
      Response.json({
        paid: false,
        jobs: [],
        warnings: ["private upstream message"],
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await manifest.run(context);
    expect(result.success).toBe(false);
    expect(result.error).toContain("unavailable");
    expect(result.error).not.toContain("private");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("bounds fanout and honors cancellation", async () => {
    const fetcher = vi.fn(async () => sample());
    vi.stubGlobal("fetch", fetcher);
    await manifest.run({ ...context, shouldCancel: () => true });
    expect(fetcher).not.toHaveBeenCalled();
    const result = await manifest.run({
      ...context,
      searchTerms: ["one", "two", "three", "four"],
    });
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(result.sourceErrors?.[0]).toContain("six searches");
  });
});
