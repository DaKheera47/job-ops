import * as api from "@client/api";
import { _resetTracerReadinessCache } from "@client/hooks/useTracerReadiness";
import { renderWithQueryClient } from "@client/test/renderWithQueryClient";
import { getDefaultPromptTemplate } from "@shared/prompt-template-definitions.js";
import { createAppSettings } from "@shared/testing/factories.js";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPage } from "./index";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let logStreamHandlers: {
  onOpen?: () => void;
  onMessage: (payload: any) => void;
  onError?: () => void;
} | null = null;

const render = (ui: Parameters<typeof renderWithQueryClient>[0]) =>
  renderWithQueryClient(ui);

vi.mock("../../api", () => ({
  getBillingStatus: vi.fn(),
  createBillingCheckout: vi.fn(),
  createBillingPortal: vi.fn(),
  getAppStatus: vi.fn(),
  getSettings: vi.fn(),
  getLlmModels: vi.fn().mockResolvedValue([]),
  getCodexAuthStatus: vi.fn().mockResolvedValue({
    authenticated: false,
    username: null,
    validationMessage:
      "Codex is not authenticated in this container. Run `codex login` and try again.",
    flowStatus: "idle",
    loginInProgress: false,
    verificationUrl: null,
    userCode: null,
    startedAt: null,
    expiresAt: null,
    flowMessage: null,
  }),
  startCodexAuth: vi.fn().mockResolvedValue({
    authenticated: false,
    username: null,
    validationMessage:
      "Codex is not authenticated in this container. Run `codex login` and try again.",
    flowStatus: "running",
    loginInProgress: true,
    verificationUrl: "https://auth.openai.com/codex/device",
    userCode: "ABCD-EFGH",
    startedAt: "2026-04-14T16:00:00.000Z",
    expiresAt: "2026-04-14T16:15:00.000Z",
    flowMessage:
      "Open the verification URL and enter the one-time code to finish login.",
  }),
  disconnectCodexAuth: vi.fn(),
  updateSettings: vi.fn(),
  validateRxresume: vi.fn(),
  subscribeToSettingsLogStream: vi.fn((handlers) => {
    logStreamHandlers = handlers;
    return vi.fn();
  }),
  getRxResumeProjects: vi.fn(),
  clearDatabase: vi.fn(),
  deleteJobsByStatus: vi.fn(),
  getTracerReadiness: vi.fn(),
  getBackups: vi.fn().mockResolvedValue({ backups: [], nextScheduled: null }),
  createManualBackup: vi.fn(),
  deleteBackup: vi.fn(),
  getCurrentAuthUser: vi.fn().mockResolvedValue({
    id: "user-1",
    username: "test",
    displayName: null,
    isSystemAdmin: false,
    isDisabled: false,
    workspaceId: "tenant_default",
    workspaceName: "JobOps",
    createdAt: "2026-04-27T00:00:00.000Z",
    updatedAt: "2026-04-27T00:00:00.000Z",
  }),
  listWorkspaceUsers: vi.fn().mockResolvedValue([]),
  createWorkspaceUser: vi.fn(),
  setWorkspaceUserDisabled: vi.fn(),
  resetWorkspaceUserPassword: vi.fn(),
  changeOwnPassword: vi.fn(),
  getSsoProviders: vi.fn().mockResolvedValue([]),
  listSsoIdentities: vi.fn().mockResolvedValue([]),
  startSsoLink: vi.fn(),
  unlinkSsoIdentity: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

const baseSettings = createAppSettings({
  profileProjects: [
    {
      id: "proj-1",
      name: "Project One",
      description: "Desc 1",
      date: "2024",
      isVisibleInBase: true,
    },
    {
      id: "proj-2",
      name: "Project Two",
      description: "Desc 2",
      date: "2023",
      isVisibleInBase: false,
    },
  ],
});

const localAppStatus = {
  appMode: "local" as const,
  capabilities: {
    hostedSignups: false,
    platformLlm: false,
    quotas: false,
    userEditableLlmSettings: true,
  },
  hostedTenantConfigured: false,
};

const hostedPlatformLlmStatus = {
  appMode: "hosted" as const,
  capabilities: {
    hostedSignups: true,
    platformLlm: true,
    quotas: true,
    userEditableLlmSettings: false,
  },
  hostedTenantConfigured: true,
};

const renderPage = () => {
  return render(
    <MemoryRouter initialEntries={["/settings"]}>
      <SettingsPage />
    </MemoryRouter>,
  );
};

const getSaveButton = () =>
  screen.getByRole("button", { name: /save changes/i });

const openNavGroup = async (name: RegExp) => {
  const groupButton = await screen.findByRole("button", { name });
  fireEvent.click(groupButton);
};

const clickLastButtonByName = async (name: RegExp) => {
  const buttons = await screen.findAllByRole("button", { name });
  const target = buttons.at(-1);
  expect(target).toBeDefined();
  fireEvent.click(target as HTMLElement);
};

const openModelSection = async () => {
  await openNavGroup(/^ai$/i);
  await clickLastButtonByName(/models/i);
};

const openWritingStyleSection = async () => {
  await openNavGroup(/^ai$/i);
  await clickLastButtonByName(/writing style/i);
};

const openPromptTemplatesSection = async () => {
  await openNavGroup(/^ai$/i);
  await clickLastButtonByName(/prompt templates/i);
};

const openInvestigatorSection = async () => {
  await openNavGroup(/^ai$/i);
  await clickLastButtonByName(/investigator/i);
};

const openReactiveResumeSection = async () => {
  await openNavGroup(/^integrations$/i);
  await clickLastButtonByName(/reactive resume/i);
};

const openWebSearchSection = async () => {
  await openNavGroup(/^integrations$/i);
  await clickLastButtonByName(/web search/i);
};

const openDisplaySection = async () => {
  await openNavGroup(/^display$/i);
  await clickLastButtonByName(/display preferences/i);
};

const openEnvironmentSection = async () => {
  await openNavGroup(/^workspaces & security$/i);
  await clickLastButtonByName(/workspace access/i);
};

const openLogsSection = async () => {
  await openNavGroup(/^observability$/i);
  await clickLastButtonByName(/^logs$/i);
};

const openScoringSection = async () => {
  await openNavGroup(/^scoring$/i);
  await clickLastButtonByName(/rules.*filters/i);
};

const openDangerZoneSection = async () => {
  await openNavGroup(/^danger zone$/i);
  await clickLastButtonByName(/danger zone/i);
};

describe("SettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    logStreamHandlers = null;
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    _resetTracerReadinessCache();
    vi.mocked(api.getAppStatus).mockResolvedValue(localAppStatus);
    vi.mocked(api.getBillingStatus).mockResolvedValue({
      plan: "free",
      platformAiIncluded: false,
      userEditableLlmSettings: true,
      hostedLimits: {
        job_search: 100,
        pipeline_run: 25,
        tailoring: 250,
        ghostwriter: 250,
        pdf_export: 250,
      },
      subscription: null,
      priceGbpMonthly: 30,
      usage: {
        tenantId: "tenant_default",
        userId: "user-1",
        period: "2026-09",
        quotasEnabled: true,
        actions: [],
      },
    });
    vi.mocked(api.getTracerReadiness).mockResolvedValue({
      status: "ready",
      isPubliclyAvailable: true,
      canEnable: true,
      publicBaseUrl: "https://my-jobops.example.com",
      healthUrl: "https://my-jobops.example.com/health",
      checkedAt: Date.now(),
      lastSuccessAt: Date.now(),
      reason: null,
    });
    vi.mocked(api.validateRxresume).mockResolvedValue({
      valid: false,
      message: "Missing credentials",
      status: 400,
    });
  });

  it("does not show or request billing in local mode", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();

    await screen.findByRole("heading", { name: "Models" });
    expect(screen.queryByRole("button", { name: /plan.*billing/i })).toBeNull();
    expect(api.getBillingStatus).not.toHaveBeenCalled();
  });

  it("does not request system backups for non-admin users", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();

    await waitFor(() => expect(api.getCurrentAuthUser).toHaveBeenCalled());
    expect(api.getBackups).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("hides installation-wide database clearing from non-admin users", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();

    await openDangerZoneSection();
    await waitFor(() => expect(api.getCurrentAuthUser).toHaveBeenCalled());
    expect(screen.queryByText("Clear Entire Database")).not.toBeInTheDocument();
  });

  afterAll(() => {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: originalScrollIntoView,
    });
  });

  it("saves trimmed model overrides", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue({
      ...baseSettings,
      model: {
        value: "gpt-4",
        default: baseSettings.model.default,
        override: "gpt-4",
      },
    });

    renderPage();
    await openModelSection();

    const modelInput = screen.getByLabelText(/default model/i);
    await waitFor(() => expect(modelInput).toBeEnabled());
    fireEvent.change(modelInput, { target: { value: "  gpt-4  " } });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());

    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gpt-4",
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("Settings saved");
  });

  it("renders the logs section with live updates and follow-output control", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);

    renderPage();
    await openLogsSection();

    expect(api.subscribeToSettingsLogStream).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/server log stream/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /clear view/i })).toBeVisible();

    await act(async () => {
      logStreamHandlers?.onOpen?.();
      logStreamHandlers?.onMessage({
        type: "snapshot",
        entries: [
          {
            id: 1,
            ts: "2026-05-25T18:00:00.000Z",
            level: "info",
            line: '{"msg":"snapshot line"}',
            tenantId: null,
          },
        ],
      });
    });

    expect(screen.getByText(/snapshot line/i)).toBeInTheDocument();
    const scrollSpy = vi.mocked(HTMLElement.prototype.scrollIntoView);
    const scrollCallsAfterSnapshot = scrollSpy.mock.calls.length;
    expect(scrollCallsAfterSnapshot).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("switch", { name: /follow output/i }));

    await act(async () => {
      logStreamHandlers?.onMessage({
        type: "log",
        entry: {
          id: 2,
          ts: "2026-05-25T18:00:01.000Z",
          level: "warn",
          line: '{"msg":"live line"}',
          tenantId: null,
        },
      });
    });

    expect(screen.getByText(/live line/i)).toBeInTheDocument();
    expect(scrollSpy.mock.calls.length).toBe(scrollCallsAfterSnapshot);
  });

  it("saves investigator summary settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(baseSettings);

    renderPage();
    await openInvestigatorSection();

    const sourceLimitInput = screen.getByLabelText(/sources per summary/i);
    const excerptInput = screen.getByLabelText(
      /excerpt characters per source/i,
    );
    const promptInput = screen.getByLabelText(/summary system prompt/i);
    await waitFor(() => expect(sourceLimitInput).toBeEnabled());

    fireEvent.change(sourceLimitInput, {
      target: { value: "30" },
    });
    fireEvent.change(excerptInput, {
      target: { value: "50" },
    });
    fireEvent.change(promptInput, {
      target: { value: "Use the most reliable evidence first." },
    });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        investigatorSummarySourceLimit: 25,
        investigatorSummaryExcerptMaxChars: 100,
        investigatorSummarySystemPromptTemplate:
          "Use the most reliable evidence first.",
      }),
    );
  });

  it("saves web search tuning settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(baseSettings);

    renderPage();
    await openWebSearchSection();

    const resultLimitInput = screen.getByLabelText(/results per provider/i);
    const marketInput = screen.getByLabelText(/market \/ locale/i);
    const searxngInput = screen.getByLabelText(/searxng base url/i);
    await waitFor(() => expect(resultLimitInput).toBeEnabled());

    fireEvent.change(resultLimitInput, {
      target: { value: "30" },
    });
    fireEvent.change(marketInput, {
      target: { value: "en-GB" },
    });
    fireEvent.change(searxngInput, {
      target: { value: " https://search.example.test " },
    });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        webSearchResultLimit: 25,
        webSearchMarket: "en-GB",
        webSearchSearxngBaseUrl: "https://search.example.test",
      }),
    );
  });

  it("starts codex sign-in from model settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        llmProvider: {
          value: "codex",
          default: "codex",
          override: "codex",
        },
      }),
    );

    renderPage();
    await openModelSection();

    await waitFor(() => expect(api.getCodexAuthStatus).toHaveBeenCalled());

    const startButton = await screen.findByRole("button", {
      name: /start sign-in/i,
    });
    fireEvent.click(startButton);

    await waitFor(() => expect(api.startCodexAuth).toHaveBeenCalled());
    expect(await screen.findByText(/ABCD-EFGH/)).toBeInTheDocument();
    const openVerificationLink = await screen.findByRole("link", {
      name: /open verification page/i,
    });
    expect(openVerificationLink).toHaveAttribute(
      "href",
      "https://auth.openai.com/codex/device",
    );
  });

  it("hides stale codex device code after login completes", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        llmProvider: {
          value: "codex",
          default: "codex",
          override: "codex",
        },
      }),
    );
    vi.mocked(api.getCodexAuthStatus).mockResolvedValueOnce({
      authenticated: false,
      username: null,
      validationMessage:
        "Codex is not authenticated in this container. Run `codex login` and try again.",
      flowStatus: "completed",
      loginInProgress: false,
      verificationUrl: "https://auth.openai.com/codex/device",
      userCode: "ABCD-EFGH",
      startedAt: "2026-04-14T16:00:00.000Z",
      expiresAt: "2026-04-14T16:15:00.000Z",
      flowMessage: "Codex login completed.",
    });

    renderPage();
    await openModelSection();

    expect(
      await screen.findByText(
        "Codex is not authenticated in this container. Run `codex login` and try again.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Codex login completed."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/ABCD-EFGH/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /check status/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /start sign-in/i }),
    ).toBeInTheDocument();
  });

  it("shows validation error for too long model override", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);

    renderPage();
    await openModelSection();

    const modelInput = screen.getByLabelText(/default model/i);
    await waitFor(() => expect(modelInput).toBeEnabled());

    // Change to > 200 chars
    fireEvent.change(modelInput, { target: { value: "a".repeat(201) } });

    // Should see error message
    expect(
      await screen.findByText(/(?:at most 200|<=200)/i),
    ).toBeInTheDocument();

    // Save button should be disabled due to validation error (isValid will be false)
    const saveButton = getSaveButton();
    expect(saveButton).toBeDisabled();
  });

  it("clears jobs by status and summarizes results", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.deleteJobsByStatus).mockResolvedValue({
      message: "",
      count: 2,
    });

    renderPage();

    await openDangerZoneSection();

    const clearSelectedButton = await screen.findByRole("button", {
      name: /clear selected/i,
    });
    fireEvent.click(clearSelectedButton);

    const confirmButton = await screen.findByRole("button", {
      name: /clear 1 status/i,
    });
    fireEvent.click(confirmButton);

    await waitFor(() =>
      expect(api.deleteJobsByStatus).toHaveBeenCalledWith("discovered"),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "Jobs cleared",
      expect.objectContaining({
        description: "Deleted 2 jobs: 2 discovered",
      }),
    );
  });

  it("enables save button when model is changed", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();
    const saveButton = getSaveButton();
    expect(saveButton).toBeDisabled();
    await openModelSection();

    const modelInput = screen.getByLabelText(/default model/i);
    // Wait for the query to resolve and input to be enabled
    await waitFor(() => expect(modelInput).toBeEnabled());

    fireEvent.change(modelInput, { target: { value: "new-model" } });
    await waitFor(() => expect(saveButton).toBeEnabled());
  });

  it("saves a paid tailoring provider while the default provider stays local", async () => {
    const localSettings = createAppSettings({
      model: {
        value: "llama3.2",
        default: "llama3.2",
        override: "llama3.2",
      },
      llmProvider: {
        value: "ollama",
        default: "ollama",
        override: "ollama",
      },
      llmBaseUrl: {
        value: "http://localhost:11434",
        default: "http://localhost:11434",
        override: null,
      },
    });
    vi.mocked(api.getSettings).mockResolvedValue(localSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(localSettings);

    renderPage();
    await openModelSection();
    await clickLastButtonByName(/tailoring/i);

    const providerSelectors = await screen.findAllByRole("combobox", {
      name: /provider/i,
    });
    fireEvent.click(providerSelectors.at(-1) as HTMLElement);
    fireEvent.click(await screen.findByText("OpenAI"));

    const purposeModels = screen.getAllByLabelText(/^model$/i);
    fireEvent.change(purposeModels.at(-1) as HTMLElement, {
      target: { value: "gpt-5.4-mini" },
    });
    fireEvent.change(screen.getByLabelText(/^api key$/i), {
      target: { value: "sk-tailoring" },
    });

    fireEvent.click(getSaveButton());

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        llmPurposeOverrides: {
          tailoring: { provider: "openai", model: "gpt-5.4-mini" },
        },
        llmPurposeApiKeys: { tailoring: "sk-tailoring" },
      }),
    );
  });

  it("treats blank purpose API key input as a no-op", async () => {
    const localSettings = createAppSettings({
      model: {
        value: "llama3.2",
        default: "llama3.2",
        override: "llama3.2",
      },
      llmProvider: {
        value: "ollama",
        default: "ollama",
        override: "ollama",
      },
      llmBaseUrl: {
        value: "http://localhost:11434",
        default: "http://localhost:11434",
        override: null,
      },
    });
    vi.mocked(api.getSettings).mockResolvedValue(localSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(localSettings);

    renderPage();
    await openModelSection();
    await clickLastButtonByName(/tailoring/i);

    const providerSelectors = await screen.findAllByRole("combobox", {
      name: /provider/i,
    });
    fireEvent.click(providerSelectors.at(-1) as HTMLElement);
    fireEvent.click(await screen.findByText("OpenAI"));
    fireEvent.change(screen.getByLabelText(/^api key$/i), {
      target: { value: "   " },
    });

    fireEvent.click(getSaveButton());

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        llmPurposeOverrides: {
          tailoring: { provider: "openai" },
        },
        llmPurposeApiKeys: {},
      }),
    );
  });

  it("shows the selected purpose provider base URL as current", async () => {
    const localSettings = createAppSettings({
      llmProvider: {
        value: "ollama",
        default: "ollama",
        override: "ollama",
      },
      llmBaseUrl: {
        value: "http://localhost:11434",
        default: "http://localhost:11434",
        override: null,
      },
    });
    vi.mocked(api.getSettings).mockResolvedValue(localSettings);

    renderPage();
    await openModelSection();
    await clickLastButtonByName(/tailoring/i);

    const providerSelectors = await screen.findAllByRole("combobox", {
      name: /provider/i,
    });
    fireEvent.click(providerSelectors.at(-1) as HTMLElement);
    fireEvent.click(await screen.findByText("LM Studio"));

    expect(await screen.findByText("http://localhost:1234")).toBeVisible();
  });

  it("clears stale model overrides when the provider changes", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        model: {
          value: "google/gemini-3-flash-preview",
          default: "google/gemini-3-flash-preview",
          override: "google/gemini-3-flash-preview",
        },
        modelScorer: { value: "google/gemini-3-flash-preview", override: null },
        modelTailoring: {
          value: "google/gemini-3-flash-preview",
          override: "google/gemini-3-flash-preview",
        },
        modelProjectSelection: {
          value: "google/gemini-3-flash-preview",
          override: null,
        },
        llmProvider: { value: "gemini", default: "gemini", override: "gemini" },
        llmPurposeOverrides: {
          value: {
            scoring: { model: "google/gemini-3-flash-preview" },
            tailoring: { provider: "openai", model: "gpt-5.4-mini" },
            projectSelection: {
              baseUrl: "https://generativelanguage.googleapis.com",
              model: "google/gemini-3-flash-preview",
            },
          },
          default: {},
          override: {
            scoring: { model: "google/gemini-3-flash-preview" },
            tailoring: { provider: "openai", model: "gpt-5.4-mini" },
            projectSelection: {
              baseUrl: "https://generativelanguage.googleapis.com",
              model: "google/gemini-3-flash-preview",
            },
          },
        },
      }),
    );
    vi.mocked(api.updateSettings).mockResolvedValue(baseSettings);

    renderPage();
    await openModelSection();

    fireEvent.click(screen.getByRole("combobox", { name: /provider/i }));
    fireEvent.click(await screen.findByText("OpenAI"));

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        llmProvider: "openai",
        model: null,
        modelScorer: null,
        modelTailoring: null,
        modelProjectSelection: null,
        llmPurposeOverrides: {
          tailoring: { provider: "openai", model: "gpt-5.4-mini" },
        },
      }),
    );
  });

  it("does not mark model settings dirty on initial load when provider comes from effective settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);

    renderPage();
    await openModelSection();

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeDisabled());
  });

  it("hides model settings and defaults to writing style for hosted platform LLM", async () => {
    vi.mocked(api.getAppStatus).mockResolvedValue(hostedPlatformLlmStatus);
    vi.mocked(api.getBillingStatus).mockResolvedValue({
      plan: "pro",
      platformAiIncluded: true,
      userEditableLlmSettings: false,
      hostedLimits: {
        job_search: 500,
        pipeline_run: 100,
        tailoring: 1000,
        ghostwriter: 1000,
        pdf_export: 1000,
      },
      subscription: {
        status: "active",
        currentPeriodEnd: 1_800_000_000,
        cancelAtPeriodEnd: false,
      },
      priceGbpMonthly: 30,
      usage: {
        tenantId: "tenant_default",
        userId: "user-1",
        period: "2026-09",
        quotasEnabled: true,
        actions: [],
      },
    });
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);

    render(
      <MemoryRouter initialEntries={["/settings#model"]}>
        <SettingsPage />
      </MemoryRouter>,
    );

    await openNavGroup(/^ai$/i);

    expect(screen.queryByRole("button", { name: /models/i })).toBeNull();
    expect(await screen.findByText("Current plan")).toBeInTheDocument();
  });

  it("does not mark Reactive Resume settings dirty when project catalog hydration finishes", async () => {
    vi.mocked(api.validateRxresume).mockResolvedValue({
      valid: true,
      message: null,
      status: 200,
    });
    vi.mocked(api.getRxResumeProjects).mockResolvedValue([
      {
        id: "proj-1",
        name: "Project One",
        description: "Desc 1",
        date: "2024",
        isVisibleInBase: true,
      },
    ]);
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        rxresumeApiKeyHint: "rr-v5",
        rxresumeBaseResumeId: "resume-123",
        profileProjects: [
          {
            id: "proj-1",
            name: "Project One",
            description: "Desc 1",
            date: "2024",
            isVisibleInBase: true,
          },
        ],
      }),
    );

    renderPage();
    await openReactiveResumeSection();

    await waitFor(() => expect(api.getRxResumeProjects).toHaveBeenCalled());

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeDisabled());
  });

  it("does not clear the model override when saving an unrelated setting", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        model: {
          value: "gpt-4.1-mini",
          default: "gpt-4o",
          override: "gpt-4.1-mini",
        },
        llmProvider: {
          value: "openai",
          default: "openai",
          override: null,
        },
      }),
    );
    vi.mocked(api.updateSettings).mockResolvedValue(
      createAppSettings({
        model: {
          value: "gpt-4.1-mini",
          default: "gpt-4o",
          override: "gpt-4.1-mini",
        },
        llmProvider: {
          value: "openai",
          default: "openai",
          override: null,
        },
        showSponsorInfo: {
          value: false,
          default: true,
          override: false,
        },
      }),
    );

    renderPage();

    await openDisplaySection();
    fireEvent.click(screen.getByLabelText(/show visa sponsor information/i));

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gpt-4.1-mini",
        showSponsorInfo: false,
      }),
    );
  });

  it("hides pipeline tuning sections that moved to run modal", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();

    await openModelSection();
    expect(
      screen.queryByRole("button", { name: /ukvisajobs extractor/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /gradcracker extractor/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /search terms/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /jobspy scraper/i }),
    ).not.toBeInTheDocument();
  });

  it("enables save button when display setting is changed", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();
    const saveButton = getSaveButton();

    await openDisplaySection();
    const sponsorCheckbox = screen.getByLabelText(
      /show visa sponsor information/i,
    );
    fireEvent.click(sponsorCheckbox);
    await waitFor(() => expect(saveButton).toBeEnabled());
  });

  it("enables save button when web-search provider selection changes", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);

    renderPage();
    const saveButton = getSaveButton();

    await openWebSearchSection();

    fireEvent.click(screen.getByRole("checkbox", { name: /searxng/i }));

    await waitFor(() => expect(saveButton).toBeEnabled());
  });

  it("allows saving when Reactive Resume credentials are present", async () => {
    const settingsWithRxResumeAuth = createAppSettings({
      rxresumeApiKeyHint: "api_",
    });
    vi.mocked(api.getSettings).mockResolvedValue(settingsWithRxResumeAuth);
    vi.mocked(api.updateSettings).mockResolvedValue(settingsWithRxResumeAuth);

    renderPage();

    await openDisplaySection();
    const sponsorCheckbox = screen.getByLabelText(
      /show visa sponsor information/i,
    );
    fireEvent.click(sponsorCheckbox);

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(toast.error).not.toHaveBeenCalledWith(
      "Choose one Reactive Resume auth method",
      expect.anything(),
    );
  });

  it("saves a shared RxResume URL from the Reactive Resume section", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue({
      ...baseSettings,
      rxresumeUrl: "https://resume.example.com",
    });

    renderPage();

    await openReactiveResumeSection();
    const urlInput = screen.getByLabelText(/rxresume url/i);
    await waitFor(() => expect(urlInput).toBeEnabled());
    fireEvent.change(urlInput, {
      target: { value: "https://resume.example.com" },
    });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        rxresumeUrl: "https://resume.example.com",
      }),
    );
  });

  it("saves the PDF paper size from the Reactive Resume section", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(
      createAppSettings({
        pdfPaperSize: { value: "letter", default: "auto", override: "letter" },
      }),
    );

    renderPage();
    await openReactiveResumeSection();

    const paperSizeSelect = screen.getByRole("combobox", {
      name: /paper size/i,
    });
    await waitFor(() => expect(paperSizeSelect).toBeEnabled());
    expect(paperSizeSelect).toHaveTextContent("Renderer default");

    fireEvent.click(paperSizeSelect);
    fireEvent.click(await screen.findByText("US Letter"));

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ pdfPaperSize: "letter" }),
    );
  });

  it("blocks save and renders an inline alert when the v5 API key is invalid", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);

    renderPage();
    await openReactiveResumeSection();

    await waitFor(() => expect(api.validateRxresume).toHaveBeenCalled());
    vi.mocked(api.validateRxresume).mockClear();
    vi.mocked(api.validateRxresume).mockResolvedValue({
      valid: false,
      message:
        "Reactive Resume v5 API key is invalid. Update the API key and try again.",
      status: 401,
    });

    fireEvent.change(screen.getByLabelText(/v5 api key/i), {
      target: { value: "invalid-v5-key" },
    });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    expect(
      await screen.findAllByText(/Reactive Resume v5 API key is invalid/i),
    ).not.toHaveLength(0);
    expect(api.updateSettings).not.toHaveBeenCalled();
  });

  it("does not show background RxResume credential failures as an invalid settings state", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        rxresumeApiKeyHint: "rr-v5",
      }),
    );
    vi.mocked(api.validateRxresume).mockResolvedValue({
      valid: false,
      message:
        "Reactive Resume API key is not configured. Set RXRESUME_API_KEY or configure rxresumeApiKey in Settings.",
      status: 400,
    });

    renderPage();
    await openReactiveResumeSection();

    await waitFor(() => expect(api.validateRxresume).toHaveBeenCalled());
    expect(screen.queryByText(/Reactive Resume API error/i)).toBeNull();
    expect(screen.queryByText(/API key is not configured/i)).toBeNull();
    expect(screen.getByText(/v5 status: not tested/i)).toBeInTheDocument();
  });

  it("allows saving on RxResume availability warnings and keeps the inline warning visible", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue({
      ...baseSettings,
      rxresumeApiKeyHint: "rr-v",
    });

    renderPage();
    await openReactiveResumeSection();

    await waitFor(() => expect(api.validateRxresume).toHaveBeenCalled());
    vi.mocked(api.validateRxresume).mockClear();
    vi.mocked(api.validateRxresume).mockResolvedValue({
      valid: false,
      message:
        "JobOps could not verify Reactive Resume because the instance is unavailable right now.",
      status: 0,
    });

    fireEvent.change(screen.getByLabelText(/v5 api key/i), {
      target: { value: "rr-v5-warning-key" },
    });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(
      await screen.findByText(/instance is unavailable right now/i),
    ).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("Settings saved");
    expect(toast.info).toHaveBeenCalledWith(
      "Settings saved, but JobOps could not verify Reactive Resume because the instance is unavailable.",
    );
  });

  it("does not run RxResume validation for unrelated settings saves", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue({
      ...baseSettings,
      model: {
        value: "new-model",
        default: baseSettings.model.default,
        override: "new-model",
      },
    });

    renderPage();
    await openModelSection();
    await waitFor(() => expect(api.validateRxresume).toHaveBeenCalled());
    vi.mocked(api.validateRxresume).mockClear();

    fireEvent.change(screen.getByLabelText(/default model/i), {
      target: { value: "new-model" },
    });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.validateRxresume).not.toHaveBeenCalled();
  });

  it("clears the previous RxResume warning when the key or URL changes", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.validateRxresume).mockResolvedValue({
      valid: false,
      message:
        "JobOps could not verify Reactive Resume because the instance is unavailable right now.",
      status: 0,
    });

    renderPage();
    await openReactiveResumeSection();

    expect(
      await screen.findByText(/instance is unavailable right now/i),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/rxresume url/i), {
      target: { value: "https://resume.example.com" },
    });

    await waitFor(() =>
      expect(
        screen.queryByText(/instance is unavailable right now/i),
      ).not.toBeInTheDocument(),
    );
  });

  it("saves the writing language mode through the settings page", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(
      createAppSettings({
        chatStyleLanguageMode: {
          value: "match-resume",
          default: "manual",
          override: "match-resume",
        },
      }),
    );

    renderPage();
    await openWritingStyleSection();

    fireEvent.click(screen.getByRole("combobox", { name: /output language/i }));
    fireEvent.click(await screen.findByText("Match current resume language"));

    expect(
      screen.queryByRole("combobox", { name: /specific language/i }),
    ).not.toBeInTheDocument();

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        chatStyleLanguageMode: "match-resume",
        chatStyleManualLanguage: null,
      }),
    );
  });

  it("saves the match job description language mode through the settings page", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(
      createAppSettings({
        chatStyleLanguageMode: {
          value: "match-job-description",
          default: "manual",
          override: "match-job-description",
        },
      }),
    );

    renderPage();
    await openWritingStyleSection();

    fireEvent.click(screen.getByRole("combobox", { name: /output language/i }));
    fireEvent.click(await screen.findByText("Match job description"));

    expect(
      screen.queryByRole("combobox", { name: /specific language/i }),
    ).not.toBeInTheDocument();

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        chatStyleLanguageMode: "match-job-description",
        chatStyleManualLanguage: null,
      }),
    );
  });

  it("saves the Ghostwriter Stop Slop toggle through the settings page", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue(
      createAppSettings({
        ghostwriterStopSlopEnabled: {
          value: true,
          default: false,
          override: true,
        },
      }),
    );

    renderPage();
    await openWritingStyleSection();

    const stopSlopCheckbox = screen.getByLabelText(
      /use stop slop for ghostwriter/i,
    );
    expect(stopSlopCheckbox).not.toBeChecked();

    fireEvent.click(stopSlopCheckbox);

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        ghostwriterStopSlopEnabled: true,
      }),
    );
  });

  it("does not render legacy Basic Auth controls in environment settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();

    await openEnvironmentSection();
    expect(screen.queryByLabelText(/enable authentication/i)).toBeNull();
    expect(screen.queryByPlaceholderText("username")).toBeNull();
  });

  it("finds workspace access by searching for single sign-on", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    renderPage();

    const search = await screen.findByLabelText(/search settings/i);
    fireEvent.change(search, { target: { value: "single sign-on" } });

    expect(
      await screen.findAllByRole("button", { name: /workspace access/i }),
    ).not.toHaveLength(0);
    expect(
      screen.queryAllByRole("button", { name: /display preferences/i }),
    ).toHaveLength(0);
  });

  it("saves blocked company keywords from scoring settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue({
      ...baseSettings,
      blockedCompanyKeywords: {
        value: ["staffing"],
        default: [],
        override: ["staffing"],
      },
    });

    renderPage();

    await openScoringSection();

    const input = screen.getByPlaceholderText('e.g. "recruitment", "staffing"');
    fireEvent.change(input, { target: { value: "staffing" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        blockedCompanyKeywords: ["staffing"],
      }),
    );
  });

  it("saves auto-skip score threshold from scoring settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);
    vi.mocked(api.updateSettings).mockResolvedValue({
      ...baseSettings,
      autoSkipScoreThreshold: {
        value: 42,
        default: null,
        override: 42,
      },
    });

    renderPage();

    await openScoringSection();

    const input = screen.getByLabelText(/auto-skip score threshold/i);
    fireEvent.change(input, { target: { value: "42" } });

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        autoSkipScoreThreshold: 42,
      }),
    );
  });

  it("sends null for both numeric limit fields on reset-to-default", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        chatStyleSummaryMaxWords: {
          value: 35,
          default: null,
          override: 35,
        },
        chatStyleMaxKeywordsPerSkill: {
          value: 8,
          default: null,
          override: 8,
        },
      }),
    );
    vi.mocked(api.updateSettings).mockResolvedValue(baseSettings);

    renderPage();

    const resetButton = await screen.findByRole("button", {
      name: /reset to default/i,
    });
    fireEvent.click(resetButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        chatStyleSummaryMaxWords: null,
        chatStyleMaxKeywordsPerSkill: null,
      }),
    );
  });

  it("does not expose global scoring instructions in scoring settings", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(baseSettings);

    renderPage();

    await openScoringSection();

    expect(
      screen.queryByLabelText(/scoring instructions/i),
    ).not.toBeInTheDocument();
  });

  it("serializes prompt templates back to null when reset to defaults", async () => {
    vi.mocked(api.getSettings).mockResolvedValue(
      createAppSettings({
        ghostwriterSystemPromptTemplate: {
          value: "Custom Ghostwriter",
          default: getDefaultPromptTemplate("ghostwriterSystemPromptTemplate"),
          override: "Custom Ghostwriter",
        },
      }),
    );
    vi.mocked(api.updateSettings).mockResolvedValue(baseSettings);

    renderPage();

    await openPromptTemplatesSection();

    fireEvent.click(screen.getAllByRole("button", { name: /^reset$/i })[0]);

    const saveButton = getSaveButton();
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalled());
    expect(api.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        ghostwriterSystemPromptTemplate: null,
      }),
    );
  });
});
