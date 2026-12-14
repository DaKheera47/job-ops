import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, stopServer } from "./test-utils";

describe.sequential("Jobs API routes", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    ({ server, baseUrl, closeDb, tempDir } = await startServer());
  });

  afterEach(async () => {
    await stopServer({ server, closeDb, tempDir });
  });

  it("lists jobs and supports status filtering", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Test Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/1",
      jobDescription: "Test description",
    });

    const listRes = await fetch(`${baseUrl}/api/jobs`);
    const listBody = await listRes.json();
    expect(listBody.ok).toBe(true);
    expect(listBody.data.total).toBe(1);
    expect(listBody.data.jobs[0].id).toBe(job.id);
    expect(typeof listBody.data.revision).toBe("string");

    const filteredRes = await fetch(`${baseUrl}/api/jobs?status=skipped`);
    const filteredBody = await filteredRes.json();
    expect(filteredBody.data.total).toBe(0);
    expect(typeof filteredBody.data.revision).toBe("string");
  });

  it("deletes a job, its dependent records, and owned files without trusting pdfPath", async () => {
    const { db, schema } = await import("@server/db");
    const { createJob, getJobById, updateJob, createJobNote } = await import(
      "@server/repositories/jobs"
    );
    const { getTenantJobPdfPath } = await import(
      "@server/services/pdf-storage"
    );
    const job = await createJob({
      source: "manual",
      title: "Delete this role",
      employer: "Acme",
      jobUrl: "https://example.com/job/delete",
    });
    const otherJob = await createJob({
      source: "manual",
      title: "Keep this role",
      employer: "Acme",
      jobUrl: "https://example.com/job/keep",
    });
    const pdfPath = getTenantJobPdfPath(job.id);
    const unrelatedPath = join(tempDir, "unrelated.pdf");
    await mkdir(dirname(pdfPath), { recursive: true });
    await writeFile(pdfPath, "%PDF-owned");
    await writeFile(unrelatedPath, "%PDF-unrelated");
    await updateJob(job.id, { pdfPath: unrelatedPath });
    await createJobNote({ jobId: job.id, title: "Note", content: "Private" });
    db.insert(schema.stageEvents)
      .values({
        id: "delete-stage",
        applicationId: job.id,
        title: "Applied",
        toStage: "applied",
        occurredAt: Date.now(),
      })
      .run();
    db.insert(schema.tasks)
      .values({
        id: "delete-task",
        applicationId: job.id,
        type: "follow_up",
        title: "Follow up",
      })
      .run();
    db.insert(schema.interviews)
      .values({
        id: "delete-interview",
        applicationId: job.id,
        type: "technical",
        scheduledAt: Date.now(),
      })
      .run();
    db.insert(schema.jobChatThreads)
      .values({ id: "delete-thread", jobId: job.id })
      .run();
    db.insert(schema.jobChatMessages)
      .values({
        id: "delete-message",
        threadId: "delete-thread",
        jobId: job.id,
        role: "user",
        content: "Private chat",
        status: "complete",
      })
      .run();
    db.insert(schema.jobChatRuns)
      .values({
        id: "delete-run",
        threadId: "delete-thread",
        jobId: job.id,
        status: "completed",
        startedAt: Date.now(),
      })
      .run();
    db.insert(schema.tracerLinks)
      .values({
        id: "delete-tracer",
        token: "delete-tracer-token",
        jobId: job.id,
        sourcePath: "basics.url",
        sourceLabel: "Portfolio",
        destinationUrl: "https://example.com",
        destinationUrlHash: "delete-hash",
      })
      .run();
    db.insert(schema.tracerClickEvents)
      .values({
        id: "delete-click",
        tracerLinkId: "delete-tracer",
        clickedAt: Date.now(),
      })
      .run();
    db.insert(schema.postApplicationMessages)
      .values({
        id: "keep-email",
        provider: "gmail",
        externalMessageId: "keep-external-email",
        receivedAt: Date.now(),
        matchedJobId: job.id,
      })
      .run();

    const uploadRes = await fetch(`${baseUrl}/api/jobs/${job.id}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "note.txt",
        mediaType: "text/plain",
        dataBase64: Buffer.from("Private attachment").toString("base64"),
      }),
    });
    expect(uploadRes.status).toBe(201);
    const { data: document } = await uploadRes.json();
    const { getJobDocumentForJob } = await import(
      "@server/repositories/job-documents"
    );
    const storedDocument = await getJobDocumentForJob(job.id, document.id);
    expect(storedDocument).not.toBeNull();
    const res = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: "DELETE",
      headers: { "x-request-id": "delete-job-request" },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      data: null,
      meta: { requestId: "delete-job-request" },
    });
    expect(res.headers.get("x-request-id")).toBe("delete-job-request");
    expect(await getJobById(job.id)).toBeNull();
    expect(await getJobById(otherJob.id)).not.toBeNull();
    for (const table of [
      schema.stageEvents,
      schema.tasks,
      schema.interviews,
      schema.jobNotes,
      schema.jobDocuments,
      schema.jobChatThreads,
      schema.jobChatMessages,
      schema.jobChatRuns,
      schema.tracerLinks,
      schema.tracerClickEvents,
    ]) {
      expect(db.select({ id: table.id }).from(table).all()).toEqual([]);
    }
    expect(
      db.select().from(schema.postApplicationMessages).get()?.matchedJobId,
    ).toBeNull();
    await expect(readFile(pdfPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(storedDocument?.storagePath ?? ""),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(unrelatedPath, "utf8")).toBe("%PDF-unrelated");
    expect(
      (await fetch(`${baseUrl}/api/jobs/${job.id}`, { method: "DELETE" }))
        .status,
    ).toBe(404);
  });

  it("blocks deletion while processing, regenerating a PDF, or running Ghostwriter", async () => {
    const { db, schema } = await import("@server/db");
    const { createJob, updateJob, getJobById } = await import(
      "@server/repositories/jobs"
    );
    const job = await createJob({
      source: "manual",
      title: "Busy role",
      employer: "Acme",
      jobUrl: "https://example.com/job/busy-delete",
    });
    for (const update of [
      { status: "processing" as const },
      { status: "ready" as const, pdfRegenerating: true },
    ]) {
      await updateJob(job.id, update);
      const res = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
        method: "DELETE",
      });
      expect(res.status).toBe(409);
      expect((await res.json()).error.code).toBe("CONFLICT");
      expect(await getJobById(job.id)).not.toBeNull();
    }
    await updateJob(job.id, { pdfRegenerating: false });
    db.insert(schema.jobChatThreads)
      .values({ id: "busy-thread", jobId: job.id })
      .run();
    db.insert(schema.jobChatRuns)
      .values({
        id: "busy-run",
        threadId: "busy-thread",
        jobId: job.id,
        status: "running",
        startedAt: Date.now(),
      })
      .run();
    const res = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("CONFLICT");
    expect(await getJobById(job.id)).not.toBeNull();
  });

  it("returns not found when deleting an absent job", async () => {
    const res = await fetch(`${baseUrl}/api/jobs/not-a-job`, {
      method: "DELETE",
    });
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("NOT_FOUND");
  });

  it("supports lightweight and full jobs list views", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    await createJob({
      source: "manual",
      title: "List View Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/list-view",
      jobDescription: "Heavy description that should not be in list mode",
    });

    const listRes = await fetch(`${baseUrl}/api/jobs?view=list`);
    const listBody = await listRes.json();
    expect(listRes.status).toBe(200);
    expect(listBody.ok).toBe(true);
    expect(typeof listBody.meta.requestId).toBe("string");
    expect(listBody.data.jobs[0].id).toBeTruthy();
    expect(listBody.data.jobs[0].title).toBe("List View Role");
    expect(listBody.data.jobs[0]).not.toHaveProperty("jobDescription");
    expect(listBody.data.jobs[0]).not.toHaveProperty("appliedDuplicateMatch");
    expect(typeof listBody.data.revision).toBe("string");

    const fullRes = await fetch(`${baseUrl}/api/jobs?view=full`);
    const fullBody = await fullRes.json();
    expect(fullRes.status).toBe(200);
    expect(fullBody.ok).toBe(true);
    expect(fullBody.data.jobs[0].title).toBe("List View Role");
    expect(fullBody.data.jobs[0]).toHaveProperty("jobDescription");
    expect(fullBody.data.jobs[0]).not.toHaveProperty("appliedDuplicateMatch");
    expect(typeof fullBody.data.revision).toBe("string");

    const defaultRes = await fetch(`${baseUrl}/api/jobs`);
    const defaultBody = await defaultRes.json();
    expect(defaultRes.status).toBe(200);
    expect(defaultBody.ok).toBe(true);
    expect(defaultBody.data.jobs[0]).not.toHaveProperty("jobDescription");
    expect(defaultBody.data.jobs[0]).not.toHaveProperty(
      "appliedDuplicateMatch",
    );
    expect(typeof defaultBody.data.revision).toBe("string");
  });

  it("keeps the jobs list response contract unchanged in benchmark mode", async () => {
    await stopServer({ server, closeDb, tempDir });
    ({ server, baseUrl, closeDb, tempDir } = await startServer({
      env: { BENCHMARK_JOBS_TIMING: "1" },
    }));

    const { createJob } = await import("@server/repositories/jobs");
    await createJob({
      source: "manual",
      title: "Bench Mode Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/bench-mode",
      jobDescription: "Bench mode description",
    });

    const res = await fetch(`${baseUrl}/api/jobs?view=list`);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data).toHaveProperty("jobs");
    expect(body.data).toHaveProperty("total");
    expect(body.data).toHaveProperty("byStatus");
    expect(body.data).toHaveProperty("revision");
    expect(body.data).not.toHaveProperty("totalMs");
    expect(body.data).not.toHaveProperty("internalRouteMs");
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("emits the benchmark log only when benchmark mode is enabled", async () => {
    const { logger } = await import("@infra/logger");
    const infoSpy = vi.spyOn(logger, "info");
    const { createJob } = await import("@server/repositories/jobs");

    await createJob({
      source: "manual",
      title: "No Benchmark Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/no-benchmark-log",
      jobDescription: "No benchmark log description",
    });

    await fetch(`${baseUrl}/api/jobs?view=list`);

    expect(
      infoSpy.mock.calls.filter(
        ([message]) => message === "Jobs list benchmark",
      ),
    ).toHaveLength(0);

    infoSpy.mockClear();
    infoSpy.mockRestore();

    await stopServer({ server, closeDb, tempDir });
    ({ server, baseUrl, closeDb, tempDir } = await startServer({
      env: { BENCHMARK_JOBS_TIMING: "1" },
    }));

    const { logger: enabledLogger } = await import("@infra/logger");
    const enabledInfoSpy = vi.spyOn(enabledLogger, "info");
    const enabledRepo = await import("@server/repositories/jobs");
    await enabledRepo.createJob({
      source: "manual",
      title: "Benchmark Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/benchmark-log",
      jobDescription: "Benchmark log description",
    });

    await fetch(`${baseUrl}/api/jobs?view=list`);

    const benchmarkCalls = enabledInfoSpy.mock.calls.filter(
      ([message]) => message === "Jobs list benchmark",
    );

    expect(benchmarkCalls).toHaveLength(1);
    expect(benchmarkCalls[0]?.[1]).toMatchObject({
      route: "GET /api/jobs",
      view: "list",
      duplicateMatchingEnabled: false,
      returnedCount: 1,
      candidateCount: 0,
    });

    enabledInfoSpy.mockRestore();
  });

  it("omits applied duplicate match metadata from list responses and keeps it in detail responses", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");
    const appliedJob = await createJob({
      source: "manual",
      title: "Backend Engineer",
      employer: "Acme Ltd",
      jobUrl: "https://example.com/job/applied-original",
      jobDescription: "Original description",
    });
    const repostedJob = await createJob({
      source: "manual",
      title: "Backend Engineer",
      employer: "Acme Limited",
      jobUrl: "https://example.com/job/reposted",
      jobDescription: "Reposted description",
    });
    const repostedDiscoveredAtMs = Date.parse(repostedJob.discoveredAt);
    const appliedAt = new Date(
      Number.isFinite(repostedDiscoveredAtMs)
        ? repostedDiscoveredAtMs - 24 * 60 * 60 * 1000
        : Date.now() - 24 * 60 * 60 * 1000,
    ).toISOString();

    await updateJob(appliedJob.id, {
      status: "applied",
      appliedAt,
    });
    await updateJob(repostedJob.id, { status: "ready" });

    const listRes = await fetch(`${baseUrl}/api/jobs?view=list`);
    const listBody = await listRes.json();
    const repostedListItem = listBody.data.jobs.find(
      (job: { id: string }) => job.id === repostedJob.id,
    );
    const appliedListItem = listBody.data.jobs.find(
      (job: { id: string }) => job.id === appliedJob.id,
    );

    expect(listRes.status).toBe(200);
    expect(repostedListItem).not.toHaveProperty("appliedDuplicateMatch");
    expect(appliedListItem).not.toHaveProperty("appliedDuplicateMatch");

    const detailRes = await fetch(`${baseUrl}/api/jobs/${repostedJob.id}`);
    const detailBody = await detailRes.json();

    expect(detailRes.status).toBe(200);
    expect(detailBody.ok).toBe(true);
    expect(detailBody.data).toHaveProperty("appliedDuplicateMatch");
    expect(detailBody.data.appliedDuplicateMatch?.jobId).toBe(appliedJob.id);
    expect(detailBody.data.appliedDuplicateMatch?.score).toBe(100);
  });

  it("skips applied duplicate candidate fetching when the list only contains historical jobs", async () => {
    const jobsRepo = await import("@server/repositories/jobs");
    const candidateSpy = vi.spyOn(
      jobsRepo,
      "getAppliedDuplicateMatchCandidates",
    );
    const { createJob, updateJob } = jobsRepo;
    const appliedJob = await createJob({
      source: "manual",
      title: "Applied Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/applied-only",
      jobDescription: "Applied description",
    });
    const inProgressJob = await createJob({
      source: "manual",
      title: "In Progress Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/in-progress-only",
      jobDescription: "In progress description",
    });

    await updateJob(appliedJob.id, {
      status: "applied",
      appliedAt: "2026-04-01T10:00:00.000Z",
    });
    await updateJob(inProgressJob.id, {
      status: "in_progress",
      appliedAt: "2026-04-02T10:00:00.000Z",
    });

    const listRes = await fetch(
      `${baseUrl}/api/jobs?view=list&status=applied,in_progress`,
    );
    const listBody = await listRes.json();

    expect(listRes.status).toBe(200);
    expect(listBody.ok).toBe(true);
    expect(candidateSpy).not.toHaveBeenCalled();
    expect(listBody.data.jobs).toHaveLength(2);
    expect(
      listBody.data.jobs.every(
        (job: { appliedDuplicateMatch?: unknown }) =>
          !Object.hasOwn(job, "appliedDuplicateMatch"),
      ),
    ).toBe(true);

    candidateSpy.mockRestore();
  });

  it("returns jobs revision and supports status filtering", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");
    const readyJob = await createJob({
      source: "manual",
      title: "Ready Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/revision-ready",
      jobDescription: "Ready description",
    });
    const appliedJob = await createJob({
      source: "manual",
      title: "Applied Role",
      employer: "Beta",
      jobUrl: "https://example.com/job/revision-applied",
      jobDescription: "Applied description",
    });
    await updateJob(readyJob.id, { status: "ready" });
    await updateJob(appliedJob.id, { status: "applied" });

    const allRes = await fetch(`${baseUrl}/api/jobs/revision`);
    const allBody = await allRes.json();

    expect(allRes.status).toBe(200);
    expect(allBody.ok).toBe(true);
    expect(typeof allBody.meta.requestId).toBe("string");
    expect(typeof allBody.data.revision).toBe("string");
    expect(allBody.data.total).toBe(2);
    expect(allBody.data.latestUpdatedAt).toBeTruthy();
    expect(allBody.data.statusFilter).toBeNull();

    const filteredRes = await fetch(
      `${baseUrl}/api/jobs/revision?status=applied,ready`,
    );
    const filteredBody = await filteredRes.json();

    expect(filteredRes.status).toBe(200);
    expect(filteredBody.ok).toBe(true);
    expect(filteredBody.data.total).toBe(2);
    expect(filteredBody.data.statusFilter).toBe("applied,ready");
    expect(typeof filteredBody.data.revision).toBe("string");
  });

  it("rejects invalid jobs list view query", async () => {
    const res = await fetch(`${baseUrl}/api/jobs?view=compact`);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("INVALID_REQUEST");
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("returns 404 for missing jobs", async () => {
    const res = await fetch(`${baseUrl}/api/jobs/missing-id`);
    expect(res.status).toBe(404);
  });

  describe("job notes", () => {
    it("creates, lists, updates, and deletes notes for a job", async () => {
      const { createJob } = await import("@server/repositories/jobs");
      const job = await createJob({
        source: "manual",
        title: "Notes Role",
        employer: "Acme",
        jobUrl: "https://example.com/job/notes-flow",
        jobDescription: "Test description",
      });

      const createRes = await fetch(`${baseUrl}/api/jobs/${job.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Why this company",
          content: "Strong mission, team, and growth opportunities.",
        }),
      });
      const createBody = await createRes.json();

      expect(createRes.status).toBe(201);
      expect(createBody.ok).toBe(true);
      expect(createBody.data.title).toBe("Why this company");
      expect(createBody.data.content).toBe(
        "Strong mission, team, and growth opportunities.",
      );
      expect(createBody.data.jobId).toBe(job.id);
      expect(createBody.data.createdAt).toBeTruthy();
      expect(createBody.data.updatedAt).toBeTruthy();
      expect(typeof createBody.meta.requestId).toBe("string");
      expect(createRes.headers.get("x-request-id")).toBe(
        createBody.meta.requestId,
      );

      const listRes = await fetch(`${baseUrl}/api/jobs/${job.id}/notes`);
      const listBody = await listRes.json();

      expect(listRes.status).toBe(200);
      expect(listBody.ok).toBe(true);
      expect(Array.isArray(listBody.data)).toBe(true);
      expect(listBody.data).toHaveLength(1);
      expect(listBody.data[0].id).toBe(createBody.data.id);
      expect(listBody.data[0].title).toBe("Why this company");
      expect(typeof listBody.meta.requestId).toBe("string");

      const updateRes = await fetch(
        `${baseUrl}/api/jobs/${job.id}/notes/${createBody.data.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Recruiter contact",
            content: "Jamie Lee at Acme. Follow up next week.",
          }),
        },
      );
      const updateBody = await updateRes.json();

      expect(updateRes.status).toBe(200);
      expect(updateBody.ok).toBe(true);
      expect(updateBody.data.title).toBe("Recruiter contact");
      expect(updateBody.data.content).toBe(
        "Jamie Lee at Acme. Follow up next week.",
      );
      expect(updateBody.data.updatedAt).toBeTruthy();
      expect(typeof updateBody.meta.requestId).toBe("string");

      const deleteRes = await fetch(
        `${baseUrl}/api/jobs/${job.id}/notes/${createBody.data.id}`,
        {
          method: "DELETE",
        },
      );
      const deleteBody = await deleteRes.json();

      expect(deleteRes.status).toBe(200);
      expect(deleteBody.ok).toBe(true);
      expect(deleteBody.data).toBeNull();
      expect(typeof deleteBody.meta.requestId).toBe("string");

      const emptyRes = await fetch(`${baseUrl}/api/jobs/${job.id}/notes`);
      const emptyBody = await emptyRes.json();
      expect(emptyRes.status).toBe(200);
      expect(emptyBody.ok).toBe(true);
      expect(emptyBody.data).toHaveLength(0);
    });

    it("validates note payloads", async () => {
      const { createJob } = await import("@server/repositories/jobs");
      const job = await createJob({
        source: "manual",
        title: "Validation Role",
        employer: "Acme",
        jobUrl: "https://example.com/job/notes-validation",
        jobDescription: "Test description",
      });

      const invalidCreateRes = await fetch(
        `${baseUrl}/api/jobs/${job.id}/notes`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "   ",
            content: "x".repeat(20001),
          }),
        },
      );
      const invalidCreateBody = await invalidCreateRes.json();

      expect(invalidCreateRes.status).toBe(400);
      expect(invalidCreateBody.ok).toBe(false);
      expect(invalidCreateBody.error.code).toBe("INVALID_REQUEST");
      expect(typeof invalidCreateBody.meta.requestId).toBe("string");

      const createRes = await fetch(`${baseUrl}/api/jobs/${job.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Interview prep",
          content: "Focus on systems design and behavioral stories.",
        }),
      });
      const createBody = await createRes.json();

      expect(createRes.status).toBe(201);
      expect(createBody.ok).toBe(true);

      const invalidUpdateRes = await fetch(
        `${baseUrl}/api/jobs/${job.id}/notes/${createBody.data.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: " ".repeat(2),
            content: " ",
          }),
        },
      );
      const invalidUpdateBody = await invalidUpdateRes.json();

      expect(invalidUpdateRes.status).toBe(400);
      expect(invalidUpdateBody.ok).toBe(false);
      expect(invalidUpdateBody.error.code).toBe("INVALID_REQUEST");
      expect(typeof invalidUpdateBody.meta.requestId).toBe("string");
    });

    it("returns 404s for missing jobs and notes", async () => {
      const { createJob } = await import("@server/repositories/jobs");
      const job = await createJob({
        source: "manual",
        title: "Missing Note Role",
        employer: "Acme",
        jobUrl: "https://example.com/job/notes-missing",
        jobDescription: "Test description",
      });

      const missingJobListRes = await fetch(
        `${baseUrl}/api/jobs/missing-id/notes`,
      );
      const missingJobListBody = await missingJobListRes.json();

      expect(missingJobListRes.status).toBe(404);
      expect(missingJobListBody.ok).toBe(false);
      expect(missingJobListBody.error.code).toBe("NOT_FOUND");
      expect(typeof missingJobListBody.meta.requestId).toBe("string");

      const missingJobCreateRes = await fetch(
        `${baseUrl}/api/jobs/missing-id/notes`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Question",
            content: "Answer",
          }),
        },
      );
      const missingJobCreateBody = await missingJobCreateRes.json();

      expect(missingJobCreateRes.status).toBe(404);
      expect(missingJobCreateBody.ok).toBe(false);
      expect(missingJobCreateBody.error.code).toBe("NOT_FOUND");

      const missingNotePatchRes = await fetch(
        `${baseUrl}/api/jobs/${job.id}/notes/missing-note-id`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Updated",
            content: "Updated answer",
          }),
        },
      );
      const missingNotePatchBody = await missingNotePatchRes.json();

      expect(missingNotePatchRes.status).toBe(404);
      expect(missingNotePatchBody.ok).toBe(false);
      expect(missingNotePatchBody.error.code).toBe("NOT_FOUND");

      const missingNoteDeleteRes = await fetch(
        `${baseUrl}/api/jobs/${job.id}/notes/missing-note-id`,
        {
          method: "DELETE",
        },
      );
      const missingNoteDeleteBody = await missingNoteDeleteRes.json();

      expect(missingNoteDeleteRes.status).toBe(404);
      expect(missingNoteDeleteBody.ok).toBe(false);
      expect(missingNoteDeleteBody.error.code).toBe("NOT_FOUND");
      expect(typeof missingNoteDeleteBody.meta.requestId).toBe("string");
    });

    it("orders notes by most recently updated first", async () => {
      const { createJob } = await import("@server/repositories/jobs");
      const job = await createJob({
        source: "manual",
        title: "Ordering Role",
        employer: "Acme",
        jobUrl: "https://example.com/job/notes-ordering",
        jobDescription: "Test description",
      });

      const firstRes = await fetch(`${baseUrl}/api/jobs/${job.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Company research",
          content: "Read the latest product launch post.",
        }),
      });
      const firstBody = await firstRes.json();

      await new Promise((resolve) => setTimeout(resolve, 20));

      const secondRes = await fetch(`${baseUrl}/api/jobs/${job.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Interview contacts",
          content: "Met with Sara from recruiting.",
        }),
      });
      const secondBody = await secondRes.json();

      await new Promise((resolve) => setTimeout(resolve, 20));

      const updateRes = await fetch(
        `${baseUrl}/api/jobs/${job.id}/notes/${firstBody.data.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Company research",
            content: "Read the latest product launch post and team blog.",
          }),
        },
      );
      const updateBody = await updateRes.json();

      expect(updateRes.status).toBe(200);
      expect(updateBody.ok).toBe(true);

      const listRes = await fetch(`${baseUrl}/api/jobs/${job.id}/notes`);
      const listBody = await listRes.json();

      expect(listRes.status).toBe(200);
      expect(listBody.ok).toBe(true);
      expect(listBody.data).toHaveLength(2);
      expect(listBody.data[0].id).toBe(firstBody.data.id);
      expect(listBody.data[1].id).toBe(secondBody.data.id);
      expect(listBody.data[0].updatedAt >= listBody.data[1].updatedAt).toBe(
        true,
      );
    });
  });

  it("uploads a PDF resume for a job and stores it in data/pdfs", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Upload PDF Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/upload-pdf",
      jobDescription: "Test description",
    });
    const pdfContent = Buffer.from("%PDF-1.7\nUploaded resume\n");

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "external-resume.pdf",
        mediaType: "application/pdf",
        dataBase64: pdfContent.toString("base64"),
      }),
    });
    const body = await res.json();
    const storedPath = join(
      tempDir,
      "pdfs",
      "tenant_default",
      `resume_${job.id}.pdf`,
    );

    expect(res.status).toBe(201);
    expect(body.ok).toBe(true);
    expect(body.data.pdfPath).toBe(storedPath);
    expect(body.data.status).toBe("ready");
    expect(body.data.readyAt).toBeTruthy();
    expect(typeof body.meta.requestId).toBe("string");
    await expect(readFile(storedPath, "utf8")).resolves.toContain(
      "Uploaded resume",
    );
  });

  it("does not regress job status when uploading a PDF for an applied job", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Replace PDF Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/replace-pdf",
      jobDescription: "Test description",
    });
    await updateJob(job.id, { status: "applied" });

    const pdfContent = Buffer.from("%PDF-1.7\nReplacement resume\n");
    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "replacement-resume.pdf",
        mediaType: "application/pdf",
        dataBase64: pdfContent.toString("base64"),
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe("applied");
  });

  it("rejects uploaded files that are not valid PDFs", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Upload Bad PDF Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/upload-bad-pdf",
      jobDescription: "Test description",
    });

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "external-resume.pdf",
        mediaType: "application/pdf",
        dataBase64: Buffer.from("not-a-pdf").toString("base64"),
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("INVALID_REQUEST");
    expect(body.error.message).toMatch(/valid pdf/i);
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("uploads, lists, serves, and deletes arbitrary job documents", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Document Upload Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/document-upload",
      jobDescription: "Document upload description",
    });
    const documentContent = Buffer.from("cover letter draft");

    const uploadRes = await fetch(`${baseUrl}/api/jobs/${job.id}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "cover-letter.txt",
        mediaType: "text/plain",
        dataBase64: documentContent.toString("base64"),
      }),
    });
    const uploadBody = await uploadRes.json();

    expect(uploadRes.status).toBe(201);
    expect(uploadBody.ok).toBe(true);
    expect(uploadBody.data).toMatchObject({
      jobId: job.id,
      fileName: "cover-letter.txt",
      mediaType: "text/plain",
      byteSize: documentContent.byteLength,
    });
    expect(uploadBody.data).not.toHaveProperty("storagePath");
    expect(typeof uploadBody.meta.requestId).toBe("string");

    const listRes = await fetch(`${baseUrl}/api/jobs/${job.id}/documents`);
    const listBody = await listRes.json();
    expect(listRes.status).toBe(200);
    expect(listBody.ok).toBe(true);
    expect(listBody.data).toHaveLength(1);
    expect(listBody.data[0].id).toBe(uploadBody.data.id);

    const contentRes = await fetch(
      `${baseUrl}/api/jobs/${job.id}/documents/${uploadBody.data.id}/content`,
    );
    const content = Buffer.from(await contentRes.arrayBuffer()).toString(
      "utf8",
    );
    expect(contentRes.status).toBe(200);
    expect(contentRes.headers.get("cache-control")).toBe("no-store");
    expect(contentRes.headers.get("content-disposition")).toBe("inline");
    expect(contentRes.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(content).toBe("cover letter draft");

    const deleteRes = await fetch(
      `${baseUrl}/api/jobs/${job.id}/documents/${uploadBody.data.id}`,
      { method: "DELETE" },
    );
    const deleteBody = await deleteRes.json();
    expect(deleteRes.status).toBe(200);
    expect(deleteBody.ok).toBe(true);

    const emptyListRes = await fetch(`${baseUrl}/api/jobs/${job.id}/documents`);
    const emptyListBody = await emptyListRes.json();
    expect(emptyListBody.data).toEqual([]);
  });

  it("serves unsafe uploaded document types as attachments", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Unsafe Document Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/unsafe-document",
      jobDescription: "Unsafe document description",
    });

    const uploadRes = await fetch(`${baseUrl}/api/jobs/${job.id}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "payload's (test)!*.html",
        mediaType: "text/html",
        dataBase64: Buffer.from("<script>alert(1)</script>").toString("base64"),
      }),
    });
    const uploadBody = await uploadRes.json();

    const contentRes = await fetch(
      `${baseUrl}/api/jobs/${job.id}/documents/${uploadBody.data.id}/content`,
    );

    expect(contentRes.status).toBe(200);
    expect(contentRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(contentRes.headers.get("content-type")).toMatch(
      /^application\/octet-stream/,
    );
    expect(contentRes.headers.get("content-disposition")).toContain(
      "attachment",
    );
    expect(contentRes.headers.get("content-disposition")).toContain(
      "filename*=UTF-8''payload%27s%20%28test%29%21%2A.html",
    );
  });

  it("returns a JSON error when a stored job document file is missing", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { createJobDocument } = await import(
      "@server/repositories/job-documents"
    );
    const job = await createJob({
      source: "manual",
      title: "Missing Document File Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/missing-document-file",
      jobDescription: "Missing document file description",
    });
    const document = await createJobDocument({
      jobId: job.id,
      fileName: "missing.html",
      mediaType: "text/html",
      byteSize: 100,
      storagePath: "/definitely/missing/job-document.html",
    });

    const res = await fetch(
      `${baseUrl}/api/jobs/${job.id}/documents/${document.id}/content`,
    );
    const body = await res.json();

    expect(res.status).toBe(404);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("NOT_FOUND");
    expect(res.headers.get("content-disposition")).toBeNull();
    expect(res.headers.get("cache-control")).toBeNull();
    expect(res.headers.get("x-content-type-options")).toBeNull();
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
  });

  it("rejects uploaded job documents with invalid base64", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Bad Document Upload Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/bad-document-upload",
      jobDescription: "Bad document upload description",
    });

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/documents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "notes.txt",
        mediaType: "text/plain",
        dataBase64: "not-valid-base64!!!",
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("INVALID_REQUEST");
    expect(body.error.message).toMatch(/valid base64/i);
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("keeps job documents scoped to their owning job", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const firstJob = await createJob({
      source: "manual",
      title: "First Document Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/first-document-role",
      jobDescription: "First document description",
    });
    const secondJob = await createJob({
      source: "manual",
      title: "Second Document Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/second-document-role",
      jobDescription: "Second document description",
    });

    const uploadRes = await fetch(
      `${baseUrl}/api/jobs/${firstJob.id}/documents`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: "first.txt",
          mediaType: "text/plain",
          dataBase64: Buffer.from("first").toString("base64"),
        }),
      },
    );
    const uploadBody = await uploadRes.json();

    const crossJobContentRes = await fetch(
      `${baseUrl}/api/jobs/${secondJob.id}/documents/${uploadBody.data.id}/content`,
    );
    const crossJobDeleteRes = await fetch(
      `${baseUrl}/api/jobs/${secondJob.id}/documents/${uploadBody.data.id}`,
      { method: "DELETE" },
    );
    const secondListRes = await fetch(
      `${baseUrl}/api/jobs/${secondJob.id}/documents`,
    );
    const secondListBody = await secondListRes.json();

    expect(crossJobContentRes.status).toBe(404);
    expect(crossJobDeleteRes.status).toBe(404);
    expect(secondListBody.data).toEqual([]);
  });

  it("serves legacy job PDFs when pdfPath is not set", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { getLegacyJobPdfPath } = await import(
      "@server/services/pdf-storage"
    );
    const job = await createJob({
      source: "manual",
      title: "Legacy PDF Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/legacy-pdf-role",
      jobDescription: "Legacy PDF fallback coverage",
    });

    const legacyPdfPath = getLegacyJobPdfPath(job.id);
    await mkdir(dirname(legacyPdfPath), { recursive: true });
    await writeFile(legacyPdfPath, Buffer.from("%PDF-1.7\nLegacy resume\n"));

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/pdf`);
    const content = Buffer.from(await res.arrayBuffer()).toString("utf8");

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(content).toContain("Legacy resume");
  });

  it("updates core job detail fields", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Original Title",
      employer: "Original Employer",
      jobUrl: "https://example.com/job/core-fields",
      jobDescription: "Original description",
    });

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Updated Title",
        employer: "Updated Employer",
        jobUrl: "https://example.com/job/core-fields-updated",
        applicationLink: "https://example.com/apply/core-fields-updated",
        location: "London, UK",
        salary: "GBP 100k",
        deadline: "2026-03-31",
        jobDescription: "Updated description",
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data.title).toBe("Updated Title");
    expect(body.data.employer).toBe("Updated Employer");
    expect(body.data.jobUrl).toBe(
      "https://example.com/job/core-fields-updated",
    );
    expect(body.data.applicationLink).toBe(
      "https://example.com/apply/core-fields-updated",
    );
    expect(body.data.location).toBe("London, UK");
    expect(body.data.salary).toBe("GBP 100k");
    expect(body.data.deadline).toBe("2026-03-31");
    expect(body.data.jobDescription).toBe("Updated description");
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("blocks enabling tracer links when readiness check fails", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Tracer Blocked",
      employer: "Example Co",
      jobUrl: "https://example.com/job/tracer-blocked",
      jobDescription: "Test description",
    });

    const previousBaseUrl = process.env.JOBOPS_PUBLIC_BASE_URL;
    process.env.JOBOPS_PUBLIC_BASE_URL = "https://my-jobops.example.com";
    const realFetch = global.fetch;
    const mockFetch = vi.fn(async (input: any, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://my-jobops.example.com/health") {
        return new Response("unavailable", { status: 503 });
      }
      return realFetch(input, init);
    });
    vi.stubGlobal("fetch", mockFetch);

    try {
      const res = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tracerLinksEnabled: true }),
      });
      const body = await res.json();

      expect(res.status).toBe(409);
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe("CONFLICT");
      expect(body.error.message).toMatch(/health check returned http 503/i);
      expect(typeof body.meta.requestId).toBe("string");
    } finally {
      vi.unstubAllGlobals();
      if (previousBaseUrl === undefined) {
        delete process.env.JOBOPS_PUBLIC_BASE_URL;
      } else {
        process.env.JOBOPS_PUBLIC_BASE_URL = previousBaseUrl;
      }
    }
  });

  it("allows updates for already-enabled tracer links without re-gating", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { updateJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Tracer Already On",
      employer: "Example Co",
      jobUrl: "https://example.com/job/tracer-enabled",
      jobDescription: "Test description",
    });
    await updateJob(job.id, { tracerLinksEnabled: true });

    const previousBaseUrl = process.env.JOBOPS_PUBLIC_BASE_URL;
    process.env.JOBOPS_PUBLIC_BASE_URL = "https://my-jobops.example.com";
    const realFetch = global.fetch;
    const mockFetch = vi.fn(async (input: any, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://my-jobops.example.com/health") {
        return new Response("unavailable", { status: 503 });
      }
      return realFetch(input, init);
    });
    vi.stubGlobal("fetch", mockFetch);

    try {
      const res = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Tracer Already On (Edited)",
          tracerLinksEnabled: true,
        }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data.title).toBe("Tracer Already On (Edited)");
      expect(body.data.tracerLinksEnabled).toBe(true);
      expect(mockFetch).not.toHaveBeenCalledWith(
        "https://my-jobops.example.com/health",
        expect.anything(),
      );
    } finally {
      vi.unstubAllGlobals();
      if (previousBaseUrl === undefined) {
        delete process.env.JOBOPS_PUBLIC_BASE_URL;
      } else {
        process.env.JOBOPS_PUBLIC_BASE_URL = previousBaseUrl;
      }
    }
  });

  it("returns 404 when patching a missing job", async () => {
    const res = await fetch(`${baseUrl}/api/jobs/missing-id`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Updated Title" }),
    });
    const body = await res.json();

    expect(res.status).toBe(404);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("NOT_FOUND");
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("prefers JOBOPS_PUBLIC_BASE_URL over forwarded headers for generate-pdf origin", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { generateFinalPdf } = await import("@server/pipeline/index");
    const job = await createJob({
      source: "manual",
      title: "Origin Test",
      employer: "Example Co",
      jobUrl: "https://example.com/job/origin-test",
      jobDescription: "Test description",
    });

    const previousBaseUrl = process.env.JOBOPS_PUBLIC_BASE_URL;
    process.env.JOBOPS_PUBLIC_BASE_URL = "https://canonical.jobops.example";

    try {
      const res = await fetch(`${baseUrl}/api/jobs/${job.id}/generate-pdf`, {
        method: "POST",
        headers: {
          "x-forwarded-proto": "http",
          "x-forwarded-host": "attacker.example",
        },
      });

      expect(res.status).toBe(200);
      expect(vi.mocked(generateFinalPdf)).toHaveBeenCalledWith(job.id, {
        analyticsOrigin: "generate_pdf",
        requestOrigin: "https://canonical.jobops.example",
      });
    } finally {
      if (previousBaseUrl === undefined) {
        delete process.env.JOBOPS_PUBLIC_BASE_URL;
      } else {
        process.env.JOBOPS_PUBLIC_BASE_URL = previousBaseUrl;
      }
    }
  });

  it("returns an upstream error when Reactive Resume PDF generation fails", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { generateFinalPdf } = await import("@server/pipeline/index");
    const job = await createJob({
      source: "manual",
      title: "PDF Failure Test",
      employer: "Example Co",
      jobUrl: "https://example.com/job/pdf-failure-test",
      jobDescription: "Test description",
    });

    vi.mocked(generateFinalPdf).mockResolvedValueOnce({
      success: false,
      error:
        "PDF generation failed. Your previous resume PDF is still available. Reactive Resume API error (500): Failed to generate PDF",
      errorCode: "UPSTREAM_ERROR",
    });

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/generate-pdf`, {
      method: "POST",
    });
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("UPSTREAM_ERROR");
    expect(body.error.message).toContain(
      "Your previous resume PDF is still available",
    );
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("returns 409 when patching to a duplicate job URL", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const first = await createJob({
      source: "manual",
      title: "First",
      employer: "Acme",
      jobUrl: "https://example.com/job/first",
      jobDescription: "First description",
    });
    const second = await createJob({
      source: "manual",
      title: "Second",
      employer: "Acme",
      jobUrl: "https://example.com/job/second",
      jobDescription: "Second description",
    });

    const res = await fetch(`${baseUrl}/api/jobs/${second.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobUrl: first.jobUrl }),
    });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("CONFLICT");
    expect(typeof body.meta.requestId).toBe("string");
  });

  it("validates job updates and supports skip/delete flow", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Test Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/2",
      jobDescription: "Test description",
    });

    const badRes = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ suitabilityScore: 1000 }),
    });
    const badBody = await badRes.json();
    expect(badRes.status).toBe(400);
    expect(badBody.ok).toBe(false);
    expect(badBody.error.code).toBe("INVALID_REQUEST");
    expect(typeof badBody.meta.requestId).toBe("string");

    const invalidCoreRes = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employer: "   " }),
    });
    const invalidCoreBody = await invalidCoreRes.json();
    expect(invalidCoreRes.status).toBe(400);
    expect(invalidCoreBody.ok).toBe(false);
    expect(invalidCoreBody.error.code).toBe("INVALID_REQUEST");
    expect(typeof invalidCoreBody.meta.requestId).toBe("string");

    const patchRes = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ suitabilityScore: 77 }),
    });
    const patchBody = await patchRes.json();
    expect(patchRes.status).toBe(200);
    expect(patchBody.ok).toBe(true);
    expect(patchBody.data.suitabilityScore).toBe(77);
    expect(typeof patchBody.meta.requestId).toBe("string");

    const skipRes = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "skip", jobIds: [job.id] }),
    });
    const skipBody = await skipRes.json();
    expect(skipBody.data.results).toHaveLength(1);
    expect(skipBody.data.results[0].ok).toBe(true);
    expect(skipBody.data.results[0].job.status).toBe("skipped");

    const deleteRes = await fetch(`${baseUrl}/api/jobs/status/skipped`, {
      method: "DELETE",
    });
    const deleteBody = await deleteRes.json();
    expect(deleteBody.data.count).toBe(1);
  });

  it("clears a generated brief when the job description changes", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Brief Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/brief-clear",
      jobDescription: "Old description",
    });
    await updateJob(job.id, {
      jobBrief:
        '{"role_summary":"Old brief","they_want":[],"specifics":[],"company_offers":[],"practical_details":[],"missing_or_unclear":[],"repeated_signals":[]}',
    });

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobDescription: "New description" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data.jobBrief).toBeNull();
  });

  it("runs skip action with partial failures", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const discovered = await createJob({
      source: "manual",
      title: "Discovered Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/action-discovered",
      jobDescription: "Test description",
    });
    const ready = await createJob({
      source: "manual",
      title: "Ready Role",
      employer: "Beta",
      jobUrl: "https://example.com/job/action-ready",
      jobDescription: "Test description",
    });
    const applied = await createJob({
      source: "manual",
      title: "Applied Role",
      employer: "Gamma",
      jobUrl: "https://example.com/job/action-applied",
      jobDescription: "Test description",
    });
    const { updateJob } = await import("@server/repositories/jobs");
    await updateJob(ready.id, { status: "ready" });
    await updateJob(applied.id, { status: "applied" });

    const res = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "skip",
        jobIds: [discovered.id, ready.id, applied.id, "missing-id"],
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.meta.requestId).toBeTruthy();
    expect(body.data.requested).toBe(4);
    expect(body.data.succeeded).toBe(2);
    expect(body.data.failed).toBe(2);
    const failures = body.data.results.filter((r: any) => !r.ok);
    expect(failures).toHaveLength(2);
    expect(failures.map((r: any) => r.error.code).sort()).toEqual([
      "INVALID_REQUEST",
      "NOT_FOUND",
    ]);
  });

  it("runs move_to_ready action and rejects ineligible statuses", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");
    const discovered = await createJob({
      source: "manual",
      title: "New Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/action-ready-1",
      jobDescription: "Test description",
    });
    const ready = await createJob({
      source: "manual",
      title: "Already Ready",
      employer: "Acme",
      jobUrl: "https://example.com/job/action-ready-2",
      jobDescription: "Test description",
    });
    await updateJob(ready.id, { status: "ready" });
    const { processJob } = await import("@server/pipeline/index");
    const previousBaseUrl = process.env.JOBOPS_PUBLIC_BASE_URL;
    process.env.JOBOPS_PUBLIC_BASE_URL = "https://canonical.jobops.example";

    try {
      const res = await fetch(`${baseUrl}/api/jobs/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "move_to_ready",
          jobIds: [discovered.id, ready.id],
        }),
      });
      const body = await res.json();

      expect(body.ok).toBe(true);
      expect(body.data.succeeded).toBe(1);
      expect(body.data.failed).toBe(1);
      expect(vi.mocked(processJob)).toHaveBeenCalledWith(discovered.id, {
        analyticsOrigin: "move_to_ready",
        force: false,
        requestOrigin: "https://canonical.jobops.example",
      });
      expect(
        body.data.results.find((r: any) => r.jobId === ready.id).error.code,
      ).toBe("INVALID_REQUEST");
    } finally {
      if (previousBaseUrl === undefined) {
        delete process.env.JOBOPS_PUBLIC_BASE_URL;
      } else {
        process.env.JOBOPS_PUBLIC_BASE_URL = previousBaseUrl;
      }
    }
  });

  it("supports legacy move_to_ready endpoint", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { processJob } = await import("@server/pipeline/index");
    const job = await createJob({
      source: "manual",
      title: "Legacy Ready Route",
      employer: "Acme",
      jobUrl: "https://example.com/job/legacy-process-1",
      jobDescription: "Test description",
    });

    const previousBaseUrl = process.env.JOBOPS_PUBLIC_BASE_URL;
    process.env.JOBOPS_PUBLIC_BASE_URL = "https://canonical.jobops.example";
    try {
      const res = await fetch(`${baseUrl}/api/jobs/${job.id}/process`, {
        method: "POST",
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(vi.mocked(processJob)).toHaveBeenCalledWith(job.id, {
        analyticsOrigin: "move_to_ready",
        force: false,
        requestOrigin: "https://canonical.jobops.example",
      });
    } finally {
      if (previousBaseUrl === undefined) {
        delete process.env.JOBOPS_PUBLIC_BASE_URL;
      } else {
        process.env.JOBOPS_PUBLIC_BASE_URL = previousBaseUrl;
      }
    }
  });

  it("skips automatic AI tailoring and PDF generation when that preference is disabled", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { setSetting } = await import("@server/repositories/settings");
    const { processJob } = await import("@server/pipeline/index");
    const job = await createJob({
      source: "manual",
      title: "Bring My Own Resume",
      employer: "Acme",
      jobUrl: "https://example.com/job/no-auto-tailor",
      jobDescription: "Test description",
    });
    await setSetting("autoTailorOnMoveToReady", "0");

    const res = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "move_to_ready",
        jobIds: [job.id],
      }),
    });
    const body = await res.json();

    expect(body.data.succeeded).toBe(1);
    expect(vi.mocked(processJob)).toHaveBeenCalledWith(
      job.id,
      expect.objectContaining({
        analyticsOrigin: "move_to_ready",
        skipTailoring: true,
        skipPdfGeneration: true,
      }),
    );
  });

  it("resolves the automatic tailoring preference within the active tenant", async () => {
    const { db, schema } = await import("@server/db");
    const { setSetting } = await import("@server/repositories/settings");
    const { buildJobActionExecutionOptions } = await import(
      "@server/services/jobs/actions"
    );
    const { runWithRequestContext } = await import("@infra/request-context");

    db.insert(schema.tenants)
      .values({
        id: "tenant-no-auto-tailor",
        name: "No auto tailor",
        slug: "tenant-no-auto-tailor",
      })
      .run();
    await runWithRequestContext(
      {
        requestId: "tenant-no-auto-tailor-setting",
        tenantId: "tenant-no-auto-tailor",
      },
      () => setSetting("autoTailorOnMoveToReady", "0"),
    );

    const disabledOptions = await runWithRequestContext(
      {
        requestId: "tenant-no-auto-tailor-action",
        tenantId: "tenant-no-auto-tailor",
      },
      () => buildJobActionExecutionOptions("move_to_ready"),
    );
    const defaultOptions = await runWithRequestContext(
      {
        requestId: "tenant-default-auto-tailor-action",
        tenantId: "tenant_default",
      },
      () => buildJobActionExecutionOptions("move_to_ready"),
    );

    expect(disabledOptions.skipTailoring).toBe(true);
    expect(disabledOptions.skipPdfGeneration).toBe(true);
    expect(defaultOptions).not.toHaveProperty("skipTailoring");
    expect(defaultOptions).not.toHaveProperty("skipPdfGeneration");
  });

  it("runs rescore action with partial failures", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");
    const { scoreJobSuitability } = await import("@server/services/scorer");
    const { getProfile } = await import("@server/services/profile");

    vi.mocked(getProfile).mockResolvedValue({});
    vi.mocked(scoreJobSuitability).mockResolvedValue({
      score: 81,
      reason: "Updated fit from action rescore",
      jobBrief: null,
    });

    const discovered = await createJob({
      source: "manual",
      title: "Discovered Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/action-rescore-1",
      jobDescription: "Test description",
    });
    const ready = await createJob({
      source: "manual",
      title: "Ready Role",
      employer: "Beta",
      jobUrl: "https://example.com/job/action-rescore-2",
      jobDescription: "Test description",
    });
    const processing = await createJob({
      source: "manual",
      title: "Processing Role",
      employer: "Gamma",
      jobUrl: "https://example.com/job/action-rescore-3",
      jobDescription: "Test description",
    });
    await updateJob(ready.id, { status: "ready" });
    await updateJob(processing.id, { status: "processing" });

    const res = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "rescore",
        jobIds: [discovered.id, ready.id, processing.id, "missing-id"],
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.meta.requestId).toBeTruthy();
    expect(body.data.requested).toBe(4);
    expect(body.data.succeeded).toBe(2);
    expect(body.data.failed).toBe(2);
    expect(
      body.data.results.find((r: any) => r.jobId === discovered.id).job
        .suitabilityScore,
    ).toBe(81);
    expect(
      body.data.results.find((r: any) => r.jobId === ready.id).job
        .suitabilityScore,
    ).toBe(81);
    expect(
      body.data.results.find((r: any) => r.jobId === processing.id).error.code,
    ).toBe("INVALID_REQUEST");
    expect(
      body.data.results.find((r: any) => r.jobId === "missing-id").error.code,
    ).toBe("NOT_FOUND");
    expect(vi.mocked(getProfile)).toHaveBeenCalledTimes(1);
  });

  it("streams job action progress with done counters", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");
    const discovered = await createJob({
      source: "manual",
      title: "Discovered Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/action-stream-1",
      jobDescription: "Test description",
    });
    const ready = await createJob({
      source: "manual",
      title: "Ready Role",
      employer: "Beta",
      jobUrl: "https://example.com/job/action-stream-2",
      jobDescription: "Test description",
    });
    const applied = await createJob({
      source: "manual",
      title: "Applied Role",
      employer: "Gamma",
      jobUrl: "https://example.com/job/action-stream-3",
      jobDescription: "Test description",
    });
    await updateJob(ready.id, { status: "ready" });
    await updateJob(applied.id, { status: "applied" });

    const res = await fetch(`${baseUrl}/api/jobs/actions/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "skip",
        jobIds: [discovered.id, ready.id, applied.id],
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");

    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) return;

    const decoder = new TextDecoder();
    const events: any[] = [];
    let buffer = "";
    let hasCompleted = false;

    try {
      while (!hasCompleted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let separatorIndex = buffer.indexOf("\n\n");
        while (separatorIndex !== -1) {
          const frame = buffer.slice(0, separatorIndex);
          buffer = buffer.slice(separatorIndex + 2);

          const dataLines = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .filter(Boolean);

          for (const line of dataLines) {
            const event = JSON.parse(line);
            events.push(event);
            if (event.type === "completed") {
              hasCompleted = true;
            }
          }

          separatorIndex = buffer.indexOf("\n\n");
        }
      }
    } finally {
      await reader.cancel();
    }

    expect(events[0].type).toBe("started");
    expect(events[0].completed).toBe(0);
    expect(events[0].requested).toBe(3);
    expect(events.filter((event) => event.type === "progress")).toHaveLength(3);
    expect(events.at(-1)?.type).toBe("completed");
    expect(events.at(-1)?.completed).toBe(3);
    expect(events.at(-1)?.succeeded).toBe(2);
    expect(events.at(-1)?.failed).toBe(1);
  });

  it("validates job action payloads", async () => {
    const tooManyIds = Array.from(
      { length: 501 },
      (_, index) => `job-${index}`,
    );
    const res = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "skip",
        jobIds: tooManyIds,
      }),
    });
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe("INVALID_REQUEST");
    expect(body.meta.requestId).toBeTruthy();
  });

  it("applies a job", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { trackCanonicalActivationEvent } = await import(
      "@server/services/activation-funnel"
    );
    const job = await createJob({
      source: "manual",
      title: "Test Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/3",
      jobDescription: "Test description",
    });

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/apply`, {
      method: "POST",
    });
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.status).toBe("applied");
    expect(body.data.appliedAt).toBeTruthy();
    expect(trackCanonicalActivationEvent).toHaveBeenCalledWith(
      "application_marked_applied",
      expect.objectContaining({
        source: "jobs_apply_route",
      }),
      expect.objectContaining({
        urlPath: "/jobs",
      }),
    );
  });

  it("rescoring a job updates the suitability fields", async () => {
    const { createJob } = await import("@server/repositories/jobs");
    const { scoreJobSuitability } = await import("@server/services/scorer");
    const { getProfile } = await import("@server/services/profile");

    vi.mocked(getProfile).mockResolvedValue({});
    vi.mocked(scoreJobSuitability).mockResolvedValue({
      score: 77,
      reason: "Updated fit",
      jobBrief:
        '{"role_summary":"Build tools","they_want":[],"specifics":[],"company_offers":[],"practical_details":[],"missing_or_unclear":[],"repeated_signals":[]}',
    });

    const job = await createJob({
      source: "manual",
      title: "Test Role",
      employer: "Acme",
      jobUrl: "https://example.com/job/5",
      jobDescription: "Test description",
    });

    const { updateJob } = await import("@server/repositories/jobs");
    await updateJob(job.id, {
      suitabilityScore: 55,
      suitabilityReason: "Old fit",
    });

    const res = await fetch(`${baseUrl}/api/jobs/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "rescore", jobIds: [job.id] }),
    });
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(body.data.results).toHaveLength(1);
    expect(body.data.results[0].ok).toBe(true);
    expect(body.data.results[0].job.suitabilityScore).toBe(77);
    expect(body.data.results[0].job.suitabilityReason).toBe("Updated fit");
    expect(body.data.results[0].job.jobBrief).toContain("Build tools");
  });

  it("deletes jobs below a score threshold (excluding applied)", async () => {
    const { createJob, updateJob } = await import("@server/repositories/jobs");

    // Create jobs with different scores and statuses
    const lowScoreJob = await createJob({
      source: "manual",
      title: "Low Score Job",
      employer: "Company A",
      jobUrl: "https://example.com/job/low",
      jobDescription: "Test description",
    });
    await updateJob(lowScoreJob.id, { suitabilityScore: 30 });

    const mediumScoreJob = await createJob({
      source: "manual",
      title: "Medium Score Job",
      employer: "Company B",
      jobUrl: "https://example.com/job/medium",
      jobDescription: "Test description",
    });
    await updateJob(mediumScoreJob.id, { suitabilityScore: 60 });

    const boundaryScoreJob = await createJob({
      source: "manual",
      title: "Boundary Score Job",
      employer: "Company Boundary",
      jobUrl: "https://example.com/job/boundary",
      jobDescription: "Test description",
    });
    await updateJob(boundaryScoreJob.id, { suitabilityScore: 50 });

    const highScoreJob = await createJob({
      source: "manual",
      title: "High Score Job",
      employer: "Company C",
      jobUrl: "https://example.com/job/high",
      jobDescription: "Test description",
    });
    await updateJob(highScoreJob.id, { suitabilityScore: 90 });

    const appliedLowScoreJob = await createJob({
      source: "manual",
      title: "Applied Low Score Job",
      employer: "Company D",
      jobUrl: "https://example.com/job/applied-low",
      jobDescription: "Test description",
    });
    await updateJob(appliedLowScoreJob.id, {
      suitabilityScore: 30,
      status: "applied",
    });

    // Delete jobs below score 50
    const deleteRes = await fetch(`${baseUrl}/api/jobs/score/50`, {
      method: "DELETE",
    });
    const deleteBody = await deleteRes.json();

    expect(deleteBody.ok).toBe(true);
    expect(deleteBody.data.count).toBe(1);
    expect(deleteBody.data.threshold).toBe(50);

    // Verify only the low score non-applied job was deleted
    const listRes = await fetch(`${baseUrl}/api/jobs`);
    const listBody = await listRes.json();

    const remainingJobIds = listBody.data.jobs.map((j: any) => j.id);
    expect(remainingJobIds).not.toContain(lowScoreJob.id);
    expect(remainingJobIds).toContain(boundaryScoreJob.id);
    expect(remainingJobIds).toContain(mediumScoreJob.id);
    expect(remainingJobIds).toContain(highScoreJob.id);
    expect(remainingJobIds).toContain(appliedLowScoreJob.id); // Applied job preserved
  });

  it("rejects invalid score thresholds", async () => {
    // Test invalid threshold (above 100)
    const invalidRes = await fetch(`${baseUrl}/api/jobs/score/150`, {
      method: "DELETE",
    });
    expect(invalidRes.status).toBe(400);
    const invalidBody = await invalidRes.json();
    expect(invalidBody.ok).toBe(false);
    expect(invalidBody.error.code).toBe("INVALID_REQUEST");

    // Test invalid threshold (below 0)
    const negativeRes = await fetch(`${baseUrl}/api/jobs/score/-10`, {
      method: "DELETE",
    });
    expect(negativeRes.status).toBe(400);

    // Test non-numeric threshold
    const nanRes = await fetch(`${baseUrl}/api/jobs/score/abc`, {
      method: "DELETE",
    });
    expect(nanRes.status).toBe(400);

    const partialRes = await fetch(`${baseUrl}/api/jobs/score/50junk`, {
      method: "DELETE",
    });
    expect(partialRes.status).toBe(400);
  });

  it("checks visa sponsor status for a job", async () => {
    const { searchSponsors } = await import(
      "@server/services/visa-sponsors/index"
    );
    vi.mocked(searchSponsors).mockResolvedValue([
      {
        providerId: "uk",
        countryKey: "united kingdom",
        sponsor: { organisationName: "ACME CORP SPONSOR" } as any,
        score: 100,
        matchedName: "acme corp sponsor",
      },
    ]);

    const { createJob } = await import("@server/repositories/jobs");
    const job = await createJob({
      source: "manual",
      title: "Sponsored Dev",
      employer: "Acme",
      jobUrl: "https://example.com/job/4",
    });

    const res = await fetch(`${baseUrl}/api/jobs/${job.id}/check-sponsor`, {
      method: "POST",
    });
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(body.data.sponsorMatchScore).toBe(100);
    expect(body.data.sponsorMatchNames).toContain("ACME CORP SPONSOR");
  });

  describe("Application Tracking", () => {
    let jobId: string;

    beforeEach(async () => {
      const { createJob } = await import("@server/repositories/jobs");
      const job = await createJob({
        source: "manual",
        title: "Tracking Test",
        employer: "Test Corp",
        jobUrl: "https://example.com/tracking",
      });
      jobId = job.id;
    });

    it("transitions stages and retrieves events", async () => {
      const { trackCanonicalActivationEvent } = await import(
        "@server/services/activation-funnel"
      );
      // 1. Initial transition to applied
      const trans1 = await fetch(`${baseUrl}/api/jobs/${jobId}/stages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toStage: "applied" }),
      });
      const body1 = await trans1.json();
      expect(body1.ok).toBe(true);
      expect(body1.data.toStage).toBe("applied");
      const eventId = body1.data.id;
      expect(trackCanonicalActivationEvent).toHaveBeenCalledWith(
        "application_marked_applied",
        {
          source: "system",
        },
        expect.objectContaining({
          occurredAt: body1.data.occurredAt * 1000,
        }),
      );

      // 2. Transition to recruiter_screen with metadata
      await fetch(`${baseUrl}/api/jobs/${jobId}/stages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          toStage: "recruiter_screen",
          metadata: { note: "Called by recruiter" },
        }),
      });

      // 3. Get events
      const eventsRes = await fetch(`${baseUrl}/api/jobs/${jobId}/events`);
      const eventsBody = await eventsRes.json();
      expect(eventsBody.ok).toBe(true);
      expect(eventsBody.data).toHaveLength(2);
      expect(eventsBody.data[0].toStage).toBe("applied");
      expect(eventsBody.data[1].toStage).toBe("recruiter_screen");
      expect(eventsBody.data[1].metadata.note).toBe("Called by recruiter");
      expect(trackCanonicalActivationEvent).toHaveBeenCalledWith(
        "application_positive_response_detected",
        expect.objectContaining({
          stage: "recruiter_screen",
        }),
        expect.objectContaining({
          occurredAt: eventsBody.data[1].occurredAt * 1000,
        }),
      );

      // 4. Patch an event
      const patchRes = await fetch(
        `${baseUrl}/api/jobs/${jobId}/events/${eventId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ metadata: { note: "Updated note" } }),
        },
      );
      expect(patchRes.status).toBe(200);

      const eventsRes2 = await fetch(`${baseUrl}/api/jobs/${jobId}/events`);
      const eventsBody2 = await eventsRes2.json();
      expect(eventsBody2.data[0].metadata.note).toBe("Updated note");

      // 5. Delete an event
      const deleteRes = await fetch(
        `${baseUrl}/api/jobs/${jobId}/events/${eventId}`,
        {
          method: "DELETE",
        },
      );
      expect(deleteRes.status).toBe(200);

      const eventsRes3 = await fetch(`${baseUrl}/api/jobs/${jobId}/events`);
      const eventsBody3 = await eventsRes3.json();
      expect(eventsBody3.data).toHaveLength(1);
    });

    it("tracks offer stages as offer and acceptance backend events", async () => {
      const { trackCanonicalActivationEvent } = await import(
        "@server/services/activation-funnel"
      );

      const res = await fetch(`${baseUrl}/api/jobs/${jobId}/stages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toStage: "offer", occurredAt: 1_713_456_700 }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(trackCanonicalActivationEvent).toHaveBeenCalledWith(
        "application_offer_detected",
        {
          source: "system",
        },
        expect.objectContaining({
          occurredAt: 1_713_456_700_000,
        }),
      );
      expect(trackCanonicalActivationEvent).toHaveBeenCalledWith(
        "application_accepted",
        {
          source: "system",
        },
        expect.objectContaining({
          occurredAt: 1_713_456_700_000,
        }),
      );
    });

    it("manages application tasks", async () => {
      const { db, schema } = await import("@server/db/index");
      const { eq } = await import("drizzle-orm");
      const { tasks } = schema;

      // 1. Initial state
      const res1 = await fetch(`${baseUrl}/api/jobs/${jobId}/tasks`);
      const body1 = await res1.json();
      expect(body1.ok).toBe(true);
      expect(body1.data).toEqual([]);

      // 2. Insert a task
      await (db as any)
        .insert(tasks)
        .values({
          id: "task-1",
          applicationId: jobId,
          type: "todo",
          title: "Complete test task",
          isCompleted: false,
        })
        .run();

      const res2 = await fetch(`${baseUrl}/api/jobs/${jobId}/tasks`);
      const body2 = await res2.json();
      expect(body2.data).toHaveLength(1);
      expect(body2.data[0].title).toBe("Complete test task");

      // 3. Test filtering (completed vs non-completed)
      await (db as any)
        .update(tasks)
        .set({ isCompleted: true })
        .where(eq(tasks.id, "task-1"))
        .run();

      const res3 = await fetch(`${baseUrl}/api/jobs/${jobId}/tasks`);
      const body3 = await res3.json();
      expect(body3.data).toHaveLength(0); // includeCompleted defaults to false

      const res4 = await fetch(
        `${baseUrl}/api/jobs/${jobId}/tasks?includeCompleted=true`,
      );
      const body4 = await res4.json();
      expect(body4.data).toHaveLength(1);
    });

    it("updates job outcome", async () => {
      const { trackCanonicalActivationEvent } = await import(
        "@server/services/activation-funnel"
      );
      const res = await fetch(`${baseUrl}/api/jobs/${jobId}/outcome`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome: "rejected" }),
      });
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.data.outcome).toBe("rejected");
      expect(body.data.closedAt).toBeTruthy();
      expect(trackCanonicalActivationEvent).not.toHaveBeenCalledWith(
        "application_accepted",
        expect.anything(),
        expect.anything(),
      );
    });

    it("tracks accepted outcomes as a canonical backend event", async () => {
      const { trackCanonicalActivationEvent } = await import(
        "@server/services/activation-funnel"
      );

      const res = await fetch(`${baseUrl}/api/jobs/${jobId}/outcome`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outcome: "offer_accepted",
          closedAt: 1_713_456_789,
        }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data.outcome).toBe("offer_accepted");
      expect(trackCanonicalActivationEvent).toHaveBeenCalledWith(
        "application_accepted",
        {
          source: "jobs_outcome_route",
        },
        expect.objectContaining({
          occurredAt: 1_713_456_789_000,
          urlPath: "/applications/in-progress",
        }),
      );
    });
  });
});
