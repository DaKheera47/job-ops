import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/run", () => ({
  runJobsPipe: vi.fn(),
}));

describe("jobspipe manifest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards shared automatic-run settings", async () => {
    const { manifest } = await import("../src/manifest");
    const { runJobsPipe } = await import("../src/run");
    vi.mocked(runJobsPipe).mockResolvedValue({ success: true, jobs: [] });

    await manifest.run({
      source: "jobspipe",
      selectedSources: ["jobspipe"],
      settings: {
        jobspyResultsWanted: "70",
        workplaceTypes: '["remote","hybrid"]',
        searchCities: "Austin",
      },
      searchTerms: ["backend engineer"],
      selectedCountry: "united states",
    });

    expect(runJobsPipe).toHaveBeenCalledWith(
      expect.objectContaining({
        maxJobsPerTerm: 70,
        workplaceTypes: ["remote", "hybrid"],
        locations: ["Austin"],
        selectedCountry: "united states",
      }),
    );
  });

  it("returns the run error when the run fails", async () => {
    const { manifest } = await import("../src/manifest");
    const { runJobsPipe } = await import("../src/run");
    vi.mocked(runJobsPipe).mockResolvedValue({
      success: false,
      jobs: [],
      error: "Missing JobsPipe credentials (JOBSPIPE_API_KEY)",
    });

    const result = await manifest.run({
      source: "jobspipe",
      selectedSources: ["jobspipe"],
      settings: {},
      searchTerms: ["backend engineer"],
      selectedCountry: "united states",
    });

    expect(result).toEqual({
      success: false,
      jobs: [],
      error: "Missing JobsPipe credentials (JOBSPIPE_API_KEY)",
    });
  });
});
