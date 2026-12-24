import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "vitest";

describe.sequential("database migrations", () => {
  let tempDir: string | null = null;

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("boots when an older pipeline_runs table lacks config_snapshot", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const sqlite = new Database(dbPath);
      sqlite.exec(\`
        CREATE TABLE pipeline_runs (
          id TEXT PRIMARY KEY,
          started_at TEXT NOT NULL DEFAULT (datetime('now')),
          completed_at TEXT,
          status TEXT NOT NULL DEFAULT 'running',
          jobs_discovered INTEGER NOT NULL DEFAULT 0,
          jobs_processed INTEGER NOT NULL DEFAULT 0,
          error_message TEXT
        );
      \`);
      sqlite.close();

      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath, { readonly: true });
      const columns = migratedDb.prepare("PRAGMA table_info(pipeline_runs)").all();
      if (!columns.some((column) => column.name === "config_snapshot")) {
        throw new Error("config_snapshot column missing after migration");
      }
      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("preserves pipeline run details and owner across reboots", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const migrationUrl = pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href;
      await import(\`\${migrationUrl}?run=initial\`);

      const sqlite = new Database(dbPath);
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-member", "member");
      sqlite.prepare(\`INSERT INTO pipeline_runs(
        id, tenant_id, status, config_snapshot, requested_config, effective_config, result_summary, user_id
      ) VALUES (?, 'tenant_default', 'cancelled', ?, ?, ?, ?, ?)\`).run(
        "run-1",
        '{"snapshot":true}',
        '{"sources":["hiringcafe"]}',
        '{"country":"philippines"}',
        '{"stage":"discovery"}',
        "user-member",
      );
      sqlite.close();

      await import(\`\${migrationUrl}?run=reboot\`);

      const migratedDb = new Database(dbPath, { readonly: true });
      const row = migratedDb.prepare(
        "SELECT status, config_snapshot, requested_config, effective_config, result_summary, user_id FROM pipeline_runs WHERE id = ?",
      ).get("run-1");
      const expected = {
        status: "cancelled",
        config_snapshot: '{"snapshot":true}',
        requested_config: '{"sources":["hiringcafe"]}',
        effective_config: '{"country":"philippines"}',
        result_summary: '{"stage":"discovery"}',
        user_id: "user-member",
      };
      for (const [column, value] of Object.entries(expected)) {
        if (row?.[column] !== value) {
          throw new Error(\`pipeline_runs.\${column} was \${row?.[column]} after reboot, expected \${value}\`);
        }
      }
      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("drops a stale pre-user_id pipeline_runs_new staging table alongside pipeline_runs", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const migrationUrl = pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href;
      await import(\`\${migrationUrl}?run=initial\`);

      const sqlite = new Database(dbPath);
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-owner", "owner");
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-member", "member");
      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, 'tenant_default', 'owner')").run("mem-owner", "user-owner");
      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, 'tenant_default', 'member')").run("mem-member", "user-member");
      sqlite.prepare(\`INSERT INTO pipeline_runs(
        id, tenant_id, status, config_snapshot, requested_config, effective_config, result_summary, user_id
      ) VALUES (?, 'tenant_default', 'cancelled', ?, ?, ?, ?, ?)\`).run(
        "run-live",
        '{"snapshot":"live"}',
        '{"sources":["hiringcafe"]}',
        '{"country":"uk"}',
        '{"stage":"discovery","count":3}',
        "user-member",
      );
      // Simulate a leftover pre-PR #786 staging table missing user_id and containing stale data.
      sqlite.exec(\`
        CREATE TABLE pipeline_runs_new (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
          started_at TEXT NOT NULL DEFAULT (datetime('now')),
          completed_at TEXT,
          status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
          jobs_discovered INTEGER NOT NULL DEFAULT 0,
          jobs_processed INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          config_snapshot TEXT,
          requested_config TEXT,
          effective_config TEXT,
          result_summary TEXT,
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
        );
        INSERT INTO pipeline_runs_new(id, tenant_id, status, config_snapshot)
        VALUES ('run-stale', 'tenant_default', 'failed', '{"snapshot":"stale"}');
      \`);
      sqlite.close();

      await import(\`\${migrationUrl}?run=reboot\`);

      const migratedDb = new Database(dbPath, { readonly: true });
      const leftoverStaging = migratedDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pipeline_runs_new'")
        .get();
      if (leftoverStaging) {
        throw new Error("pipeline_runs_new was not cleaned up after migration");
      }

      const rows = migratedDb.prepare("SELECT * FROM pipeline_runs").all();
      if (rows.length !== 1 || rows[0]?.id !== "run-live") {
        throw new Error(\`Expected only run-live after recovery, got \${JSON.stringify(rows)}\`);
      }

      const expected = {
        tenant_id: "tenant_default",
        status: "cancelled",
        config_snapshot: '{"snapshot":"live"}',
        requested_config: '{"sources":["hiringcafe"]}',
        effective_config: '{"country":"uk"}',
        result_summary: '{"stage":"discovery","count":3}',
        user_id: "user-member",
      };
      for (const [column, value] of Object.entries(expected)) {
        if (rows[0]?.[column] !== value) {
          throw new Error(\`pipeline_runs.\${column} was \${rows[0]?.[column]} after stale staging recovery, expected \${value}\`);
        }
      }
      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("recovers pipeline_runs rows from leftover pipeline_runs_new when pipeline_runs is missing", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const migrationUrl = pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href;
      await import(\`\${migrationUrl}?run=initial\`);

      // Case B1: crash between DROP TABLE pipeline_runs and RENAME with user_id present.
      const sqlite = new Database(dbPath);
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-owner", "owner");
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-member", "member");
      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, 'tenant_default', 'owner')").run("mem-owner", "user-owner");
      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, 'tenant_default', 'member')").run("mem-member", "user-member");
      sqlite.prepare(\`INSERT INTO pipeline_runs(
        id, tenant_id, status, config_snapshot, requested_config, effective_config, result_summary, user_id
      ) VALUES (?, 'tenant_default', 'cancelled', ?, ?, ?, ?, ?)\`).run(
        "run-recovered",
        '{"snapshot":"recovered"}',
        '{"sources":["freehire"]}',
        '{"country":"us"}',
        '{"stage":"tailoring","count":5}',
        "user-member",
      );
      sqlite.exec("ALTER TABLE pipeline_runs RENAME TO pipeline_runs_new;");
      sqlite.close();

      await import(\`\${migrationUrl}?run=recover-with-user\`);

      const recoveredDb = new Database(dbPath);
      const stagingAfterFirst = recoveredDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pipeline_runs_new'")
        .get();
      if (stagingAfterFirst) {
        throw new Error("pipeline_runs_new still existed after Case B recovery");
      }

      const recoveredRow = recoveredDb.prepare(
        "SELECT tenant_id, status, config_snapshot, requested_config, effective_config, result_summary, user_id FROM pipeline_runs WHERE id = ?",
      ).get("run-recovered");
      const expectedFirst = {
        tenant_id: "tenant_default",
        status: "cancelled",
        config_snapshot: '{"snapshot":"recovered"}',
        requested_config: '{"sources":["freehire"]}',
        effective_config: '{"country":"us"}',
        result_summary: '{"stage":"tailoring","count":5}',
        user_id: "user-member",
      };
      for (const [column, value] of Object.entries(expectedFirst)) {
        if (recoveredRow?.[column] !== value) {
          throw new Error(\`Case B1 pipeline_runs.\${column} was \${recoveredRow?.[column]}, expected \${value}\`);
        }
      }

      // Case B2: crash between DROP TABLE pipeline_runs and RENAME on a pre-PR #786 staging schema (no user_id).
      recoveredDb.exec(\`
        DROP TABLE pipeline_runs;
        CREATE TABLE pipeline_runs_new (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
          started_at TEXT NOT NULL DEFAULT (datetime('now')),
          completed_at TEXT,
          status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
          jobs_discovered INTEGER NOT NULL DEFAULT 0,
          jobs_processed INTEGER NOT NULL DEFAULT 0,
          error_message TEXT,
          config_snapshot TEXT,
          requested_config TEXT,
          effective_config TEXT,
          result_summary TEXT,
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
        );
        INSERT INTO pipeline_runs_new(
          id, tenant_id, status, config_snapshot, requested_config, effective_config, result_summary
        ) VALUES (
          'run-legacy-recovered',
          'tenant_default',
          'completed',
          '{"snapshot":"legacy-crash"}',
          '{"sources":["gradcracker"]}',
          '{"limit":20}',
          '{"stage":"complete","count":7}'
        );
      \`);
      recoveredDb.close();

      await import(\`\${migrationUrl}?run=recover-pre-user\`);

      const finalDb = new Database(dbPath, { readonly: true });
      const stagingAfterSecond = finalDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pipeline_runs_new'")
        .get();
      if (stagingAfterSecond) {
        throw new Error("pipeline_runs_new still existed after pre-user_id Case B recovery");
      }

      const legacyRecoveredRow = finalDb.prepare(
        "SELECT tenant_id, status, config_snapshot, requested_config, effective_config, result_summary, user_id FROM pipeline_runs WHERE id = ?",
      ).get("run-legacy-recovered");
      const expectedSecond = {
        tenant_id: "tenant_default",
        status: "completed",
        config_snapshot: '{"snapshot":"legacy-crash"}',
        requested_config: '{"sources":["gradcracker"]}',
        effective_config: '{"limit":20}',
        result_summary: '{"stage":"complete","count":7}',
        user_id: "user-owner",
      };
      for (const [column, value] of Object.entries(expectedSecond)) {
        if (legacyRecoveredRow?.[column] !== value) {
          throw new Error(\`Case B2 pipeline_runs.\${column} was \${legacyRecoveredRow?.[column]}, expected \${value}\`);
        }
      }
      finalDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("preserves member and cross-tenant pipeline runs while backfilling null user_id to each tenant owner", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const migrationUrl = pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href;
      await import(\`\${migrationUrl}?run=initial\`);

      const sqlite = new Database(dbPath);
      sqlite.prepare("INSERT INTO tenants(id, name, slug) VALUES (?, ?, ?)").run("tenant_acme", "Acme Corp", "acme");

      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-owner", "owner");
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-member", "member");
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-acme-owner", "acme-owner");
      sqlite.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-acme-member", "acme-member");

      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, ?, ?)").run("m-owner", "user-owner", "tenant_default", "owner");
      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, ?, ?)").run("m-member", "user-member", "tenant_default", "member");
      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, ?, ?)").run("m-acme-owner", "user-acme-owner", "tenant_acme", "owner");
      sqlite.prepare("INSERT INTO tenant_memberships(id, user_id, tenant_id, role) VALUES (?, ?, ?, ?)").run("m-acme-member", "user-acme-member", "tenant_acme", "member");

      const insertRun = sqlite.prepare(\`INSERT INTO pipeline_runs(
        id, tenant_id, status, config_snapshot, requested_config, effective_config, result_summary, user_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)\`);

      insertRun.run(
        "run-default-member",
        "tenant_default",
        "cancelled",
        '{"snapshot":"default-member"}',
        '{"sources":["hiringcafe"]}',
        '{"country":"philippines"}',
        '{"stage":"discovery","count":4}',
        "user-member",
      );
      insertRun.run(
        "run-default-legacy-null",
        "tenant_default",
        "completed",
        '{"snapshot":"default-legacy"}',
        '{"sources":["gradcracker"]}',
        '{"limit":10}',
        '{"stage":"complete","count":2}',
        null,
      );
      insertRun.run(
        "run-acme-member",
        "tenant_acme",
        "failed",
        '{"snapshot":"acme-member"}',
        '{"sources":["freehire"]}',
        '{"country":"uk"}',
        '{"stage":"tailoring","count":1}',
        "user-acme-member",
      );
      insertRun.run(
        "run-acme-legacy-null",
        "tenant_acme",
        "completed",
        '{"snapshot":"acme-legacy"}',
        '{"sources":["seek"]}',
        '{"country":"au"}',
        '{"stage":"complete","count":6}',
        null,
      );
      sqlite.close();

      await import(\`\${migrationUrl}?run=reboot\`);

      const migratedDb = new Database(dbPath, { readonly: true });
      const selectRun = migratedDb.prepare(
        "SELECT tenant_id, status, config_snapshot, requested_config, effective_config, result_summary, user_id FROM pipeline_runs WHERE id = ?",
      );

      const expectations = {
        "run-default-member": {
          tenant_id: "tenant_default",
          status: "cancelled",
          config_snapshot: '{"snapshot":"default-member"}',
          requested_config: '{"sources":["hiringcafe"]}',
          effective_config: '{"country":"philippines"}',
          result_summary: '{"stage":"discovery","count":4}',
          user_id: "user-member",
        },
        "run-default-legacy-null": {
          tenant_id: "tenant_default",
          status: "completed",
          config_snapshot: '{"snapshot":"default-legacy"}',
          requested_config: '{"sources":["gradcracker"]}',
          effective_config: '{"limit":10}',
          result_summary: '{"stage":"complete","count":2}',
          user_id: "user-owner",
        },
        "run-acme-member": {
          tenant_id: "tenant_acme",
          status: "failed",
          config_snapshot: '{"snapshot":"acme-member"}',
          requested_config: '{"sources":["freehire"]}',
          effective_config: '{"country":"uk"}',
          result_summary: '{"stage":"tailoring","count":1}',
          user_id: "user-acme-member",
        },
        "run-acme-legacy-null": {
          tenant_id: "tenant_acme",
          status: "completed",
          config_snapshot: '{"snapshot":"acme-legacy"}',
          requested_config: '{"sources":["seek"]}',
          effective_config: '{"country":"au"}',
          result_summary: '{"stage":"complete","count":6}',
          user_id: "user-acme-owner",
        },
      };

      for (const [runId, expected] of Object.entries(expectations)) {
        const row = selectRun.get(runId);
        for (const [column, value] of Object.entries(expected)) {
          if (row?.[column] !== value) {
            throw new Error(\`\${runId}.\${column} was \${row?.[column]} after reboot, expected \${value}\`);
          }
        }
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("creates tenant foreign keys for tenant-scoped core tables", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath, { readonly: true });

      function hasTenantCascade(tableName) {
        const fks = migratedDb.prepare(\`PRAGMA foreign_key_list(\${tableName})\`).all();
        return fks.some((fk) => fk.from === "tenant_id" && fk.table === "tenants" && String(fk.on_delete).toUpperCase() === "CASCADE");
      }

      const requiredTables = ["jobs", "pipeline_runs", "settings"];
      for (const tableName of requiredTables) {
        if (!hasTenantCascade(tableName)) {
          throw new Error(\`\${tableName} is missing tenant_id -> tenants(id) ON DELETE CASCADE\`);
        }
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("marks only existing workspaces for legacy onboarding migration", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const sqlite = new Database(dbPath);
      sqlite.exec(\`
        CREATE TABLE settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO settings(key, value) VALUES ('llmProvider', 'openrouter');
      \`);
      sqlite.close();

      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath, { readonly: true });
      const pending = migratedDb.prepare(
        "SELECT value FROM settings WHERE key = 'onboardingLegacyMigrationPending'",
      ).get();
      if (pending?.value !== "1") {
        throw new Error("Existing workspace was not marked for onboarding migration");
      }
      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: { ...process.env, DATA_DIR: tempDir },
        stdio: "pipe",
      },
    );
  });

  it("creates hosted usage tables with user-scoped foreign keys and indexes", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath, { readonly: true });

      function tableExists(tableName) {
        return Boolean(
          migratedDb
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
            .get(tableName),
        );
      }

      for (const tableName of ["account_subscriptions", "hosted_usage_counters", "hosted_usage_reservations"]) {
        if (!tableExists(tableName)) {
          throw new Error(\`\${tableName} was not created\`);
        }
        const fks = migratedDb.prepare(\`PRAGMA foreign_key_list(\${tableName})\`).all();
        const hasTenantCascade = fks.some((fk) => fk.from === "tenant_id" && fk.table === "tenants" && String(fk.on_delete).toUpperCase() === "CASCADE");
        const hasUserCascade = fks.some((fk) => fk.from === "user_id" && fk.table === "users" && String(fk.on_delete).toUpperCase() === "CASCADE");
        if (!hasTenantCascade || !hasUserCascade) {
          throw new Error(\`\${tableName} is missing hosted usage foreign keys\`);
        }
      }

      const counterIndexes = migratedDb.prepare("PRAGMA index_list(hosted_usage_counters)").all();
      const counterUnique = counterIndexes.find((index) => index.name === "idx_hosted_usage_counters_tenant_user_period_action_unique");
      if (!counterUnique || !counterUnique.unique) {
        throw new Error("hosted usage counter unique index missing");
      }

      const reservationIndexes = migratedDb.prepare("PRAGMA index_list(hosted_usage_reservations)").all();
      const reservationUnique = reservationIndexes.find((index) => index.name === "idx_hosted_usage_reservations_idempotency_unique");
      if (!reservationUnique || !reservationUnique.unique) {
        throw new Error("hosted usage reservation idempotency unique index missing");
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("backfills legacy PDF rows as generated", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const migrationUrl = pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href;
      await import(\`\${migrationUrl}?run=initial\`);

      const sqlite = new Database(dbPath);
      sqlite.prepare("INSERT INTO jobs(id, title, employer, job_url, pdf_path, pdf_source) VALUES (?, ?, ?, ?, ?, NULL)").run(
        "legacy-pdf-job",
        "Legacy PDF Job",
        "Acme",
        "https://example.com/legacy-pdf-job",
        "data/pdfs/resume_legacy-pdf-job.pdf",
      );
      sqlite.close();

      await import(\`\${migrationUrl}?run=backfill\`);

      const migratedDb = new Database(dbPath, { readonly: true });
      const row = migratedDb.prepare("SELECT pdf_source FROM jobs WHERE id = ?").get("legacy-pdf-job");
      if (row?.pdf_source !== "generated") {
        throw new Error(\`Expected legacy PDF source to be generated, got \${row?.pdf_source}\`);
      }
      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("adds the tracer-link composite unique index to legacy tables", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const sqlite = new Database(dbPath);
      sqlite.exec(\`
        CREATE TABLE tracer_links (
          id TEXT PRIMARY KEY,
          token TEXT NOT NULL UNIQUE,
          job_id TEXT NOT NULL,
          source_path TEXT NOT NULL,
          source_label TEXT NOT NULL,
          destination_url TEXT NOT NULL,
          destination_url_hash TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE tracer_click_events (
          id TEXT PRIMARY KEY,
          tracer_link_id TEXT NOT NULL,
          clicked_at INTEGER NOT NULL,
          is_likely_bot INTEGER NOT NULL DEFAULT 0,
          unique_fingerprint_hash TEXT
        );

        INSERT INTO tracer_links(
          id, token, job_id, source_path, source_label, destination_url,
          destination_url_hash, created_at, updated_at
        )
        VALUES
          ('link-1', 'acme-aa', 'job-1', 'basics.url.href', 'Portfolio', 'https://example.com', 'hash-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
          ('link-2', 'acme-bb', 'job-1', 'basics.url.href', 'Portfolio', 'https://example.com', 'hash-1', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z');

        INSERT INTO tracer_click_events(id, tracer_link_id, clicked_at)
        VALUES ('click-1', 'link-2', 1);
      \`);
      sqlite.close();

      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath, { readonly: true });
      const indexes = migratedDb.prepare("PRAGMA index_list(tracer_links)").all();
      const uniqueIndex = indexes.find((index) => index.name === "idx_tracer_links_tenant_user_job_source_destination_unique");
      if (!uniqueIndex || !uniqueIndex.unique) {
        throw new Error("tracer_links composite unique index missing after migration");
      }

      const linkCount = migratedDb.prepare("SELECT count(*) AS count FROM tracer_links").get();
      if (linkCount.count !== 1) {
        throw new Error(\`Expected duplicate tracer links to be merged, got \${linkCount.count}\`);
      }

      const click = migratedDb.prepare("SELECT tracer_link_id FROM tracer_click_events WHERE id = ?").get("click-1");
      if (click?.tracer_link_id !== "link-1") {
        throw new Error(\`Expected duplicate click to be reassigned to link-1, got \${click?.tracer_link_id}\`);
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("relaxes legacy NOT NULL password columns while preserving accounts", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const sqlite = new Database(dbPath);
      sqlite.exec(\`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          display_name TEXT,
          password_hash TEXT NOT NULL,
          password_salt TEXT NOT NULL,
          is_system_admin INTEGER NOT NULL DEFAULT 0,
          is_disabled INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE tenants (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE tenant_memberships (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          tenant_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'owner' CHECK(role IN ('owner', 'member')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
          UNIQUE(user_id, tenant_id)
        );

        INSERT INTO tenants(id, name, slug) VALUES ('tenant_default', 'JobOps', 'default');
        INSERT INTO users(id, username, display_name, password_hash, password_salt, is_system_admin)
        VALUES ('user-legacy', 'legacy', 'Legacy Owner', 'legacy-hash', 'legacy-salt', 1);
        INSERT INTO tenant_memberships(id, user_id, tenant_id, role)
        VALUES ('membership-legacy', 'user-legacy', 'tenant_default', 'owner');
      \`);
      sqlite.close();

      const migrationUrl = pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href;
      await import(\`\${migrationUrl}?run=initial\`);
      await import(\`\${migrationUrl}?run=rerun\`);

      const migratedDb = new Database(dbPath);
      const columns = migratedDb.prepare("PRAGMA table_info(users)").all();
      for (const columnName of ["password_hash", "password_salt"]) {
        const column = columns.find((entry) => entry.name === columnName);
        if (!column || column.notnull !== 0) {
          throw new Error(\`\${columnName} is still NOT NULL after migration\`);
        }
      }

      const user = migratedDb.prepare("SELECT username, password_hash, is_system_admin FROM users WHERE id = ?").get("user-legacy");
      if (user?.password_hash !== "legacy-hash" || user.is_system_admin !== 1) {
        throw new Error("Legacy user did not survive the rebuild");
      }

      const membership = migratedDb.prepare("SELECT tenant_id FROM tenant_memberships WHERE user_id = ?").get("user-legacy");
      if (membership?.tenant_id !== "tenant_default") {
        throw new Error("Legacy tenant membership did not survive the rebuild");
      }

      const userCount = migratedDb.prepare("SELECT count(*) AS count FROM users").get();
      if (userCount.count !== 1) {
        throw new Error(\`Expected a single user after the rebuild, got \${userCount.count}\`);
      }

      migratedDb.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-sso", "sso");

      let duplicateMessage = null;
      try {
        migratedDb.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-duplicate", "legacy");
      } catch (error) {
        duplicateMessage = error.message;
      }
      if (!duplicateMessage?.includes("UNIQUE constraint failed: users.username")) {
        throw new Error(\`Expected a username uniqueness failure, got \${duplicateMessage}\`);
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
          BASIC_AUTH_USER: "",
          BASIC_AUTH_PASSWORD: "",
        },
        stdio: "pipe",
      },
    );
  });

  it("creates sso_identities with a unique provider subject", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath);

      const fks = migratedDb.prepare("PRAGMA foreign_key_list(sso_identities)").all();
      const hasTenantCascade = fks.some((fk) => fk.from === "tenant_id" && fk.table === "tenants" && String(fk.on_delete).toUpperCase() === "CASCADE");
      const hasUserCascade = fks.some((fk) => fk.from === "user_id" && fk.table === "users" && String(fk.on_delete).toUpperCase() === "CASCADE");
      if (!hasTenantCascade || !hasUserCascade) {
        throw new Error("sso_identities is missing its foreign keys");
      }

      const indexes = migratedDb.prepare("PRAGMA index_list(sso_identities)").all();
      if (!indexes.some((index) => index.name === "idx_sso_identities_user_id")) {
        throw new Error("sso_identities user index missing");
      }

      migratedDb.prepare("INSERT INTO users(id, username) VALUES (?, ?)").run("user-1", "alice");
      migratedDb.prepare("INSERT INTO sso_identities(id, user_id, provider, issuer, subject) VALUES (?, ?, ?, ?, ?)").run(
        "identity-1",
        "user-1",
        "oidc",
        "https://id.example.com",
        "subject-1",
      );

      let duplicateFailed = false;
      try {
        migratedDb.prepare("INSERT INTO sso_identities(id, user_id, provider, issuer, subject) VALUES (?, ?, ?, ?, ?)").run(
          "identity-2",
          "user-1",
          "oidc",
          "https://id.example.com",
          "subject-1",
        );
      } catch {
        duplicateFailed = true;
      }
      if (!duplicateFailed) {
        throw new Error("sso_identities allowed a duplicate provider subject");
      }

      let unknownProviderFailed = false;
      try {
        migratedDb.prepare("INSERT INTO sso_identities(id, user_id, provider, issuer, subject) VALUES (?, ?, ?, ?, ?)").run(
          "identity-3",
          "user-1",
          "linkedin",
          "https://id.example.com",
          "subject-2",
        );
      } catch {
        unknownProviderFailed = true;
      }
      if (!unknownProviderFailed) {
        throw new Error("sso_identities accepted an unknown provider");
      }

      const stored = migratedDb.prepare("SELECT tenant_id FROM sso_identities WHERE id = ?").get("identity-1");
      if (stored?.tenant_id !== "tenant_default") {
        throw new Error(\`Expected the default tenant, got \${stored?.tenant_id}\`);
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("enforces private unique indexes when user_id is null", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath);
      migratedDb.prepare("INSERT INTO jobs(id, tenant_id, user_id, title, employer, job_url) VALUES (?, ?, NULL, ?, ?, ?)").run(
        "job-null-owner-1",
        "tenant_default",
        "Role",
        "Acme",
        "https://example.com/null-owner",
      );

      let duplicateFailed = false;
      try {
        migratedDb.prepare("INSERT INTO jobs(id, tenant_id, user_id, title, employer, job_url) VALUES (?, ?, NULL, ?, ?, ?)").run(
          "job-null-owner-2",
          "tenant_default",
          "Role",
          "Acme",
          "https://example.com/null-owner",
        );
      } catch {
        duplicateFailed = true;
      }

      if (!duplicateFailed) {
        throw new Error("jobs unique index allowed duplicate NULL user_id rows");
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });

  it("creates passkey credentials with owner foreign keys and lookup index", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath, { readonly: true });

      const fks = migratedDb.prepare("PRAGMA foreign_key_list(passkey_credentials)").all();
      const hasTenantCascade = fks.some((fk) => fk.from === "tenant_id" && fk.table === "tenants" && String(fk.on_delete).toUpperCase() === "CASCADE");
      const hasUserCascade = fks.some((fk) => fk.from === "user_id" && fk.table === "users" && String(fk.on_delete).toUpperCase() === "CASCADE");
      if (!hasTenantCascade || !hasUserCascade) {
        throw new Error("passkey_credentials is missing owner foreign keys");
      }

      const columns = migratedDb.prepare("PRAGMA table_info(passkey_credentials)").all();
      const requiredColumns = ["id", "tenant_id", "user_id", "name", "public_key", "counter", "transports", "device_type", "backed_up", "aaguid", "created_at", "updated_at", "last_used_at"];
      for (const columnName of requiredColumns) {
        if (!columns.some((column) => column.name === columnName)) {
          throw new Error(\`passkey_credentials is missing the \${columnName} column\`);
        }
      }

      const indexes = migratedDb.prepare("PRAGMA index_list(passkey_credentials)").all();
      if (!indexes.some((index) => index.name === "idx_passkey_credentials_user_id")) {
        throw new Error("passkey_credentials user_id index missing after migration");
      }

      migratedDb.close();
    `;

    execFileSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", script],
      {
        env: {
          ...process.env,
          DATA_DIR: tempDir,
        },
        stdio: "pipe",
      },
    );
  });
});
