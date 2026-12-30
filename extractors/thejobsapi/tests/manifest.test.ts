import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/run", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/run")>()),
  runTheJobsApi: vi.fn(),
}));

describe("thejobsapi manifest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("forwards shared automatic-run settings and the key", async () => {
    vi.stubEnv("THEJOBSAPI_KEY", "env-key");
    const { manifest } = await import("../src/manifest");
    const { runTheJobsApi } = await import("../src/run");
    vi.mocked(runTheJobsApi).mockResolvedValue({ success: true, jobs: [] });
    const context = {
      source: "thejobsapi",
      selectedSources: ["thejobsapi"],
      settings: {
        jobspyResultsWanted: "70",
        workplaceTypes: '["remote","hybrid"]',
        searchCities: "Toronto, ON",
      },
      searchTerms: ["backend engineer"],
      selectedCountry: "canada",
    };

    await manifest.run(context);

    expect(runTheJobsApi).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "env-key",
        searchTerms: ["backend engineer"],
        maxJobsPerTerm: 70,
        workplaceTypes: ["remote", "hybrid"],
        locations: ["Toronto, ON"],
        selectedCountry: "canada",
      }),
    );

    // A key saved in workspace settings is not copied into process.env.
    await manifest.run({
      ...context,
      settings: { thejobsapiKey: "settings-key", workplaceTypes: "not json" },
    });

    expect(runTheJobsApi).toHaveBeenLastCalledWith(
      expect.objectContaining({
        apiKey: "settings-key",
        workplaceTypes: undefined,
      }),
    );
  });

  it("requires a key and is limited to the covered countries", async () => {
    const { manifest } = await import("../src/manifest");
    const countries =
      manifest.locationCapabilities?.thejobsapi?.supportedCountryKeys ?? [];

    expect(manifest.requiredEnvVars).toEqual(["THEJOBSAPI_KEY"]);
    expect([...countries].sort()).toEqual([
      "australia",
      "canada",
      "germany",
      "united kingdom",
      "united states",
    ]);
  });
});
