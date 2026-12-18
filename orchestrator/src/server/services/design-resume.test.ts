import type { DesignResumeJson } from "@shared/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDefaultReactiveResumeDocument } from "./rxresume/document";

const repo = vi.hoisted(() => ({
  getLatestDesignResumeDocument: vi.fn(),
  getDesignResumeAssetById: vi.fn(),
  getDesignResumeAssetByIdAnyTenant: vi.fn(),
  listDesignResumeAssets: vi.fn(),
  upsertDesignResumeDocument: vi.fn(),
  insertDesignResumeAsset: vi.fn(),
  deleteDesignResumeAssetsForDocument: vi.fn(),
  findDesignResumeAssetForDocument: vi.fn(),
  deleteDesignResumeAsset: vi.fn(),
}));

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
  stat: vi.fn(),
  unlink: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@server/repositories/design-resume", () => repo);
vi.mock("@server/config/dataDir", () => ({
  getDataDir: vi.fn(() => "/tmp/job-ops-test"),
}));
vi.mock("@server/repositories/settings", () => ({
  getSetting: vi.fn(),
}));
vi.mock("@paralleldrive/cuid2", () => ({
  createId: vi.fn(() => "asset-1"),
}));
vi.mock("@server/services/envSettings", () => ({
  getOriginalEnvValue: vi.fn(),
}));
vi.mock("@server/services/rxresume/baseResumeId", () => ({
  getConfiguredRxResumeBaseResumeId: vi.fn(),
}));
vi.mock("@server/services/rxresume", () => ({
  getResume: vi.fn(),
}));
vi.mock("@server/services/tracer-links", () => ({
  resolveTracerPublicBaseUrl: vi.fn(() => null),
}));
vi.mock("@server/tenancy/context", () => ({
  getActiveTenantId: vi.fn(() => "tenant-test-2"),
}));
vi.mock("@server/tenancy/private-scope", () => ({
  getPrivateDataScope: vi.fn(() => ({
    tenantId: "tenant-test-2",
    userId: null,
    enforceUserIsolation: false,
    scopeKey: "tenant-test-2",
  })),
}));
vi.mock("node:fs", () => ({
  existsSync: vi.fn(() => true),
  default: {
    existsSync: vi.fn(() => true),
  },
}));
vi.mock("node:fs/promises", () => ({
  ...fsMocks,
  default: fsMocks,
}));

import { createId } from "@paralleldrive/cuid2";
import { getSetting } from "@server/repositories/settings";
import { getOriginalEnvValue } from "@server/services/envSettings";
import { getResume } from "@server/services/rxresume";
import { getConfiguredRxResumeBaseResumeId } from "@server/services/rxresume/baseResumeId";
import { getPrivateDataScope } from "@server/tenancy/private-scope";
import {
  deleteDesignResumePicture,
  exportDesignResume,
  getCurrentDesignResume,
  getCurrentDesignResumeOrNullOnLegacy,
  importDesignResumeFromReactiveResume,
  readDesignResumeAssetContent,
  replaceCurrentDesignResumeDocument,
  updateCurrentDesignResume,
  uploadDesignResumePicture,
  uploadDesignResumePictureFile,
} from "./design-resume";
import { buildResumeRenderDocument } from "./resume-renderer/document";

function makeDocumentRow(overrides?: Partial<Record<string, unknown>>) {
  const defaultResume = buildDefaultReactiveResumeDocument();
  (defaultResume.basics as Record<string, unknown>).name = "Test User";

  return {
    id: "primary",
    title: "Test Resume",
    resumeJson: defaultResume,
    revision: 1,
    sourceResumeId: null,
    sourceMode: "v5",
    importedAt: null,
    createdAt: "2026-04-07T00:00:00.000Z",
    updatedAt: "2026-04-07T00:00:00.000Z",
    ...overrides,
  };
}

function makeValidResumeJson(
  overrides?: Partial<Record<string, unknown>>,
): DesignResumeJson {
  return {
    ...buildDefaultReactiveResumeDocument(),
    ...overrides,
  } as DesignResumeJson;
}

describe("design resume service", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPrivateDataScope).mockReturnValue({
      tenantId: "tenant-test-2",
      userId: null,
      enforceUserIsolation: false,
      scopeKey: "tenant-test-2",
    });
    repo.getLatestDesignResumeDocument.mockResolvedValue(makeDocumentRow());
    repo.listDesignResumeAssets.mockResolvedValue([]);
    repo.getDesignResumeAssetById.mockResolvedValue(null);
    repo.getDesignResumeAssetByIdAnyTenant.mockResolvedValue(null);
    repo.upsertDesignResumeDocument.mockImplementation(async (input) =>
      makeDocumentRow({
        ...input,
        createdAt: "2026-04-07T00:00:00.000Z",
      }),
    );
    repo.findDesignResumeAssetForDocument.mockResolvedValue(null);
    repo.insertDesignResumeAsset.mockResolvedValue({ id: "asset-1" });
    vi.mocked(getConfiguredRxResumeBaseResumeId).mockResolvedValue({
      mode: "v5",
      resumeId: "rx-1",
    });
    vi.mocked(getSetting).mockResolvedValue(null);
    vi.mocked(getOriginalEnvValue).mockReturnValue(undefined);
    vi.mocked(getResume).mockResolvedValue({
      id: "rx-1",
      mode: "v5",
      data: makeDocumentRow().resumeJson,
    } as never);
  });

  it("rejects replace patches that target a missing array index", async () => {
    await expect(
      updateCurrentDesignResume({
        baseRevision: 1,
        operations: [
          {
            op: "replace",
            path: "/sections/projects/items/0",
            value: { id: "p1" },
          },
        ],
      }),
    ).rejects.toThrow("Invalid array patch path");
  });

  it("uses a tenant-scoped design resume id on first import for a tenant", async () => {
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(null);

    await replaceCurrentDesignResumeDocument({
      importedAt: "2026-04-11T00:00:00.000Z",
      resumeJson: makeValidResumeJson(),
      sourceResumeId: null,
      sourceMode: null,
    });

    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "primary_tenant-test-2",
      }),
    );
  });

  it("uses a user-scoped design resume id in hosted mode", async () => {
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(null);
    vi.mocked(getPrivateDataScope).mockReturnValue({
      tenantId: "tenant-test-2",
      userId: "user-2",
      enforceUserIsolation: true,
      scopeKey: "tenant-test-2:user-2",
    });

    await replaceCurrentDesignResumeDocument({
      importedAt: "2026-04-11T00:00:00.000Z",
      resumeJson: makeValidResumeJson(),
      sourceResumeId: null,
      sourceMode: null,
    });

    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "primary_tenant-test-2_user-2",
      }),
    );
  });

  it("keeps semantic styles separate when importing for different users", async () => {
    repo.getLatestDesignResumeDocument.mockResolvedValue(null);
    for (const userId of ["user-a", "user-b"]) {
      vi.mocked(getPrivateDataScope).mockReturnValue({
        tenantId: "tenant-test-2",
        userId,
        enforceUserIsolation: true,
        scopeKey: `tenant-test-2:${userId}`,
      });
      const upstreamResume = makeValidResumeJson();
      const stylesheet: NonNullable<
        DesignResumeJson["metadata"]["stylesheet"]
      > = {
        mode: "semantic",
        source: { languageVersion: 1, text: `@version 1; /* ${userId} */` },
      };
      upstreamResume.metadata.stylesheet = stylesheet;
      vi.mocked(getResume).mockResolvedValueOnce({
        id: `rx-${userId}`,
        mode: "v5",
        data: upstreamResume,
      } as never);
      const result = await importDesignResumeFromReactiveResume();
      expect(result.resumeJson.metadata.stylesheet).toEqual(stylesheet);
      expect(repo.upsertDesignResumeDocument).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: `primary_tenant-test-2_${userId}`,
          resumeJson: expect.objectContaining({
            metadata: expect.objectContaining({ stylesheet }),
          }),
        }),
      );
    }
  });

  it("imports Reactive Resume v5.1 data when metadata.css is absent", async () => {
    const upstreamResume = makeValidResumeJson();
    delete (upstreamResume.metadata as Record<string, unknown>).css;
    vi.mocked(getResume).mockResolvedValueOnce({
      id: "rx-1",
      mode: "v5",
      data: upstreamResume,
    } as never);

    const result = await importDesignResumeFromReactiveResume();

    expect(result.resumeJson.metadata.css).toEqual({
      enabled: false,
      value: "",
    });
    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        resumeJson: expect.objectContaining({
          metadata: expect.objectContaining({
            css: { enabled: false, value: "" },
          }),
        }),
      }),
    );
  });

  it("generates missing project ids when importing from Reactive Resume", async () => {
    const upstreamResume = makeValidResumeJson({
      sections: {
        ...(buildDefaultReactiveResumeDocument().sections as Record<
          string,
          unknown
        >),
        projects: {
          title: "",
          columns: 1,
          hidden: false,
          items: [
            {
              id: "",
              hidden: false,
              name: "Blank ID",
              period: "2024",
              website: { url: "", label: "" },
              description: "Blank ID project",
              options: { showLinkInTitle: false },
            },
            {
              id: "   ",
              hidden: false,
              name: "Whitespace ID",
              period: "2025",
              website: { url: "", label: "" },
              description: "Whitespace ID project",
              options: { showLinkInTitle: false },
            },
            {
              id: "project-keep",
              hidden: false,
              name: "Existing ID",
              period: "2026",
              website: { url: "", label: "" },
              description: "Existing ID project",
              options: { showLinkInTitle: false },
            },
          ],
        },
      },
    });
    vi.mocked(getResume).mockResolvedValueOnce({
      id: "rx-1",
      mode: "v5",
      data: upstreamResume,
    } as never);

    const result = await importDesignResumeFromReactiveResume();
    const projectIds = result.resumeJson.sections.projects.items.map(
      (project) => project.id,
    );

    expect(projectIds[0]).toEqual(expect.any(String));
    expect(projectIds[0]?.trim()).not.toBe("");
    expect(projectIds[1]).toEqual(expect.any(String));
    expect(projectIds[1]?.trim()).not.toBe("");
    expect(projectIds[2]).toBe("project-keep");
    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        resumeJson: expect.objectContaining({
          sections: expect.objectContaining({
            projects: expect.objectContaining({
              items: expect.arrayContaining([
                expect.objectContaining({ id: "project-keep" }),
              ]),
            }),
          }),
        }),
      }),
    );
  });

  it("preserves custom field titles through stored document validation", async () => {
    const resumeJson = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        customFieldsTitle: "Highlights",
        customFields: [
          {
            id: "custom-1",
            title: "Availability",
            icon: "",
            text: "Open to relocation",
            link: "",
          },
        ],
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ resumeJson }),
    );

    const result = await getCurrentDesignResume();

    if (!result) {
      throw new Error("Expected stored design resume document");
    }
    expect(result.resumeJson.basics.customFieldsTitle).toBe("Highlights");
    expect(result.resumeJson.basics.customFields).toEqual([
      {
        id: "custom-1",
        title: "Availability",
        icon: "",
        text: "Open to relocation",
        link: "",
      },
    ]);
  });

  it("repairs blank project ids in existing stored documents", async () => {
    vi.mocked(createId)
      .mockReturnValueOnce("project-generated-1")
      .mockReturnValueOnce("project-generated-2");
    const resumeJson = makeValidResumeJson({
      sections: {
        ...(buildDefaultReactiveResumeDocument().sections as Record<
          string,
          unknown
        >),
        projects: {
          title: "Projects",
          columns: 1,
          hidden: false,
          items: [
            {
              id: "",
              hidden: false,
              name: "Blank ID",
              period: "2024",
              website: { url: "", label: "" },
              description: "Blank ID project",
              options: { showLinkInTitle: false },
            },
            {
              id: "   ",
              hidden: false,
              name: "Whitespace ID",
              period: "2025",
              website: { url: "", label: "" },
              description: "Whitespace ID project",
              options: { showLinkInTitle: false },
            },
            {
              id: "project-keep",
              hidden: false,
              name: "Existing ID",
              period: "2026",
              website: { url: "", label: "" },
              description: "Existing ID project",
              options: { showLinkInTitle: false },
            },
          ],
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ resumeJson }),
    );

    const result = await getCurrentDesignResume();

    if (!result) {
      throw new Error("Expected stored design resume document");
    }
    expect(
      result.resumeJson.sections.projects.items.map((project) => project.id),
    ).toEqual(["project-generated-1", "project-generated-2", "project-keep"]);
    expect(result.revision).toBe(2);
    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "primary",
        revision: 2,
        resumeJson: expect.objectContaining({
          sections: expect.objectContaining({
            projects: expect.objectContaining({
              items: [
                expect.objectContaining({ id: "project-generated-1" }),
                expect.objectContaining({ id: "project-generated-2" }),
                expect.objectContaining({ id: "project-keep" }),
              ],
            }),
          }),
        }),
      }),
    );
  });

  it("localizes Reactive Resume relative picture URLs into design resume assets", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "content-type" ? "image/webp" : null,
        },
        arrayBuffer: async () => Buffer.from("webp-bytes").buffer,
      }),
    );
    const upstreamResume = makeValidResumeJson({
      picture: {
        ...(buildDefaultReactiveResumeDocument().picture as Record<
          string,
          unknown
        >),
        hidden: false,
        url: "/uploads/profile-photo.png",
      },
    });
    vi.mocked(getSetting).mockImplementation(async (key) =>
      key === "rxresumeUrl" ? "https://resume.example.com/api/openapi" : null,
    );
    vi.mocked(getResume).mockResolvedValueOnce({
      id: "rx-1",
      mode: "v5",
      data: upstreamResume,
    } as never);

    const result = await importDesignResumeFromReactiveResume();

    expect(result.resumeJson.picture.url).toBe(
      "/api/design-resume/assets/asset-1/content",
    );
    expect(result.resumeJson.picture.hidden).toBe(false);
    expect(fetch).toHaveBeenCalledWith(
      "https://resume.example.com/uploads/profile-photo.png",
      expect.any(Object),
    );
    expect(repo.insertDesignResumeAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "asset-1",
        kind: "picture",
        mimeType: "image/webp",
      }),
    );
  });

  it("does not fetch imported picture URLs from private hosts", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const upstreamResume = makeValidResumeJson({
      picture: {
        ...(buildDefaultReactiveResumeDocument().picture as Record<
          string,
          unknown
        >),
        hidden: false,
        url: "/uploads/profile-photo.png",
      },
    });
    vi.mocked(getSetting).mockImplementation(async (key) =>
      key === "rxresumeUrl" ? "http://127.0.0.1:3000/api/openapi" : null,
    );
    vi.mocked(getResume).mockResolvedValueOnce({
      id: "rx-1",
      mode: "v5",
      data: upstreamResume,
    } as never);

    const result = await importDesignResumeFromReactiveResume();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(repo.insertDesignResumeAsset).not.toHaveBeenCalled();
    expect(result.resumeJson.picture.url).toBe(
      "http://127.0.0.1:3000/uploads/profile-photo.png",
    );
  });

  it("preserves an explicit picture hidden flag during updates", async () => {
    const resumeJson = makeValidResumeJson();
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({
        resumeJson: {
          ...resumeJson,
          picture: {
            ...(resumeJson.picture as Record<string, unknown>),
            hidden: true,
          },
        },
      }),
    );

    const updated = await updateCurrentDesignResume({
      baseRevision: 1,
      document: {
        ...resumeJson,
        picture: {
          ...(resumeJson.picture as Record<string, unknown>),
          hidden: true,
        } as (typeof resumeJson)["picture"],
      },
    });

    expect(
      (
        updated.resumeJson.picture as {
          hidden?: boolean;
        }
      ).hidden,
    ).toBe(true);
  });

  it("reconciles a stale URL-mirroring basics.website.label when the website URL changes and exports/renders the new URL", async () => {
    const serverStoredResumeJson = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "www.johndoe.dev",
          label: "www.johndoe.dev",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({
        revision: 2,
        resumeJson: serverStoredResumeJson,
      }),
    );

    const updated = await updateCurrentDesignResume({
      baseRevision: 2,
      document: {
        ...serverStoredResumeJson,
        basics: {
          ...serverStoredResumeJson.basics,
          website: {
            url: "www.johndoe.uk",
            label: "www.johndoe.dev",
          },
        },
      },
    });

    expect(updated.resumeJson.basics.website).toEqual({
      url: "www.johndoe.uk",
      label: "www.johndoe.uk",
    });
    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        revision: 3,
        resumeJson: expect.objectContaining({
          basics: expect.objectContaining({
            website: {
              url: "www.johndoe.uk",
              label: "www.johndoe.uk",
            },
          }),
        }),
      }),
    );

    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({
        revision: 3,
        resumeJson: updated.resumeJson,
      }),
    );
    const exported = await exportDesignResume();
    expect(exported.document.basics.website).toEqual({
      url: "www.johndoe.uk",
      label: "www.johndoe.uk",
    });

    const renderDoc = buildResumeRenderDocument(
      exported.document as unknown as Record<string, unknown>,
    );
    expect(renderDoc.contactItems).toContainEqual({
      kind: "website",
      text: "www.johndoe.uk",
      url: "www.johndoe.uk",
    });
  });

  it("repairs an already-stored stale URL-like basics.website.label on read and export", async () => {
    const resumeJson = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "www.johndoe.uk",
          label: "www.johndoe.dev",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValue(
      makeDocumentRow({ resumeJson }),
    );

    const result = await getCurrentDesignResume();
    if (!result) {
      throw new Error("Expected stored design resume document");
    }
    expect(result.resumeJson.basics.website).toEqual({
      url: "www.johndoe.uk",
      label: "www.johndoe.uk",
    });

    const exported = await exportDesignResume();
    expect(exported.document.basics.website).toEqual({
      url: "www.johndoe.uk",
      label: "www.johndoe.uk",
    });
  });

  it("preserves custom website labels across import, read, export, URL updates, and unrelated edits", async () => {
    for (const customCase of [
      { url: "https://johndoe.dev", label: "Portfolio" },
      { url: "https://demo.jobops.local", label: "jobops demo" },
      { url: "https://johndoe.dev", label: "Personal Site" },
    ]) {
      repo.getLatestDesignResumeDocument.mockResolvedValueOnce(null);
      const initialResumeJson = makeValidResumeJson({
        basics: {
          ...(buildDefaultReactiveResumeDocument().basics as Record<
            string,
            unknown
          >),
          name: "John Doe",
          website: customCase,
        },
      });

      const imported = await replaceCurrentDesignResumeDocument({
        importedAt: "2026-04-11T00:00:00.000Z",
        resumeJson: initialResumeJson,
        sourceResumeId: null,
        sourceMode: "v5",
      });
      expect(imported.resumeJson.basics.website).toEqual(customCase);

      repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
        makeDocumentRow({ revision: 1, resumeJson: imported.resumeJson }),
      );
      const readBack = await getCurrentDesignResume();
      expect(readBack?.resumeJson.basics.website).toEqual(customCase);

      repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
        makeDocumentRow({ revision: 1, resumeJson: imported.resumeJson }),
      );
      const exported = await exportDesignResume();
      expect(exported.document.basics.website).toEqual(customCase);

      repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
        makeDocumentRow({ revision: 1, resumeJson: imported.resumeJson }),
      );
      const afterUrlUpdate = await updateCurrentDesignResume({
        baseRevision: 1,
        document: {
          ...imported.resumeJson,
          basics: {
            ...imported.resumeJson.basics,
            website: {
              url: "https://johndoe.uk",
              label: customCase.label,
            },
          },
        },
      });
      expect(afterUrlUpdate.resumeJson.basics.website).toEqual({
        url: "https://johndoe.uk",
        label: customCase.label,
      });

      repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
        makeDocumentRow({ revision: 2, resumeJson: afterUrlUpdate.resumeJson }),
      );
      const afterUnrelatedUpdate = await updateCurrentDesignResume({
        baseRevision: 2,
        document: {
          ...afterUrlUpdate.resumeJson,
          basics: {
            ...afterUrlUpdate.resumeJson.basics,
            headline: "Staff Engineer",
          },
        },
      });
      expect(afterUnrelatedUpdate.resumeJson.basics.website).toEqual({
        url: "https://johndoe.uk",
        label: customCase.label,
      });

      const renderDoc = buildResumeRenderDocument(
        afterUnrelatedUpdate.resumeJson as unknown as Record<string, unknown>,
      );
      expect(renderDoc.contactItems).toContainEqual({
        kind: "website",
        text: customCase.label,
        url: "https://johndoe.uk",
      });
    }
  });

  it("persists explicit JSON Patch updates to basics.website.label and basics.website across hydrate and read", async () => {
    const initialResumeJson = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "https://www.johndoe.dev",
          label: "www.johndoe.dev",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 1, resumeJson: initialResumeJson }),
    );

    const patchedLabel = await updateCurrentDesignResume({
      baseRevision: 1,
      operations: [
        {
          op: "replace",
          path: "/basics/website/label",
          value: "Portfolio",
        },
      ],
    });
    expect(patchedLabel.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.dev",
      label: "Portfolio",
    });

    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 2, resumeJson: patchedLabel.resumeJson }),
    );
    const readAfterLabelPatch = await getCurrentDesignResume();
    expect(readAfterLabelPatch?.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.dev",
      label: "Portfolio",
    });

    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 2, resumeJson: patchedLabel.resumeJson }),
    );
    const patchedWebsite = await updateCurrentDesignResume({
      baseRevision: 2,
      operations: [
        {
          op: "replace",
          path: "/basics/website",
          value: {
            url: "https://www.johndoe.uk",
            label: "johndoe.uk",
          },
        },
      ],
    });
    expect(patchedWebsite.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.uk",
      label: "johndoe.uk",
    });

    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 3, resumeJson: patchedWebsite.resumeJson }),
    );
    const readAfterWebsitePatch = await getCurrentDesignResume();
    expect(readAfterWebsitePatch?.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.uk",
      label: "johndoe.uk",
    });
  });

  it("reconciles stale URL labels on JSON Patch URL edits even with test or copy-from ops while preserving custom labels", async () => {
    const urlLabelResume = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "https://www.johndoe.dev/",
          label: "johndoe.dev",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 1, resumeJson: urlLabelResume }),
    );

    const updatedUrlLabel = await updateCurrentDesignResume({
      baseRevision: 1,
      operations: [
        {
          op: "test",
          path: "/basics/website/label",
          value: "johndoe.dev",
        },
        {
          op: "copy",
          from: "/basics/website/label",
          path: "/basics/headline",
        },
        {
          op: "replace",
          path: "/basics/website/url",
          value: "https://www.johndoe.uk",
        },
      ],
    });
    expect(updatedUrlLabel.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.uk",
      label: "https://www.johndoe.uk",
    });

    const customLabelResume = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "https://www.johndoe.dev",
          label: "Portfolio",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 1, resumeJson: customLabelResume }),
    );

    const updatedCustomLabel = await updateCurrentDesignResume({
      baseRevision: 1,
      operations: [
        {
          op: "replace",
          path: "/basics/website/url",
          value: "https://www.johndoe.uk",
        },
      ],
    });
    expect(updatedCustomLabel.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.uk",
      label: "Portfolio",
    });
  });

  it("keeps empty website labels empty and clears only URL-mirroring labels when the URL is cleared", async () => {
    const emptyLabelResume = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "https://www.johndoe.dev",
          label: "",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(null);
    const importedEmpty = await replaceCurrentDesignResumeDocument({
      importedAt: "2026-04-11T00:00:00.000Z",
      resumeJson: emptyLabelResume,
      sourceResumeId: null,
      sourceMode: "v5",
    });
    expect(importedEmpty.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.dev",
      label: "",
    });

    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 1, resumeJson: importedEmpty.resumeJson }),
    );
    const updatedEmpty = await updateCurrentDesignResume({
      baseRevision: 1,
      document: {
        ...importedEmpty.resumeJson,
        basics: {
          ...importedEmpty.resumeJson.basics,
          website: {
            url: "https://www.johndoe.uk",
            label: "",
          },
        },
      },
    });
    expect(updatedEmpty.resumeJson.basics.website).toEqual({
      url: "https://www.johndoe.uk",
      label: "",
    });

    const mirroredResume = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "www.johndoe.dev",
          label: "www.johndoe.dev",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 1, resumeJson: mirroredResume }),
    );
    const clearedMirrored = await updateCurrentDesignResume({
      baseRevision: 1,
      document: {
        ...mirroredResume,
        basics: {
          ...mirroredResume.basics,
          website: {
            url: "",
            label: "www.johndoe.dev",
          },
        },
      },
    });
    expect(clearedMirrored.resumeJson.basics.website).toEqual({
      url: "",
      label: "",
    });

    const customResume = makeValidResumeJson({
      basics: {
        ...(buildDefaultReactiveResumeDocument().basics as Record<
          string,
          unknown
        >),
        name: "John Doe",
        website: {
          url: "www.johndoe.dev",
          label: "Portfolio",
        },
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({ revision: 1, resumeJson: customResume }),
    );
    const clearedCustom = await updateCurrentDesignResume({
      baseRevision: 1,
      document: {
        ...customResume,
        basics: {
          ...customResume.basics,
          website: {
            url: "",
            label: "Portfolio",
          },
        },
      },
    });
    expect(clearedCustom.resumeJson.basics.website).toEqual({
      url: "",
      label: "Portfolio",
    });
  });

  it("uses structural equality for patch test operations", async () => {
    await expect(
      updateCurrentDesignResume({
        baseRevision: 1,
        operations: [
          {
            op: "test",
            path: "/basics/website",
            value: { label: "", url: "" },
          },
        ],
      }),
    ).resolves.toBeTruthy();
  });

  it("rejects reading from the JSON Patch array append position", async () => {
    await expect(
      updateCurrentDesignResume({
        baseRevision: 1,
        operations: [
          {
            op: "test",
            path: "/sections/projects/items/-",
            value: undefined,
          },
        ],
      }),
    ).rejects.toThrow("Patch path not found: /sections/projects/items/-");
  });

  it("rejects invalid final array index tokens in JSON Patch reads", async () => {
    await expect(
      updateCurrentDesignResume({
        baseRevision: 1,
        operations: [
          {
            op: "test",
            path: "/sections/projects/items/foo",
            value: undefined,
          },
        ],
      }),
    ).rejects.toThrow("Patch path not found: /sections/projects/items/foo");
  });

  it("accepts upstream v5 resumes without wrapper fields or item options", async () => {
    const upstreamResume = makeValidResumeJson({
      sections: {
        ...(buildDefaultReactiveResumeDocument().sections as Record<
          string,
          unknown
        >),
        profiles: {
          title: "",
          columns: 1,
          hidden: false,
          items: [
            {
              id: "profile-1",
              hidden: false,
              icon: "github-logo",
              network: "GitHub",
              username: "user",
              website: {
                url: "https://github.com/user",
                label: "",
                inlineLink: true,
              },
            },
          ],
        },
        projects: {
          title: "",
          columns: 1,
          hidden: false,
          items: [
            {
              id: "project-1",
              hidden: false,
              name: "Project",
              period: "2026",
              website: { url: "", label: "" },
              description: "<p>Example</p>",
            },
          ],
        },
      },
    });

    vi.mocked(getResume).mockResolvedValueOnce({
      id: "rx-1",
      mode: "v5",
      data: upstreamResume,
    } as never);

    const result = await importDesignResumeFromReactiveResume();

    expect(result.resumeJson).not.toHaveProperty("$schema");
    expect(result.resumeJson).not.toHaveProperty("version");
    expect(result.resumeJson.sections.projects.items[0]).not.toHaveProperty(
      "options",
    );
    expect(result.resumeJson.sections.profiles.items[0]).not.toHaveProperty(
      "options",
    );
    expect(
      result.resumeJson.sections.profiles.items[0]?.website.inlineLink,
    ).toBe(true);
  });

  it("rejects legacy local documents and requires re-import", async () => {
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({
        resumeJson: {
          basics: {
            name: "Legacy User",
            headline: "",
            email: "",
            phone: "",
            location: "",
            website: { label: "", url: "" },
            customFields: [],
          },
          picture: { url: "", show: false },
          summary: {
            title: "Summary",
            columns: 1,
            hidden: false,
            content: "",
          },
          sections: {
            profiles: {
              title: "Profiles",
              columns: 1,
              hidden: false,
              items: [],
            },
            experience: {
              title: "Experience",
              columns: 1,
              hidden: false,
              items: [],
            },
            education: {
              title: "Education",
              columns: 1,
              hidden: false,
              items: [],
            },
            projects: {
              title: "Projects",
              columns: 1,
              hidden: false,
              items: [],
            },
            skills: { title: "Skills", columns: 1, hidden: false, items: [] },
            languages: {
              title: "Languages",
              columns: 1,
              hidden: false,
              items: [],
            },
            interests: {
              title: "Interests",
              columns: 1,
              hidden: false,
              items: [],
            },
            awards: { title: "Awards", columns: 1, hidden: false, items: [] },
            certifications: {
              title: "Certifications",
              columns: 1,
              hidden: false,
              items: [],
            },
            publications: {
              title: "Publications",
              columns: 1,
              hidden: false,
              items: [],
            },
            volunteer: {
              title: "Volunteer",
              columns: 1,
              hidden: false,
              items: [],
            },
            references: {
              title: "References",
              columns: 1,
              hidden: false,
              items: [],
            },
          },
          customSections: [],
          metadata: {
            layout: [[["summary"], ["skills"]]],
          },
        },
      }),
    );

    await expect(getCurrentDesignResume()).rejects.toThrow(
      "Stored Resume Studio document is no longer compatible. Re-import from Reactive Resume v5 to continue.",
    );
  });

  it("treats legacy local documents as absent in the safe accessor", async () => {
    repo.getLatestDesignResumeDocument.mockResolvedValueOnce(
      makeDocumentRow({
        resumeJson: {
          metadata: {
            layout: [[["summary"], ["skills"]]],
          },
        },
      }),
    );

    await expect(getCurrentDesignResumeOrNullOnLegacy()).resolves.toBeNull();
  });

  it("cleans up the uploaded file when picture asset insertion fails", async () => {
    repo.insertDesignResumeAsset.mockRejectedValue(
      new Error("db insert failed"),
    );

    await expect(
      uploadDesignResumePicture({
        fileName: "photo.png",
        dataUrl: `data:image/png;base64,${Buffer.from("hello").toString("base64")}`,
      }),
    ).rejects.toThrow("db insert failed");

    const deletedPath = fsMocks.unlink.mock.calls[0]?.[0];
    expect(deletedPath?.replace(/\\/g, "/")).toBe(
      "/tmp/job-ops-test/design-resume/assets/asset-1.png",
    );
  });

  it("applies picture uploads to the caller-provided draft document", async () => {
    const resumeJson = makeValidResumeJson({
      summary: {
        ...(buildDefaultReactiveResumeDocument().summary as Record<
          string,
          unknown
        >),
        content: "Stored summary",
      },
    });
    const editedDraft = makeValidResumeJson({
      ...resumeJson,
      summary: {
        ...(resumeJson.summary as Record<string, unknown>),
        content: "Unsaved summary edit",
      },
    });
    repo.getLatestDesignResumeDocument.mockResolvedValue(
      makeDocumentRow({
        resumeJson,
      }),
    );

    await uploadDesignResumePicture({
      fileName: "photo.png",
      dataUrl: `data:image/png;base64,${Buffer.from("hello").toString("base64")}`,
      baseRevision: 1,
      document: editedDraft,
    });

    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        resumeJson: expect.objectContaining({
          summary: expect.objectContaining({
            content: "Unsaved summary edit",
          }),
          picture: expect.objectContaining({
            url: "/api/design-resume/assets/asset-1/content",
          }),
        }),
      }),
    );
  });

  it("accepts raw picture uploads up to 10 MB", async () => {
    const data = Buffer.alloc(10 * 1024 * 1024, 0);

    await uploadDesignResumePictureFile({
      fileName: "photo.webp",
      mimeType: "image/webp",
      data,
      baseRevision: 1,
    });

    expect(repo.insertDesignResumeAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        byteSize: 10 * 1024 * 1024,
        mimeType: "image/webp",
      }),
    );
    expect(repo.upsertDesignResumeDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        resumeJson: expect.objectContaining({
          picture: expect.objectContaining({
            url: "/api/design-resume/assets/asset-1/content",
          }),
        }),
      }),
    );
  });

  it("does not expose asset storage paths in hydrated responses", async () => {
    repo.getDesignResumeAssetById.mockResolvedValueOnce({
      id: "asset-1",
      documentId: "primary",
      kind: "picture",
      originalName: "photo.png",
      mimeType: "image/png",
      byteSize: 123,
      storagePath: "/tmp/job-ops-test/design-resume/assets/photo.png",
      createdAt: "2026-04-07T00:00:00.000Z",
      updatedAt: "2026-04-07T00:00:00.000Z",
    });
    fsMocks.readFile.mockResolvedValueOnce(Buffer.from("hello"));

    const { asset } = await readDesignResumeAssetContent("asset-1");

    expect(asset).not.toHaveProperty("storagePath");
    expect(asset.contentUrl).toBe("/api/design-resume/assets/asset-1/content");
  });

  it("can read asset content without tenant scoping for public preview fetches", async () => {
    repo.getDesignResumeAssetByIdAnyTenant.mockResolvedValueOnce({
      id: "asset-1",
      documentId: "primary",
      kind: "picture",
      originalName: "photo.png",
      mimeType: "image/png",
      byteSize: 123,
      storagePath: "/tmp/job-ops-test/design-resume/assets/photo.png",
      createdAt: "2026-04-07T00:00:00.000Z",
      updatedAt: "2026-04-07T00:00:00.000Z",
    });
    fsMocks.readFile.mockResolvedValueOnce(Buffer.from("hello"));

    const { asset } = await readDesignResumeAssetContent("asset-1", {
      bypassTenantScope: true,
    });

    expect(repo.getDesignResumeAssetByIdAnyTenant).toHaveBeenCalledWith(
      "asset-1",
    );
    expect(asset.contentUrl).toBe("/api/design-resume/assets/asset-1/content");
  });

  it("removes existing assets when re-importing from Reactive Resume", async () => {
    repo.listDesignResumeAssets
      .mockResolvedValueOnce([
        {
          id: "old-picture",
          documentId: "primary",
          kind: "picture",
          originalName: "old.png",
          mimeType: "image/png",
          byteSize: 123,
          storagePath: "/tmp/job-ops-test/design-resume/assets/old-picture.png",
          createdAt: "2026-04-07T00:00:00.000Z",
          updatedAt: "2026-04-07T00:00:00.000Z",
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "old-picture",
          documentId: "primary",
          kind: "picture",
          originalName: "old.png",
          mimeType: "image/png",
          byteSize: 123,
          storagePath: "/tmp/job-ops-test/design-resume/assets/old-picture.png",
          createdAt: "2026-04-07T00:00:00.000Z",
          updatedAt: "2026-04-07T00:00:00.000Z",
        },
      ])
      .mockResolvedValueOnce([]);

    await importDesignResumeFromReactiveResume();

    expect(repo.deleteDesignResumeAssetsForDocument).toHaveBeenCalledWith(
      "primary",
    );
    expect(fsMocks.unlink).toHaveBeenCalledWith(
      "/tmp/job-ops-test/design-resume/assets/old-picture.png",
    );
  });

  it("keeps the existing picture asset when removing it hits a revision conflict", async () => {
    const resumeJson = makeValidResumeJson({
      picture: {
        ...(buildDefaultReactiveResumeDocument().picture as Record<
          string,
          unknown
        >),
        url: "/api/design-resume/assets/asset-1/content",
      },
    });
    repo.getLatestDesignResumeDocument
      .mockResolvedValueOnce(
        makeDocumentRow({
          revision: 1,
          resumeJson,
        }),
      )
      .mockResolvedValueOnce(
        makeDocumentRow({
          revision: 2,
          resumeJson,
        }),
      );
    repo.findDesignResumeAssetForDocument.mockResolvedValueOnce({
      id: "asset-1",
      documentId: "primary",
      kind: "picture",
      originalName: "photo.png",
      mimeType: "image/png",
      byteSize: 123,
      storagePath: "/tmp/job-ops-test/design-resume/assets/asset-1.png",
      createdAt: "2026-04-07T00:00:00.000Z",
      updatedAt: "2026-04-07T00:00:00.000Z",
    });

    await expect(
      deleteDesignResumePicture({
        baseRevision: 1,
        document: resumeJson,
      }),
    ).rejects.toThrow("Resume Studio has changed. Refresh and try again.");

    expect(repo.deleteDesignResumeAsset).not.toHaveBeenCalled();
    expect(fsMocks.unlink).not.toHaveBeenCalledWith(
      "/tmp/job-ops-test/design-resume/assets/asset-1.png",
    );
  });
});
