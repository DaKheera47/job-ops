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

  it("creates all investigator tables with expected indexes and storage types", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath, { readonly: true });

      function requireTable(tableName) {
        const row = migratedDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(tableName);
        if (!row) {
          throw new Error(\`Missing table: \${tableName}\`);
        }
      }

      function requireColumnType(tableName, columnName, expectedType) {
        const columns = migratedDb.prepare(\`PRAGMA table_info(\${tableName})\`).all();
        const column = columns.find((candidate) => candidate.name === columnName);
        if (!column) {
          throw new Error(\`Missing column \${tableName}.\${columnName}\`);
        }
        if (String(column.type).toUpperCase() !== expectedType) {
          throw new Error(
            \`Expected \${tableName}.\${columnName} to be \${expectedType}, got \${column.type}\`,
          );
        }
      }

      function requireAuditTimestamps(tableName) {
        const columns = migratedDb.prepare(\`PRAGMA table_info(\${tableName})\`).all();
        for (const columnName of ["created_at", "updated_at"]) {
          const column = columns.find((candidate) => candidate.name === columnName);
          if (!column) {
            throw new Error(\`Missing audit column \${tableName}.\${columnName}\`);
          }
          if (String(column.type).toUpperCase() !== "TEXT") {
            throw new Error(\`Expected \${tableName}.\${columnName} to use TEXT storage\`);
          }
          if (!String(column.dflt_value ?? "").includes("datetime('now')")) {
            throw new Error(\`Expected \${tableName}.\${columnName} to default to datetime('now')\`);
          }
        }
      }

      function requireIndex(tableName, indexName, expectedUnique) {
        const indexes = migratedDb.prepare(\`PRAGMA index_list(\${tableName})\`).all();
        const index = indexes.find((candidate) => candidate.name === indexName);
        if (!index) {
          throw new Error(\`Missing index \${indexName} on \${tableName}\`);
        }
        if (Boolean(index.unique) !== expectedUnique) {
          throw new Error(
            \`Expected index \${indexName} unique=\${expectedUnique}, got unique=\${index.unique}\`,
          );
        }
      }

      const investigatorTables = [
        "investigator_dossiers",
        "investigator_dossier_jobs",
        "investigator_research_runs",
        "investigator_sources",
        "investigator_people",
        "investigator_salary_observations",
        "investigator_summaries",
        "investigator_timeline_events",
      ];

      for (const tableName of investigatorTables) {
        requireTable(tableName);
        requireAuditTimestamps(tableName);
      }

      requireColumnType("investigator_dossiers", "tags", "TEXT");
      requireColumnType("investigator_dossiers", "last_researched_at", "INTEGER");
      requireColumnType("investigator_research_runs", "seed_context", "TEXT");
      requireColumnType("investigator_research_runs", "started_at", "INTEGER");
      requireColumnType("investigator_research_runs", "completed_at", "INTEGER");
      requireColumnType("investigator_sources", "retrieved_at", "INTEGER");
      requireColumnType("investigator_people", "source_ids", "TEXT");
      requireColumnType("investigator_salary_observations", "observed_at", "INTEGER");
      requireColumnType("investigator_summaries", "facts_json", "TEXT");
      requireColumnType("investigator_summaries", "hypotheses_json", "TEXT");
      requireColumnType("investigator_timeline_events", "payload", "TEXT");
      requireColumnType("investigator_timeline_events", "occurred_at", "INTEGER");

      requireIndex(
        "investigator_dossiers",
        "idx_investigator_dossiers_tenant_canonical_key_unique",
        true,
      );
      requireIndex(
        "investigator_dossier_jobs",
        "idx_investigator_dossier_jobs_tenant_dossier_job_unique",
        true,
      );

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

  it("rebuilds legacy investigator timeline table to allow fetched/query events", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const sqlite = new Database(dbPath);
      sqlite.exec(\`
        CREATE TABLE tenants (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO tenants(id, name, slug) VALUES ('tenant_default', 'JobOps', 'default');

        CREATE TABLE investigator_timeline_events (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
          dossier_id TEXT NOT NULL,
          run_id TEXT,
          event_type TEXT NOT NULL CHECK(event_type IN ('dossier_created','job_linked','run_started','run_completed','run_partial_failed','run_failed','source_saved','source_reviewed','person_saved','salary_saved','summary_saved','status_changed','dossier_merged')),
          payload TEXT NOT NULL,
          occurred_at INTEGER NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
        );
        INSERT INTO investigator_timeline_events(id, tenant_id, dossier_id, event_type, payload, occurred_at)
          VALUES ('evt-legacy', 'tenant_default', 'dossier-1', 'run_started', '{}', 1);
      \`);
      sqlite.close();

      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath);
      const existing = migratedDb
        .prepare("SELECT event_type FROM investigator_timeline_events WHERE id = ?")
        .get("evt-legacy");
      if (!existing || existing.event_type !== "run_started") {
        throw new Error("Existing investigator timeline event missing after migration");
      }

      migratedDb
        .prepare(
          "INSERT INTO investigator_timeline_events(id, tenant_id, dossier_id, event_type, payload, occurred_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run("evt-new", "tenant_default", "dossier-1", "url_fetched", "{}", 2);

      migratedDb
        .prepare(
          "INSERT INTO investigator_timeline_events(id, tenant_id, dossier_id, event_type, payload, occurred_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run("evt-new-2", "tenant_default", "dossier-1", "search_queried", "{}", 3);

      const indexes = migratedDb
        .prepare("PRAGMA index_list(investigator_timeline_events)")
        .all();
      if (
        !indexes.some(
          (index) =>
            index.name === "idx_investigator_timeline_events_dossier_occurred_at",
        )
      ) {
        throw new Error("investigator timeline occurred_at index missing");
      }
      if (
        !indexes.some(
          (index) =>
            index.name === "idx_investigator_timeline_events_dossier_event_type",
        )
      ) {
        throw new Error("investigator timeline event_type index missing");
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

  it("rebuilds post-application tables to accept o365 provider", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "job-ops-migrate-"));
    const script = `
      import { join } from "node:path";
      import { pathToFileURL } from "node:url";
      import Database from "better-sqlite3";

      const dbPath = join(process.env.DATA_DIR, "jobs.db");
      const sqlite = new Database(dbPath);

      // Seed an older schema with CHECK(provider IN ('gmail', 'imap'))
      sqlite.exec(\`
        CREATE TABLE tenants (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO tenants(id, name, slug) VALUES ('tenant_default', 'JobOps', 'default');

        CREATE TABLE post_application_integrations (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
          provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap')),
          account_key TEXT NOT NULL DEFAULT 'default',
          display_name TEXT,
          status TEXT NOT NULL DEFAULT 'disconnected',
          credentials TEXT,
          last_connected_at INTEGER,
          last_synced_at INTEGER,
          last_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(tenant_id, provider, account_key),
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
        );
        INSERT INTO post_application_integrations(id, provider, status)
          VALUES ('int-1', 'gmail', 'connected');
      \`);
      sqlite.close();

      await import(pathToFileURL(join(process.cwd(), "src/server/db/migrate.ts")).href);

      const migratedDb = new Database(dbPath);

      // Existing gmail row must survive
      const gmail = migratedDb.prepare(
        "SELECT provider, status FROM post_application_integrations WHERE id = ?"
      ).get("int-1");
      if (!gmail || gmail.provider !== "gmail" || gmail.status !== "connected") {
        throw new Error("Existing gmail integration lost after migration");
      }

      // Inserting o365 must now succeed
      migratedDb.prepare(
        "INSERT INTO post_application_integrations(id, provider, status) VALUES (?, ?, ?)"
      ).run("int-2", "o365", "connected");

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
