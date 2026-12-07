import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, stopServer } from "./test-utils";

const nativeFetch = globalThis.fetch;

const AUTH_ENV = {
  BASIC_AUTH_USER: "admin",
  BASIC_AUTH_PASSWORD: "secret",
  JWT_SECRET: "an-explicit-jwt-secret-with-at-least-32-chars",
  JOBOPS_TEST_AUTH_BYPASS: "0",
};

function stateUrl(
  baseUrl: string,
  source: string,
  sourceJobId: string,
): string {
  return `${baseUrl}/api/watchlist/states/${encodeURIComponent(source)}/${encodeURIComponent(sourceJobId)}`;
}

function checksUrl(baseUrl: string): string {
  return `${baseUrl}/api/watchlist/checks`;
}

async function login(baseUrl: string, username: string, password: string) {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const body = await res.json();
  expect(res.status).toBe(200);
  return body.data.token as string;
}

function authHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

describe.sequential("Watchlist API routes", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await stopServer({ server, closeDb, tempDir });
  });

  describe("durable states", () => {
    beforeEach(async () => {
      ({ server, baseUrl, closeDb, tempDir } = await startServer());
    });

    it("loads watchlist sources from the career board catalog json", async () => {
      const res = await fetch(`${baseUrl}/api/watchlist/sources`);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data.catalogSources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "ashby:linear",
            sourceType: "ashby",
            careersUrl: "https://jobs.ashbyhq.com/linear",
          }),
          expect.objectContaining({
            id: "bamboohr:https://ashteadtechnology.bamboohr.com/careers",
            label: "Ashtead Technology",
            sourceType: "bamboohr",
            careersUrl: "https://ashteadtechnology.bamboohr.com/careers",
            cxsJobsUrl: null,
          }),
          expect.objectContaining({
            id: "autodesk-workday",
            label: "Autodesk",
            sourceType: "workday",
            careersUrl: "https://autodesk.wd1.myworkdayjobs.com/Ext",
            cxsJobsUrl:
              "https://autodesk.wd1.myworkdayjobs.com/wday/cxs/autodesk/Ext/jobs",
          }),
          expect.objectContaining({
            id: "pg-workday",
            label: "P&G",
            sourceType: "workday",
            careersUrl: "https://pg.wd5.myworkdayjobs.com/en-US/1000",
            cxsJobsUrl:
              "https://pg.wd5.myworkdayjobs.com/wday/cxs/pg/1000/jobs",
          }),
        ]),
      );
      expect(body.data.selectedSources).toEqual([]);
      expect(body.data.availableSourceTypes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: "ashby",
            label: "Ashby",
            supportsCustomSource: true,
          }),
          expect.objectContaining({
            sourceType: "workday",
            label: "Workday",
            supportsCustomSource: true,
            supportsBranding: true,
          }),
          expect.objectContaining({
            sourceType: "bamboohr",
            label: "BambooHR",
            supportsCustomSource: true,
            supportsBranding: true,
          }),
        ]),
      );
    });

    it("rejects equivalent Ashby aliases after normalization without replacing saved sources", async () => {
      const { ashbyWatchlistAdapter } = await import(
        "@server/watchlist/adapters/ashby"
      );
      vi.spyOn(
        ashbyWatchlistAdapter,
        "normalizeCustomSelection",
      ).mockResolvedValue({
        label: "Linear",
        careersUrl: "https://jobs.ashbyhq.com/linear",
      });
      const res = await nativeFetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-request-id": "ashby-alias-test",
        },
        body: JSON.stringify({
          selections: [
            {
              sourceType: "ashby",
              careersUrl: "https://jobs.ashbyhq.com/Linear",
            },
            { sourceType: "ashby", careersUrl: "https://linear.app/careers" },
          ],
        }),
      });
      expect(res.status).toBe(422);
      expect(res.headers.get("x-request-id")).toBe("ashby-alias-test");
      expect(await res.json()).toMatchObject({
        ok: false,
        error: { code: "UNPROCESSABLE_ENTITY" },
        meta: { requestId: "ashby-alias-test" },
      });
      const body = await nativeFetch(`${baseUrl}/api/watchlist/sources`).then(
        (response) => response.json(),
      );
      expect(body.data.selectedSources).toEqual([]);
    });

    it("reuses an unchanged custom Ashby source and validates an edited URL", async () => {
      const { ashbyWatchlistAdapter } = await import(
        "@server/watchlist/adapters/ashby"
      );
      const ashby = {
        sourceType: "ashby",
        careersUrl: "https://jobs.ashbyhq.com/linear",
      };
      const normalize = vi
        .spyOn(ashbyWatchlistAdapter, "normalizeCustomSelection")
        .mockResolvedValue({
          careersUrl: ashby.careersUrl,
          label: "My Linear",
        });
      const save = (selections: Array<typeof ashby & { label?: string }>) =>
        nativeFetch(`${baseUrl}/api/watchlist/sources`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ selections }),
        });

      expect((await save([{ ...ashby, label: "My Linear" }])).status).toBe(200);
      expect(normalize).toHaveBeenCalledOnce();
      normalize.mockClear().mockRejectedValue(new Error("Feed unavailable"));

      const workday = {
        sourceType: "workday",
        careersUrl: "https://example.wd1.myworkdayjobs.com/External",
      };
      const saved = await save([
        workday,
        { ...ashby, label: ashby.careersUrl },
      ]);
      expect(saved.status).toBe(200);
      expect(normalize).not.toHaveBeenCalled();
      const expectedSources = [
        expect.objectContaining({ ...workday, sortOrder: 0 }),
        expect.objectContaining({ ...ashby, label: "My Linear", sortOrder: 1 }),
      ];
      expect((await saved.json()).data.selectedSources).toEqual(
        expectedSources,
      );

      const editedUrl = "https://jobs.ashbyhq.com/notion";
      const edited = await save([{ ...ashby, careersUrl: editedUrl }, workday]);
      expect(edited.status).toBe(422);
      expect(normalize).toHaveBeenCalledExactlyOnceWith({
        label: undefined,
        careersUrl: editedUrl,
      });

      normalize.mockClear().mockResolvedValue({
        careersUrl: ashby.careersUrl,
        label: "Linear",
      });
      const alias = "https://linear.app/careers";
      const duplicate = await save([ashby, { ...ashby, careersUrl: alias }]);
      expect(duplicate.status).toBe(422);
      expect(normalize).toHaveBeenCalledExactlyOnceWith({
        label: undefined,
        careersUrl: alias,
      });
      const current = await nativeFetch(`${baseUrl}/api/watchlist/sources`);
      expect((await current.json()).data.selectedSources).toEqual(
        expectedSources,
      );
    });

    it("stores only the user's selected watchlist sources", async () => {
      const firstRes = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selections: [
            {
              catalogSourceId: "autodesk-workday",
              sourceType: "workday",
              careersUrl: "https://autodesk.wd1.myworkdayjobs.com/Ext",
            },
            {
              sourceType: "workday",
              careersUrl: "https://example.wd1.myworkdayjobs.com/en-US/careers",
              label: "https://example.wd1.myworkdayjobs.com/en-US/careers",
            },
          ],
        }),
      });
      const firstBody = await firstRes.json();

      expect(firstRes.status).toBe(200);
      expect(firstBody.ok).toBe(true);
      expect(firstBody.data.selectedSources).toEqual([
        expect.objectContaining({
          catalogSourceId: "autodesk-workday",
          label: "Autodesk",
          careersUrl: "https://autodesk.wd1.myworkdayjobs.com/Ext",
          sourceType: "workday",
          isCustom: false,
          sortOrder: 0,
        }),
        expect.objectContaining({
          catalogSourceId: null,
          label: "Example",
          careersUrl: "https://example.wd1.myworkdayjobs.com/en-US/careers",
          sourceType: "workday",
          isCustom: true,
          sortOrder: 1,
        }),
      ]);

      const secondBody = await fetch(`${baseUrl}/api/watchlist/sources`).then(
        (res) => res.json(),
      );
      expect(secondBody.data.selectedSources).toHaveLength(2);
      expect(secondBody.data.selectedSources[1]).toEqual(
        expect.objectContaining({
          label: "Example",
          careersUrl: "https://example.wd1.myworkdayjobs.com/en-US/careers",
        }),
      );
    });

    it("creates investigator dossiers by default when saving sources", async () => {
      const saveRes = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selections: [
            {
              catalogSourceId: "autodesk-workday",
              sourceType: "workday",
              careersUrl: "https://autodesk.wd1.myworkdayjobs.com/Ext",
              label: "Autodesk",
            },
          ],
        }),
      });
      expect(saveRes.status).toBe(200);

      const dossiersBody = await fetch(
        `${baseUrl}/api/investigator/dossiers`,
      ).then((r) => r.json());
      expect(dossiersBody.ok).toBe(true);
      expect(dossiersBody.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            companyName: "Autodesk",
            status: "watchlist",
          }),
        ]),
      );
    });

    it("skips dossier creation when createDossiers is false", async () => {
      const saveRes = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selections: [
            {
              catalogSourceId: "autodesk-workday",
              sourceType: "workday",
              careersUrl: "https://autodesk.wd1.myworkdayjobs.com/Ext",
              label: "Autodesk",
            },
          ],
          createDossiers: false,
        }),
      });
      expect(saveRes.status).toBe(200);

      const dossiersBody = await fetch(
        `${baseUrl}/api/investigator/dossiers`,
      ).then((r) => r.json());
      expect(dossiersBody.ok).toBe(true);
      expect(dossiersBody.data).toEqual([]);
    });

    it("accepts up to 50 watchlist sources", async () => {
      const selections = Array.from({ length: 50 }, (_, index) => ({
        sourceType: "workday",
        careersUrl: `https://company${index}.wd1.myworkdayjobs.com/External`,
      }));

      const acceptedRes = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selections }),
      });
      const acceptedBody = await acceptedRes.json();

      expect(acceptedRes.status).toBe(200);
      expect(acceptedBody.data.selectedSources).toHaveLength(50);

      const rejectedRes = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selections: [
            ...selections,
            {
              sourceType: "workday",
              careersUrl: "https://company50.wd1.myworkdayjobs.com/External",
            },
          ],
        }),
      });

      expect(rejectedRes.status).toBe(400);
    });

    it("caps oversized source-branding responses", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          new Response(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), {
            status: 200,
            headers: {
              "content-type": "image/png",
              "content-length": "1000001",
            },
          }),
        ),
      );

      const res = await nativeFetch(
        `${baseUrl}/api/watchlist/source-branding`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-request-id": "watchlist-branding-size-cap",
          },
          body: JSON.stringify({
            sourceType: "workday",
            careersUrl: "https://autodesk.wd1.myworkdayjobs.com/Ext",
          }),
        },
      );
      const body = await res.json();

      expect(res.status).toBe(502);
      expect(body).toMatchObject({
        ok: false,
        error: {
          code: "UPSTREAM_ERROR",
          message: "Workday company logo exceeded size limit",
          details: {
            maxBytes: 1_000_000,
          },
        },
        meta: {
          requestId: "watchlist-branding-size-cap",
        },
      });
    });

    it("derives a custom label from Workday tenant slugs when the site slug is generic", async () => {
      const res = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selections: [
            {
              sourceType: "workday",
              careersUrl: "https://pg.wd5.myworkdayjobs.com/en-US/1000",
              label: "https://pg.wd5.myworkdayjobs.com/en-US/1000",
            },
          ],
        }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data.selectedSources).toEqual([
        expect.objectContaining({
          label: "PG",
          careersUrl: "https://pg.wd5.myworkdayjobs.com/en-US/1000",
          sourceType: "workday",
          isCustom: true,
        }),
      ]);
    });

    it("stores custom Workday URLs in canonical form", async () => {
      const res = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selections: [
            {
              sourceType: "workday",
              careersUrl: "https://pg.wd5.myworkdayjobs.com/en-us/1000/",
              label: "https://pg.wd5.myworkdayjobs.com/en-us/1000/",
            },
          ],
        }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data.selectedSources).toEqual([
        expect.objectContaining({
          label: "PG",
          careersUrl: "https://pg.wd5.myworkdayjobs.com/en-us/1000",
          sourceType: "workday",
          isCustom: true,
        }),
      ]);
    });

    it("stores custom BambooHR URLs in canonical form", async () => {
      const res = await fetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selections: [
            {
              sourceType: "bamboohr",
              careersUrl:
                "https://ashteadtechnology.bamboohr.com/careers/134/detail",
              label:
                "https://ashteadtechnology.bamboohr.com/careers/134/detail",
            },
          ],
        }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data.selectedSources).toEqual([
        expect.objectContaining({
          label: "Ashteadtechnology",
          careersUrl: "https://ashteadtechnology.bamboohr.com/careers",
          sourceType: "bamboohr",
          cxsJobsUrl: null,
          isCustom: true,
        }),
      ]);
    });

    it("upserts ignored states and removes them on unignore", async () => {
      const source = "workday:autodesk";
      const sourceJobId = "26WD97952";

      const firstRes = await fetch(stateUrl(baseUrl, source, sourceJobId), {
        method: "PUT",
      });
      const firstBody = await firstRes.json();
      expect(firstRes.status).toBe(200);
      expect(firstBody.ok).toBe(true);
      expect(firstBody.data.state).toMatchObject({
        source,
        sourceJobId,
        state: "ignored",
      });

      const secondRes = await fetch(stateUrl(baseUrl, source, sourceJobId), {
        method: "PUT",
      });
      expect(secondRes.status).toBe(200);

      const listBody = await fetch(`${baseUrl}/api/watchlist/states`).then(
        (res) => res.json(),
      );
      expect(listBody.ok).toBe(true);
      expect(listBody.data.states).toHaveLength(1);
      expect(listBody.data.states[0]).toMatchObject({
        source,
        sourceJobId,
        state: "ignored",
      });

      const deleteRes = await fetch(stateUrl(baseUrl, source, sourceJobId), {
        method: "DELETE",
      });
      const deleteBody = await deleteRes.json();
      expect(deleteRes.status).toBe(200);
      expect(deleteBody).toMatchObject({ ok: true, data: { cleared: true } });

      const emptyBody = await fetch(`${baseUrl}/api/watchlist/states`).then(
        (res) => res.json(),
      );
      expect(emptyBody.data.states).toEqual([]);
    });

    it("records per-user watchlist checks and returns new-since-last-check deltas", async () => {
      const firstRes = await fetch(checksUrl(baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checks: [
            {
              source: "workday:autodesk",
              sourceJobIds: ["26WD97952", "IGNORED1"],
            },
          ],
        }),
      });
      const firstBody = await firstRes.json();

      expect(firstRes.status).toBe(200);
      expect(firstBody.ok).toBe(true);
      expect(firstBody.data.previousLastCheckedAt).toBe(null);
      expect(firstBody.data.jobs).toEqual([
        expect.objectContaining({
          source: "workday:autodesk",
          sourceJobId: "26WD97952",
          isNewSinceLastCheck: false,
        }),
        expect.objectContaining({
          source: "workday:autodesk",
          sourceJobId: "IGNORED1",
          isNewSinceLastCheck: false,
        }),
      ]);

      const secondRes = await fetch(checksUrl(baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checks: [
            {
              source: "workday:autodesk",
              sourceJobIds: ["26WD97952", "BRANDNEW2"],
            },
          ],
        }),
      });
      const secondBody = await secondRes.json();

      expect(secondRes.status).toBe(200);
      expect(secondBody.ok).toBe(true);
      expect(secondBody.data.previousLastCheckedAt).toBeTruthy();
      expect(secondBody.data.jobs).toEqual([
        expect.objectContaining({
          source: "workday:autodesk",
          sourceJobId: "26WD97952",
          isNewSinceLastCheck: false,
        }),
        expect.objectContaining({
          source: "workday:autodesk",
          sourceJobId: "BRANDNEW2",
          isNewSinceLastCheck: true,
        }),
      ]);
    });
  });

  describe("user scoping", () => {
    beforeEach(async () => {
      ({ server, baseUrl, closeDb, tempDir } = await startServer({
        env: AUTH_ENV,
      }));
    });

    it("does not reuse custom Ashby selections from another user or tenant", async () => {
      const { db, schema } = await import("@server/db");
      const { ashbyWatchlistAdapter } = await import(
        "@server/watchlist/adapters/ashby"
      );
      const token = await login(baseUrl, "admin", "secret");
      const headers = authHeaders(token);
      const currentUser = await nativeFetch(`${baseUrl}/api/auth/me`, {
        headers,
      });
      expect(currentUser.status).toBe(200);
      const { id: userId, workspaceId } = (await currentUser.json()).data.user;
      const tenantId = "tenant-alt";
      await db.insert(schema.tenants).values({
        id: tenantId,
        slug: tenantId,
        name: "Other workspace",
      });
      const ashby = {
        sourceType: "ashby",
        careersUrl: "https://jobs.ashbyhq.com/linear",
      };
      const savedSource = { ...ashby, isCustom: true, label: "Other Linear" };
      await db.insert(schema.watchlistSelectedSources).values([
        {
          ...savedSource,
          id: "same-tenant",
          tenantId: workspaceId,
          userId: "another-user",
        },
        { ...savedSource, id: "same-user", tenantId, userId },
      ]);
      const normalize = vi
        .spyOn(ashbyWatchlistAdapter, "normalizeCustomSelection")
        .mockRejectedValue(new Error("Feed unavailable"));

      const res = await nativeFetch(`${baseUrl}/api/watchlist/sources`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ selections: [ashby] }),
      });
      expect(res.status).toBe(422);
      expect(normalize).toHaveBeenCalledExactlyOnceWith({
        label: undefined,
        careersUrl: ashby.careersUrl,
      });
    });

    it("returns only the active user's state rows within the same tenant", async () => {
      const adminToken = await login(baseUrl, "admin", "secret");

      const createAdamRes = await fetch(`${baseUrl}/api/workspaces/users`, {
        method: "POST",
        headers: authHeaders(adminToken),
        body: JSON.stringify({
          username: "adam",
          displayName: "Adam",
          password: "adam-secret",
        }),
      });
      expect(createAdamRes.status).toBe(201);

      const adamToken = await login(baseUrl, "adam", "adam-secret");
      const source = "workday:autodesk";
      const sourceJobId = "26WD97952";

      const ignoreRes = await fetch(stateUrl(baseUrl, source, sourceJobId), {
        method: "PUT",
        headers: authHeaders(adminToken),
      });
      expect(ignoreRes.status).toBe(200);

      const adamBody = await fetch(`${baseUrl}/api/watchlist/states`, {
        headers: { Authorization: `Bearer ${adamToken}` },
      }).then((res) => res.json());
      expect(adamBody.ok).toBe(true);
      expect(adamBody.data.states).toEqual([]);

      const adminBody = await fetch(`${baseUrl}/api/watchlist/states`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      }).then((res) => res.json());
      expect(adminBody.data.states).toHaveLength(1);
      expect(adminBody.data.states[0]).toMatchObject({
        source,
        sourceJobId,
        state: "ignored",
      });
    });

    it("tracks watchlist checks per user within the same tenant", async () => {
      const adminToken = await login(baseUrl, "admin", "secret");

      const createAdamRes = await fetch(`${baseUrl}/api/workspaces/users`, {
        method: "POST",
        headers: authHeaders(adminToken),
        body: JSON.stringify({
          username: "adam",
          displayName: "Adam",
          password: "adam-secret",
        }),
      });
      expect(createAdamRes.status).toBe(201);

      const adamToken = await login(baseUrl, "adam", "adam-secret");

      const adminFirstBody = await fetch(checksUrl(baseUrl), {
        method: "POST",
        headers: authHeaders(adminToken),
        body: JSON.stringify({
          checks: [{ source: "workday:autodesk", sourceJobIds: ["26WD97952"] }],
        }),
      }).then((res) => res.json());
      expect(adminFirstBody.data.previousLastCheckedAt).toBe(null);

      const adamFirstBody = await fetch(checksUrl(baseUrl), {
        method: "POST",
        headers: authHeaders(adamToken),
        body: JSON.stringify({
          checks: [{ source: "workday:autodesk", sourceJobIds: ["26WD97952"] }],
        }),
      }).then((res) => res.json());
      expect(adamFirstBody.data.previousLastCheckedAt).toBe(null);

      const adminSecondBody = await fetch(checksUrl(baseUrl), {
        method: "POST",
        headers: authHeaders(adminToken),
        body: JSON.stringify({
          checks: [{ source: "workday:autodesk", sourceJobIds: ["BRANDNEW2"] }],
        }),
      }).then((res) => res.json());
      expect(adminSecondBody.data.jobs).toEqual([
        expect.objectContaining({
          sourceJobId: "BRANDNEW2",
          isNewSinceLastCheck: true,
        }),
      ]);

      const adamSecondBody = await fetch(checksUrl(baseUrl), {
        method: "POST",
        headers: authHeaders(adamToken),
        body: JSON.stringify({
          checks: [{ source: "workday:autodesk", sourceJobIds: ["BRANDNEW2"] }],
        }),
      }).then((res) => res.json());
      expect(adamSecondBody.data.jobs).toEqual([
        expect.objectContaining({
          sourceJobId: "BRANDNEW2",
          isNewSinceLastCheck: true,
        }),
      ]);
    });
  });
});
