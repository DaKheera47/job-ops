import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/run", () => ({
  runGoogleJobs: vi.fn(),
}));

describe("googlejobs manifest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("is gated on APIFY_TOKEN", async () => {
    const { manifest } = await import("../manifest");

    expect(manifest.id).toBe("googlejobs");
    expect(manifest.providesSources).toEqual(["googlejobs"]);
    expect(manifest.requiredEnvVars).toEqual(["APIFY_TOKEN"]);
  });

  it("forwards shared run settings", async () => {
    const { manifest } = await import("../manifest");
    const { runGoogleJobs } = await import("../src/run");
    vi.mocked(runGoogleJobs).mockResolvedValue({ success: true, jobs: [] });

    await manifest.run({
      source: "googlejobs",
      selectedSources: ["googlejobs"],
      settings: {
        jobspyResultsWanted: "30",
        workplaceTypes: '["remote"]',
        searchCities: "Berlin",
      },
      searchTerms: ["backend engineer"],
      selectedCountry: "germany",
    });

    expect(runGoogleJobs).toHaveBeenCalledWith(
      expect.objectContaining({
        searchTerms: ["backend engineer"],
        maxJobsPerTerm: 30,
        workplaceTypes: ["remote"],
        locations: ["Berlin"],
        selectedCountry: "germany",
      }),
    );
  });

  it("returns the runner error", async () => {
    const { manifest } = await import("../manifest");
    const { runGoogleJobs } = await import("../src/run");
    vi.mocked(runGoogleJobs).mockResolvedValue({
      success: false,
      jobs: [],
      error: "Missing Apify credentials (APIFY_TOKEN)",
    });

    const result = await manifest.run({
      source: "googlejobs",
      selectedSources: ["googlejobs"],
      settings: {},
      searchTerms: ["backend engineer"],
    });

    expect(result).toEqual({
      success: false,
      jobs: [],
      error: "Missing Apify credentials (APIFY_TOKEN)",
    });
  });
});
