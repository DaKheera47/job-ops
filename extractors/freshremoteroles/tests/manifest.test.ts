import { afterEach, describe, expect, it, vi } from "vitest";
import { manifest } from "../src/manifest";

vi.mock("node:timers/promises", () => ({
  default: { setTimeout: vi.fn() },
  setTimeout: vi.fn(),
}));

const ctx = {
  source: manifest.id,
  selectedSources: [manifest.id],
  settings: {},
  searchTerms: ["engineer"],
  selectedCountry: "united kingdom",
};
const api = "https://freshremoteroles.com/api/v1/jobs";
const next = "/api/v1/jobs?country=GB&page=2&snapshot=s1";
const card = (id: string) => ({
  id,
  title: "Software Engineer",
  company: "Acme",
  url: `https://freshremoteroles.com/jobs/${id}`,
  location: "London",
  countries: ["GB"],
  technologies: [{ label: "Ruby" }],
});
const page = (jobs: unknown[], extra = {}) =>
  Response.json({ jobs, page: 1, snapshot: "s1", next: null, ...extra });
afterEach(() => vi.unstubAllGlobals());

describe("FreshRemoteRoles", () => {
  it("follows a filtered snapshot once for all terms and skips existing URLs and duplicate IDs", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page([card("1"), card("seen")], { next }))
      .mockResolvedValueOnce(
        page(
          [
            { ...card("1"), url: card("other").url },
            { ...card("2"), title: "Developer" },
          ],
          { page: 2 },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const result = await manifest.run({
      ...ctx,
      searchTerms: ["Engineer", "ruby"],
      getExistingJobUrls: async () => [card("seen").url],
    });
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      `${api}?country=GB`,
      `https://freshremoteroles.com${next}`,
    ]);
    expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["1", "2"]);
    expect(result.jobs[0]).toMatchObject({
      employer: "Acme",
      isRemote: true,
      location: "London",
      skills: "Ruby",
      applicationLink: card("1").url,
      locationEvidence: { country: "United Kingdom" },
    });
  });
  it("honors limits, filters titles and ignores malformed cards", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        page(
          [
            null,
            {},
            { ...card("1"), url: "https://example.org/jobs/1" },
            { ...card("2"), title: "Designer" },
            card("3"),
            card("4"),
          ],
          { next },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const result = await manifest.run({
      ...ctx,
      settings: { jobspyResultsWanted: "1" },
    });
    expect(result.jobs.map((job) => job.sourceJobId)).toEqual(["3"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("does not request on cancellation or onsite-only searches", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await manifest.run({ ...ctx, shouldCancel: () => true });
    await manifest.run({ ...ctx, settings: { workplaceTypes: '["onsite"]' } });
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    "https://example.org/api/v1/jobs",
    next.replace("GB", "FR"),
    next.replace("s1", "s2"),
  ])("rejects unexpected pagination: %s", async (link) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(page([card("1")], { next: link }));
    vi.stubGlobal("fetch", fetch);
    expect(await manifest.run(ctx)).toMatchObject({ success: false, jobs: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("drops incomplete results on a snapshot change", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(page([card("1")], { next }))
        .mockResolvedValueOnce(page([card("2")], { page: 2, snapshot: "s2" })),
    );
    expect(await manifest.run(ctx)).toMatchObject({ success: false, jobs: [] });
  });
});
