/**
 * Database migration script - creates tables if they don't exist.
 */

import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { getDataDir } from "../config/dataDir";

// Database path - can be overridden via env for Docker
const DB_PATH = join(getDataDir(), "jobs.db");

// Ensure data directory exists
const dataDir = dirname(DB_PATH);
if (!existsSync(dataDir)) {
  mkdirSync(dataDir, { recursive: true });
}

const sqlite = new Database(DB_PATH);
const DEFAULT_TENANT_ID = "tenant_default";
const DEFAULT_TENANT_NAME = "JobOps";
const DEFAULT_TENANT_SLUG = "default";

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function tableHasColumn(tableName: string, columnName: string): boolean {
  const columns = sqlite
    .prepare(`PRAGMA table_info(${tableName})`)
    .all() as Array<{ name: string }>;
  return columns.some((column) => column.name === columnName);
}

function tableExists(tableName: string): boolean {
  const row = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function rebuildAccountSubscriptionsKey(): void {
  if (!tableExists("account_subscriptions")) return;
  const userIdIsPrimaryKey = (
    sqlite.prepare("PRAGMA table_info(account_subscriptions)").all() as Array<{
      name: string;
      pk: number;
    }>
  ).some((column) => column.name === "user_id" && column.pk > 0);
  if (!userIdIsPrimaryKey) return;

  sqlite.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE account_subscriptions_new (
      user_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      stripe_customer_id TEXT NOT NULL UNIQUE,
      stripe_subscription_id TEXT UNIQUE,
      stripe_subscription_created_at INTEGER,
      stripe_price_id TEXT,
      stripe_status TEXT,
      current_period_end INTEGER,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
      UNIQUE(tenant_id, user_id)
    );
    INSERT OR IGNORE INTO account_subscriptions_new
      (user_id, tenant_id, stripe_customer_id, stripe_subscription_id,
       stripe_subscription_created_at, stripe_price_id, stripe_status,
       current_period_end, cancel_at_period_end, created_at, updated_at)
    SELECT user_id, tenant_id, stripe_customer_id, stripe_subscription_id,
      stripe_subscription_created_at, stripe_price_id, stripe_status,
      current_period_end, cancel_at_period_end, created_at, updated_at
    FROM account_subscriptions;
    DROP TABLE account_subscriptions;
    ALTER TABLE account_subscriptions_new RENAME TO account_subscriptions;
    PRAGMA foreign_keys = ON;
  `);
}

function addTenantColumn(tableName: string): void {
  if (!tableExists(tableName) || tableHasColumn(tableName, "tenant_id")) {
    return;
  }
  sqlite.exec(
    `ALTER TABLE ${tableName} ADD COLUMN tenant_id TEXT NOT NULL DEFAULT ${sqlString(DEFAULT_TENANT_ID)}`,
  );
}

function addUserColumn(tableName: string): void {
  if (!tableExists(tableName) || tableHasColumn(tableName, "user_id")) {
    return;
  }
  sqlite.exec(`ALTER TABLE ${tableName} ADD COLUMN user_id TEXT`);
}

function tenantOwnerFor(tableName: string): string {
  return `(SELECT tenant_memberships.user_id
    FROM tenant_memberships
    WHERE tenant_memberships.tenant_id = ${tableName}.tenant_id
    ORDER BY CASE tenant_memberships.role WHEN 'owner' THEN 0 ELSE 1 END,
      tenant_memberships.created_at ASC,
      tenant_memberships.user_id ASC
    LIMIT 1)`;
}

function backfillUserFromTenantOwner(tableName: string): void {
  if (
    !tableExists(tableName) ||
    !tableHasColumn(tableName, "tenant_id") ||
    !tableHasColumn(tableName, "user_id")
  ) {
    return;
  }

  sqlite.exec(`
    UPDATE ${tableName}
    SET user_id = COALESCE(user_id, ${tenantOwnerFor(tableName)})
    WHERE user_id IS NULL
  `);
}

function backfillUserFromParent(args: {
  tableName: string;
  parentTableName: string;
  localColumnName: string;
  parentColumnName: string;
}): void {
  if (
    !tableExists(args.tableName) ||
    !tableExists(args.parentTableName) ||
    !tableHasColumn(args.tableName, "user_id") ||
    !tableHasColumn(args.parentTableName, "user_id") ||
    !tableHasColumn(args.tableName, args.localColumnName) ||
    !tableHasColumn(args.parentTableName, args.parentColumnName)
  ) {
    return;
  }

  sqlite.exec(`
    UPDATE ${args.tableName}
    SET user_id = (
      SELECT ${args.parentTableName}.user_id
      FROM ${args.parentTableName}
      WHERE ${args.parentTableName}.${args.parentColumnName} =
        ${args.tableName}.${args.localColumnName}
      LIMIT 1
    )
    WHERE user_id IS NULL
      AND EXISTS (
        SELECT 1
        FROM ${args.parentTableName}
        WHERE ${args.parentTableName}.${args.parentColumnName} =
          ${args.tableName}.${args.localColumnName}
          AND ${args.parentTableName}.user_id IS NOT NULL
      )
  `);
}

function hashPasswordSync(password: string): {
  passwordHash: string;
  passwordSalt: string;
} {
  const passwordSalt = randomBytes(16).toString("base64url");
  const passwordHash = scryptSync(password, passwordSalt, 64).toString(
    "base64url",
  );
  return { passwordHash, passwordSalt };
}

const pipelineRunsHasConfigSnapshot = tableHasColumn(
  "pipeline_runs",
  "config_snapshot",
);
const pipelineRunsHasTenantId = tableHasColumn("pipeline_runs", "tenant_id");
const jobsHasPdfRegenerating = tableHasColumn("jobs", "pdf_regenerating");
const jobsHasJobBrief = tableHasColumn("jobs", "job_brief");
const shouldAddInvestigatorDossiersArchivedAt =
  tableExists("investigator_dossiers") &&
  !tableHasColumn("investigator_dossiers", "archived_at");
const watchlistJobStatesHasUserId = tableHasColumn(
  "watchlist_job_states",
  "user_id",
);

const migrations = [
  `CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `INSERT OR IGNORE INTO tenants(id, name, slug, created_at, updated_at)
   VALUES (${sqlString(DEFAULT_TENANT_ID)}, ${sqlString(DEFAULT_TENANT_NAME)}, ${sqlString(DEFAULT_TENANT_SLUG)}, datetime('now'), datetime('now'))`,

  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT,
    password_hash TEXT,
    password_salt TEXT,
    is_system_admin INTEGER NOT NULL DEFAULT 0,
    is_disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS tenant_memberships (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner' CHECK(role IN ('owner', 'member')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(user_id, tenant_id)
  )`,

  `CREATE TABLE IF NOT EXISTS account_subscriptions (
    user_id TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    stripe_customer_id TEXT NOT NULL UNIQUE,
    stripe_subscription_id TEXT UNIQUE,
    stripe_subscription_created_at INTEGER,
    stripe_price_id TEXT,
    stripe_status TEXT,
    current_period_end INTEGER,
    cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id)
  )`,

  `CREATE TABLE IF NOT EXISTS hosted_usage_counters (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    period TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('job_search', 'pipeline_run', 'tailoring', 'ghostwriter', 'pdf_export')),
    used_units INTEGER NOT NULL DEFAULT 0,
    reserved_units INTEGER NOT NULL DEFAULT 0,
    limit_units INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id, period, action)
  )`,

  `CREATE TABLE IF NOT EXISTS hosted_usage_reservations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    period TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('job_search', 'pipeline_run', 'tailoring', 'ghostwriter', 'pdf_export')),
    reserved_units INTEGER NOT NULL,
    used_units INTEGER NOT NULL DEFAULT 0,
    refunded_units INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved', 'settled', 'refunded')),
    idempotency_key TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    source TEXT NOT NULL DEFAULT 'gradcracker',
    source_job_id TEXT,
    job_url_direct TEXT,
    date_posted TEXT,
    job_type TEXT,
    salary_source TEXT,
    salary_interval TEXT,
    salary_min_amount REAL,
    salary_max_amount REAL,
    salary_currency TEXT,
    is_remote INTEGER,
    job_level TEXT,
    job_function TEXT,
    listing_type TEXT,
    emails TEXT,
    company_industry TEXT,
    company_logo TEXT,
    company_url_direct TEXT,
    company_addresses TEXT,
    company_num_employees TEXT,
    company_revenue TEXT,
    company_description TEXT,
    skills TEXT,
    experience_range TEXT,
    company_rating REAL,
    company_reviews_count INTEGER,
    vacancy_count INTEGER,
    work_from_home_type TEXT,
    title TEXT NOT NULL,
    employer TEXT NOT NULL,
    employer_url TEXT,
    job_url TEXT NOT NULL,
    application_link TEXT,
    disciplines TEXT,
    deadline TEXT,
    salary TEXT,
    location TEXT,
    location_evidence TEXT,
    degree_required TEXT,
    starting TEXT,
    job_description TEXT,
    status TEXT NOT NULL DEFAULT 'discovered' CHECK(status IN ('discovered', 'processing', 'ready', 'applied', 'in_progress', 'skipped', 'expired')),
    outcome TEXT,
    closed_at INTEGER,
    suitability_score REAL,
    suitability_reason TEXT,
    job_brief TEXT,
    tailored_summary TEXT,
    tailored_headline TEXT,
    tailored_skills TEXT,
    selected_project_ids TEXT,
    pdf_path TEXT,
    pdf_source TEXT CHECK(pdf_source IN ('generated', 'uploaded')),
    pdf_regenerating INTEGER NOT NULL DEFAULT 0,
    pdf_fingerprint TEXT,
    pdf_generated_at TEXT,
    tracer_links_enabled INTEGER NOT NULL DEFAULT 0,
    discovered_at TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at TEXT,
    ready_at TEXT,
    applied_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS pipeline_runs (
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
  )`,

  `CREATE TABLE IF NOT EXISTS settings (
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(tenant_id, key),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS watchlist_job_states (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_job_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ignored' CHECK(state IN ('ignored', 'moved_to_workspace')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id, source, source_job_id)
  )`,

  `CREATE TABLE IF NOT EXISTS watchlist_checks (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT NOT NULL,
    last_checked_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id)
  )`,

  `CREATE TABLE IF NOT EXISTS watchlist_seen_jobs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_job_id TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id, source, source_job_id)
  )`,

  `CREATE TABLE IF NOT EXISTS watchlist_selected_sources (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT NOT NULL,
    catalog_source_id TEXT,
    label TEXT NOT NULL,
    careers_url TEXT NOT NULL,
    cxs_jobs_url TEXT,
    source_type TEXT NOT NULL,
    is_custom INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id, sort_order),
    UNIQUE(tenant_id, user_id, careers_url)
  )`,

  `CREATE TABLE IF NOT EXISTS analytics_install_state (
    id TEXT PRIMARY KEY,
    distinct_id TEXT NOT NULL,
    installed_at TEXT NOT NULL,
    raw_event_replay_version INTEGER NOT NULL DEFAULT 0,
    raw_event_replay_completed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS analytics_server_event_replays (
    event_key TEXT PRIMARY KEY,
    event_name TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    claimed_at INTEGER,
    reported_at INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE INDEX IF NOT EXISTS idx_analytics_server_event_replays_event_name
    ON analytics_server_event_replays(event_name)`,

  `CREATE INDEX IF NOT EXISTS idx_analytics_server_event_replays_occurred_at
    ON analytics_server_event_replays(occurred_at)`,

  `CREATE TABLE IF NOT EXISTS analytics_milestones (
    milestone TEXT PRIMARY KEY,
    first_seen_at INTEGER NOT NULL,
    first_session_id TEXT,
    reported_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,

  `CREATE INDEX IF NOT EXISTS idx_analytics_milestones_first_seen_at
    ON analytics_milestones(first_seen_at)`,

  `CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    user_id TEXT,
    tenant_id TEXT,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires_at
    ON auth_sessions(expires_at)`,

  `CREATE INDEX IF NOT EXISTS idx_auth_sessions_revoked_at
    ON auth_sessions(revoked_at)`,

  `CREATE TABLE IF NOT EXISTS sso_identities (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('google', 'github', 'oidc')),
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT,
    display_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(provider, issuer, subject),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,

  `CREATE INDEX IF NOT EXISTS idx_sso_identities_user_id
    ON sso_identities(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_hosted_usage_counters_tenant_user_period
    ON hosted_usage_counters(tenant_id, user_id, period)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_hosted_usage_counters_tenant_user_period_action_unique
    ON hosted_usage_counters(tenant_id, user_id, period, action)`,
  `CREATE INDEX IF NOT EXISTS idx_hosted_usage_reservations_tenant_user_period
    ON hosted_usage_reservations(tenant_id, user_id, period)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_hosted_usage_reservations_idempotency_unique
    ON hosted_usage_reservations(tenant_id, user_id, period, action, idempotency_key)`,

  `CREATE TABLE IF NOT EXISTS pipeline_search_presets (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    last_used_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id, name)
  )`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_pipeline_search_presets_tenant_user_name_unique
    ON pipeline_search_presets(tenant_id, user_id, name)`,

  `CREATE INDEX IF NOT EXISTS idx_pipeline_search_presets_tenant_user_updated
    ON pipeline_search_presets(tenant_id, user_id, updated_at)`,

  `CREATE TABLE IF NOT EXISTS design_resume_documents (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    title TEXT NOT NULL,
    resume_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    source_resume_id TEXT,
    source_mode TEXT CHECK(source_mode IN ('v4', 'v5')),
    imported_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS design_resume_assets (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    document_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'picture' CHECK(kind IN ('picture')),
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    storage_path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (document_id) REFERENCES design_resume_documents(id) ON DELETE CASCADE
  )`,

  `CREATE INDEX IF NOT EXISTS idx_design_resume_assets_document_id
    ON design_resume_assets(document_id)`,

  `CREATE TABLE IF NOT EXISTS job_documents (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    job_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    media_type TEXT,
    byte_size INTEGER NOT NULL,
    storage_path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE INDEX IF NOT EXISTS idx_job_documents_job_id
    ON job_documents(job_id)`,

  `CREATE INDEX IF NOT EXISTS idx_job_documents_tenant_job_id
    ON job_documents(tenant_id, job_id)`,

  `CREATE TABLE IF NOT EXISTS job_chat_threads (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    job_id TEXT NOT NULL,
    title TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_message_at TEXT,
    active_root_message_id TEXT,
    selected_note_ids TEXT NOT NULL DEFAULT '[]',
    selected_email_ids TEXT NOT NULL DEFAULT '[]',
    selected_document_ids TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS job_chat_messages (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    thread_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('system', 'user', 'assistant', 'tool')),
    content TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'partial' CHECK(status IN ('complete', 'partial', 'cancelled', 'failed')),
    tokens_in INTEGER,
    tokens_out INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    replaces_message_id TEXT,
    parent_message_id TEXT,
    active_child_id TEXT,
    attachments TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (thread_id) REFERENCES job_chat_threads(id) ON DELETE CASCADE,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS job_chat_runs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    thread_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'cancelled', 'failed')),
    model TEXT,
    provider TEXT,
    error_code TEXT,
    error_message TEXT,
    started_at INTEGER NOT NULL,
    completed_at INTEGER,
    request_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (thread_id) REFERENCES job_chat_threads(id) ON DELETE CASCADE,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS stage_events (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    application_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    group_id TEXT,
    from_stage TEXT,
    to_stage TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    metadata TEXT,
    outcome TEXT,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (application_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    application_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    due_date INTEGER,
    is_completed INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (application_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS job_notes (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    job_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE INDEX IF NOT EXISTS idx_job_notes_job_updated
    ON job_notes(job_id, updated_at)`,

  `CREATE TABLE IF NOT EXISTS interviews (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    application_id TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    duration_mins INTEGER,
    type TEXT NOT NULL,
    outcome TEXT,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (application_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS post_application_integrations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
    account_key TEXT NOT NULL DEFAULT 'default',
    display_name TEXT,
    status TEXT NOT NULL DEFAULT 'disconnected' CHECK(status IN ('disconnected', 'connected', 'error')),
    credentials TEXT,
    last_connected_at INTEGER,
    last_synced_at INTEGER,
    last_error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(tenant_id, provider, account_key),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS post_application_sync_runs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
    account_key TEXT NOT NULL DEFAULT 'default',
    integration_id TEXT,
    status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
    started_at INTEGER NOT NULL,
    completed_at INTEGER,
    messages_discovered INTEGER NOT NULL DEFAULT 0,
    messages_relevant INTEGER NOT NULL DEFAULT 0,
    messages_classified INTEGER NOT NULL DEFAULT 0,
    messages_matched INTEGER NOT NULL DEFAULT 0,
    messages_approved INTEGER NOT NULL DEFAULT 0,
    messages_denied INTEGER NOT NULL DEFAULT 0,
    messages_errored INTEGER NOT NULL DEFAULT 0,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (integration_id) REFERENCES post_application_integrations(id) ON DELETE SET NULL
  )`,

  `CREATE TABLE IF NOT EXISTS post_application_messages (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
    account_key TEXT NOT NULL DEFAULT 'default',
    integration_id TEXT,
    sync_run_id TEXT,
    external_message_id TEXT NOT NULL,
    external_thread_id TEXT,
    from_address TEXT NOT NULL DEFAULT '',
    from_domain TEXT,
    sender_name TEXT,
    subject TEXT NOT NULL DEFAULT '',
    received_at INTEGER NOT NULL,
    snippet TEXT NOT NULL DEFAULT '',
    classification_label TEXT,
    classification_confidence REAL,
    classification_payload TEXT,
    relevance_llm_score REAL,
    relevance_decision TEXT NOT NULL DEFAULT 'needs_llm' CHECK(relevance_decision IN ('relevant', 'not_relevant', 'needs_llm')),
    match_confidence INTEGER,
    message_type TEXT NOT NULL DEFAULT 'other' CHECK(message_type IN ('interview', 'rejection', 'offer', 'update', 'other')),
    stage_event_payload TEXT,
    processing_status TEXT NOT NULL DEFAULT 'pending_user' CHECK(processing_status IN ('auto_linked', 'pending_user', 'manual_linked', 'ignored')),
    matched_job_id TEXT,
    decided_at INTEGER,
    decided_by TEXT,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (integration_id) REFERENCES post_application_integrations(id) ON DELETE SET NULL,
    FOREIGN KEY (sync_run_id) REFERENCES post_application_sync_runs(id) ON DELETE SET NULL,
    FOREIGN KEY (matched_job_id) REFERENCES jobs(id) ON DELETE SET NULL,
    UNIQUE(tenant_id, provider, account_key, external_message_id)
  )`,

  `CREATE TABLE IF NOT EXISTS tracer_links (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    token TEXT NOT NULL UNIQUE,
    job_id TEXT NOT NULL,
    source_path TEXT NOT NULL,
    source_label TEXT NOT NULL,
    destination_url TEXT NOT NULL,
    destination_url_hash TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, job_id, source_path, destination_url_hash)
  )`,

  `CREATE TABLE IF NOT EXISTS tracer_click_events (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    tracer_link_id TEXT NOT NULL,
    clicked_at INTEGER NOT NULL,
    request_id TEXT,
    is_likely_bot INTEGER NOT NULL DEFAULT 0,
    device_type TEXT NOT NULL DEFAULT 'unknown',
    ua_family TEXT NOT NULL DEFAULT 'unknown',
    os_family TEXT NOT NULL DEFAULT 'unknown',
    referrer_host TEXT,
    ip_hash TEXT,
    unique_fingerprint_hash TEXT,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (tracer_link_id) REFERENCES tracer_links(id) ON DELETE CASCADE
  )`,

  // Rename settings key: webhookUrl -> pipelineWebhookUrl (safe to re-run)
  `INSERT OR REPLACE INTO settings(key, value, created_at, updated_at)
   SELECT 'pipelineWebhookUrl', value, created_at, updated_at FROM settings WHERE key = 'webhookUrl'`,
  `DELETE FROM settings WHERE key = 'webhookUrl'`,
  // Drop legacy settings keys that are no longer read by the app.
  `DELETE FROM settings
   WHERE key IN (
     'jobspyHoursOld',
     'jobspySites',
     'jobspyLinkedinFetchDescription',
     'jobspyIsRemote',
     'openrouterApiKey'
   )`,

  // Add source column for existing databases (safe to skip if already present)
  `ALTER TABLE jobs ADD COLUMN source TEXT NOT NULL DEFAULT 'gradcracker'`,
  `UPDATE jobs SET source = 'gradcracker' WHERE source IS NULL OR source = ''`,

  // Add JobSpy columns for existing databases (safe to skip if already present)
  `ALTER TABLE jobs ADD COLUMN source_job_id TEXT`,
  `ALTER TABLE jobs ADD COLUMN job_url_direct TEXT`,
  `ALTER TABLE jobs ADD COLUMN date_posted TEXT`,
  `ALTER TABLE jobs ADD COLUMN job_type TEXT`,
  `ALTER TABLE jobs ADD COLUMN salary_source TEXT`,
  `ALTER TABLE jobs ADD COLUMN salary_interval TEXT`,
  `ALTER TABLE jobs ADD COLUMN salary_min_amount REAL`,
  `ALTER TABLE jobs ADD COLUMN salary_max_amount REAL`,
  `ALTER TABLE jobs ADD COLUMN salary_currency TEXT`,
  `ALTER TABLE jobs ADD COLUMN is_remote INTEGER`,
  `ALTER TABLE jobs ADD COLUMN job_level TEXT`,
  `ALTER TABLE jobs ADD COLUMN job_function TEXT`,
  `ALTER TABLE jobs ADD COLUMN listing_type TEXT`,
  `ALTER TABLE jobs ADD COLUMN emails TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_industry TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_logo TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_url_direct TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_addresses TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_num_employees TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_revenue TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_description TEXT`,
  `ALTER TABLE jobs ADD COLUMN skills TEXT`,
  `ALTER TABLE jobs ADD COLUMN experience_range TEXT`,
  `ALTER TABLE jobs ADD COLUMN company_rating REAL`,
  `ALTER TABLE jobs ADD COLUMN company_reviews_count INTEGER`,
  `ALTER TABLE jobs ADD COLUMN vacancy_count INTEGER`,
  `ALTER TABLE jobs ADD COLUMN work_from_home_type TEXT`,
  `ALTER TABLE jobs ADD COLUMN location_evidence TEXT`,
  `ALTER TABLE jobs ADD COLUMN selected_project_ids TEXT`,
  `ALTER TABLE jobs ADD COLUMN tailored_headline TEXT`,
  `ALTER TABLE jobs ADD COLUMN tailored_skills TEXT`,
  `ALTER TABLE jobs ADD COLUMN tracer_links_enabled INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE jobs ADD COLUMN pdf_source TEXT CHECK(pdf_source IN ('generated', 'uploaded'))`,
  `ALTER TABLE jobs ADD COLUMN pdf_regenerating INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE jobs ADD COLUMN pdf_fingerprint TEXT`,
  `ALTER TABLE jobs ADD COLUMN pdf_generated_at TEXT`,

  // Add sponsor match columns for visa sponsor matching feature
  `ALTER TABLE jobs ADD COLUMN sponsor_match_score REAL`,
  `ALTER TABLE jobs ADD COLUMN sponsor_match_names TEXT`,
  `ALTER TABLE jobs ADD COLUMN job_brief TEXT`,

  // Add application tracking columns
  `ALTER TABLE jobs ADD COLUMN outcome TEXT`,
  `ALTER TABLE jobs ADD COLUMN closed_at INTEGER`,
  `ALTER TABLE jobs ADD COLUMN ready_at TEXT`,
  `ALTER TABLE stage_events ADD COLUMN outcome TEXT`,
  `ALTER TABLE stage_events ADD COLUMN title TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE stage_events ADD COLUMN group_id TEXT`,
  `UPDATE jobs
   SET ready_at = COALESCE(ready_at, updated_at)
   WHERE status = 'ready' AND ready_at IS NULL`,

  // Smart-router columns for existing databases.
  `ALTER TABLE post_application_messages ADD COLUMN match_confidence INTEGER`,
  `ALTER TABLE post_application_messages ADD COLUMN message_type TEXT NOT NULL DEFAULT 'other' CHECK(message_type IN ('interview', 'rejection', 'offer', 'update', 'other'))`,
  `ALTER TABLE post_application_messages ADD COLUMN stage_event_payload TEXT`,
  `ALTER TABLE post_application_messages ADD COLUMN processing_status TEXT NOT NULL DEFAULT 'pending_user' CHECK(processing_status IN ('auto_linked', 'pending_user', 'manual_linked', 'ignored'))`,
  `UPDATE post_application_messages
   SET match_confidence = CAST(round(COALESCE(relevance_llm_score, 0)) AS INTEGER)
   WHERE match_confidence IS NULL`,
  `UPDATE post_application_messages
   SET message_type = CASE
      WHEN lower(COALESCE(classification_label, '')) LIKE '%interview%' THEN 'interview'
      WHEN lower(COALESCE(classification_label, '')) LIKE '%offer%' THEN 'offer'
      WHEN lower(COALESCE(classification_label, '')) LIKE '%reject%' THEN 'rejection'
      WHEN lower(COALESCE(classification_label, '')) IN ('false positive', 'did not apply - inbound request') THEN 'other'
      ELSE 'update'
   END`,
  `UPDATE post_application_messages
   SET processing_status = CASE
      WHEN review_status = 'approved' THEN 'manual_linked'
      WHEN review_status IN ('pending_review', 'no_reliable_match') THEN 'pending_user'
      ELSE 'ignored'
   END`,
  `DROP TABLE IF EXISTS post_application_message_candidates`,
  `DROP TABLE IF EXISTS post_application_message_links`,

  // Protect child tables (stage_events/tasks/interviews) during parent table rebuilds.
  // Without this, dropping/replacing `jobs` can cascade-delete historical stage data.
  `PRAGMA foreign_keys = OFF`,

  // Ensure pipeline_runs status supports "cancelled" for existing databases.
  `CREATE TABLE IF NOT EXISTS pipeline_runs_new (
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
  )`,
  pipelineRunsHasConfigSnapshot
    ? `INSERT OR REPLACE INTO pipeline_runs_new (id, tenant_id, started_at, completed_at, status, jobs_discovered, jobs_processed, error_message, config_snapshot, requested_config, effective_config, result_summary)
   SELECT id, ${pipelineRunsHasTenantId ? `COALESCE(tenant_id, ${sqlString(DEFAULT_TENANT_ID)})` : sqlString(DEFAULT_TENANT_ID)}, started_at, completed_at, status, jobs_discovered, jobs_processed, error_message, config_snapshot, NULL, NULL, NULL
   FROM pipeline_runs`
    : `INSERT OR REPLACE INTO pipeline_runs_new (id, tenant_id, started_at, completed_at, status, jobs_discovered, jobs_processed, error_message, config_snapshot, requested_config, effective_config, result_summary)
   SELECT id, ${sqlString(DEFAULT_TENANT_ID)}, started_at, completed_at, status, jobs_discovered, jobs_processed, error_message, NULL, NULL, NULL, NULL
   FROM pipeline_runs`,
  `DROP TABLE IF EXISTS pipeline_runs`,
  `ALTER TABLE pipeline_runs_new RENAME TO pipeline_runs`,

  // Ensure jobs status supports "in_progress" for existing databases.
  `CREATE TABLE IF NOT EXISTS jobs_new (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    source TEXT NOT NULL DEFAULT 'gradcracker',
    source_job_id TEXT,
    job_url_direct TEXT,
    date_posted TEXT,
    job_type TEXT,
    salary_source TEXT,
    salary_interval TEXT,
    salary_min_amount REAL,
    salary_max_amount REAL,
    salary_currency TEXT,
    is_remote INTEGER,
    job_level TEXT,
    job_function TEXT,
    listing_type TEXT,
    emails TEXT,
    company_industry TEXT,
    company_logo TEXT,
    company_url_direct TEXT,
    company_addresses TEXT,
    company_num_employees TEXT,
    company_revenue TEXT,
    company_description TEXT,
    skills TEXT,
    experience_range TEXT,
    company_rating REAL,
    company_reviews_count INTEGER,
    vacancy_count INTEGER,
    work_from_home_type TEXT,
    title TEXT NOT NULL,
    employer TEXT NOT NULL,
    employer_url TEXT,
    job_url TEXT NOT NULL,
    application_link TEXT,
    disciplines TEXT,
    deadline TEXT,
    salary TEXT,
    location TEXT,
    location_evidence TEXT,
    degree_required TEXT,
    starting TEXT,
    job_description TEXT,
    status TEXT NOT NULL DEFAULT 'discovered' CHECK(status IN ('discovered', 'processing', 'ready', 'applied', 'in_progress', 'skipped', 'expired')),
    outcome TEXT,
    closed_at INTEGER,
    suitability_score REAL,
    suitability_reason TEXT,
    job_brief TEXT,
    tailored_summary TEXT,
    tailored_headline TEXT,
    tailored_skills TEXT,
    selected_project_ids TEXT,
    pdf_path TEXT,
    pdf_source TEXT CHECK(pdf_source IN ('generated', 'uploaded')),
    pdf_regenerating INTEGER NOT NULL DEFAULT 0,
    pdf_fingerprint TEXT,
    pdf_generated_at TEXT,
    tracer_links_enabled INTEGER NOT NULL DEFAULT 0,
    sponsor_match_score REAL,
    sponsor_match_names TEXT,
    discovered_at TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at TEXT,
    ready_at TEXT,
    applied_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,
  `INSERT OR REPLACE INTO jobs_new (
    id, tenant_id, source, source_job_id, job_url_direct, date_posted, job_type, salary_source, salary_interval,
    salary_min_amount, salary_max_amount, salary_currency, is_remote, job_level, job_function, listing_type,
    emails, company_industry, company_logo, company_url_direct, company_addresses, company_num_employees,
    company_revenue, company_description, skills, experience_range, company_rating, company_reviews_count,
    vacancy_count, work_from_home_type, title, employer, employer_url, job_url, application_link, disciplines,
    deadline, salary, location, location_evidence, degree_required, starting, job_description, status, outcome, closed_at,
    suitability_score, suitability_reason, job_brief, tailored_summary, tailored_headline, tailored_skills,
    selected_project_ids, pdf_path, pdf_source, pdf_regenerating, pdf_fingerprint, pdf_generated_at, tracer_links_enabled, sponsor_match_score, sponsor_match_names, discovered_at, processed_at,
    ready_at,
    applied_at, created_at, updated_at
  )
  SELECT
    id, ${tableHasColumn("jobs", "tenant_id") ? `COALESCE(tenant_id, ${sqlString(DEFAULT_TENANT_ID)})` : sqlString(DEFAULT_TENANT_ID)}, source, source_job_id, job_url_direct, date_posted, job_type, salary_source, salary_interval,
    salary_min_amount, salary_max_amount, salary_currency, is_remote, job_level, job_function, listing_type,
    emails, company_industry, company_logo, company_url_direct, company_addresses, company_num_employees,
    company_revenue, company_description, skills, experience_range, company_rating, company_reviews_count,
    vacancy_count, work_from_home_type, title, employer, employer_url, job_url, application_link, disciplines,
    deadline, salary, location, location_evidence, degree_required, starting, job_description, status, outcome, closed_at,
    suitability_score, suitability_reason, ${jobsHasJobBrief ? "job_brief" : "NULL"}, tailored_summary, tailored_headline, tailored_skills,
    selected_project_ids, pdf_path, pdf_source, ${jobsHasPdfRegenerating ? "pdf_regenerating" : "0"}, pdf_fingerprint, pdf_generated_at, tracer_links_enabled, sponsor_match_score, sponsor_match_names, discovered_at, processed_at,
    ready_at,
    applied_at, created_at, updated_at
  FROM jobs`,
  `DROP TABLE IF EXISTS jobs`,
  `ALTER TABLE jobs_new RENAME TO jobs`,
  `DROP TABLE IF EXISTS watchlist_job_states_new`,
  `CREATE TABLE watchlist_job_states_new (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT NOT NULL,
    source TEXT NOT NULL,
    source_job_id TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ignored' CHECK(state IN ('ignored', 'moved_to_workspace')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, user_id, source, source_job_id)
  )`,
  `INSERT OR IGNORE INTO watchlist_job_states_new (
    id, tenant_id, user_id, source, source_job_id, state, created_at, updated_at
  )
  SELECT
    ${
      watchlistJobStatesHasUserId
        ? "watchlist_job_states.id"
        : "lower(hex(randomblob(16)))"
    },
    watchlist_job_states.tenant_id,
    ${
      watchlistJobStatesHasUserId
        ? "watchlist_job_states.user_id"
        : "tenant_owners.user_id"
    },
    watchlist_job_states.source,
    watchlist_job_states.source_job_id,
    watchlist_job_states.state,
    watchlist_job_states.created_at,
    watchlist_job_states.updated_at
  FROM watchlist_job_states
  ${
    watchlistJobStatesHasUserId
      ? ""
      : "JOIN (SELECT tenant_id, MIN(user_id) AS user_id FROM tenant_memberships GROUP BY tenant_id) AS tenant_owners ON tenant_owners.tenant_id = watchlist_job_states.tenant_id"
  }`,
  `DROP TABLE IF EXISTS watchlist_job_states`,
  `ALTER TABLE watchlist_job_states_new RENAME TO watchlist_job_states`,
  `UPDATE jobs
   SET pdf_source = 'generated'
   WHERE pdf_path IS NOT NULL
     AND pdf_source IS NULL`,
  `PRAGMA foreign_keys = ON`,

  `CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_tenant_job_url_unique ON jobs(tenant_id, job_url)`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_tenant_status ON jobs(tenant_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_discovered_at ON jobs(discovered_at)`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_status_discovered_at ON jobs(status, discovered_at)`,
  `CREATE INDEX IF NOT EXISTS idx_watchlist_job_states_tenant_user_state ON watchlist_job_states(tenant_id, user_id, state)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_job_states_tenant_user_source_job_unique ON watchlist_job_states(tenant_id, user_id, source, source_job_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_checks_tenant_user_unique ON watchlist_checks(tenant_id, user_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_watchlist_seen_jobs_tenant_user_source_job_unique ON watchlist_seen_jobs(tenant_id, user_id, source, source_job_id)`,
  `CREATE INDEX IF NOT EXISTS idx_watchlist_seen_jobs_tenant_user_last_seen ON watchlist_seen_jobs(tenant_id, user_id, last_seen_at)`,
  `CREATE INDEX IF NOT EXISTS idx_watchlist_selected_sources_tenant_user ON watchlist_selected_sources(tenant_id, user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_pipeline_runs_started_at ON pipeline_runs(started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_stage_events_application_id ON stage_events(application_id)`,
  `CREATE INDEX IF NOT EXISTS idx_stage_events_occurred_at ON stage_events(occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_application_id ON tasks(application_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tasks_due_date ON tasks(due_date)`,
  `CREATE INDEX IF NOT EXISTS idx_interviews_application_id ON interviews(application_id)`,
  `CREATE INDEX IF NOT EXISTS idx_post_app_sync_runs_provider_account_started_at ON post_application_sync_runs(provider, account_key, started_at)`,
  `CREATE INDEX IF NOT EXISTS idx_post_app_messages_provider_account_processing_status ON post_application_messages(provider, account_key, processing_status)`,
  `CREATE INDEX IF NOT EXISTS idx_job_chat_threads_job_updated ON job_chat_threads(job_id, updated_at)`,
  `CREATE INDEX IF NOT EXISTS idx_job_chat_messages_thread_created ON job_chat_messages(thread_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_job_chat_runs_thread_status ON job_chat_runs(thread_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_tracer_links_token ON tracer_links(token)`,
  `CREATE INDEX IF NOT EXISTS idx_tracer_links_job_id ON tracer_links(job_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tracer_click_events_tracer_link_id ON tracer_click_events(tracer_link_id)`,
  `CREATE INDEX IF NOT EXISTS idx_tracer_click_events_clicked_at ON tracer_click_events(clicked_at)`,
  `CREATE INDEX IF NOT EXISTS idx_tracer_click_events_is_likely_bot ON tracer_click_events(is_likely_bot)`,
  `CREATE INDEX IF NOT EXISTS idx_tracer_click_events_unique_fingerprint_hash ON tracer_click_events(unique_fingerprint_hash)`,
  // Ensure only one running run per thread; backfill any duplicates first.
  `WITH ranked AS (
      SELECT
        id,
        ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY started_at DESC, id DESC) AS rank_in_thread
      FROM job_chat_runs
      WHERE status = 'running'
    )
    UPDATE job_chat_runs
    SET
      status = 'failed',
      error_code = COALESCE(error_code, 'CONFLICT'),
      error_message = COALESCE(error_message, 'Recovered duplicate running run during migration'),
      completed_at = COALESCE(completed_at, CAST(strftime('%s', 'now') AS INTEGER)),
      updated_at = datetime('now')
    WHERE id IN (SELECT id FROM ranked WHERE rank_in_thread > 1)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_job_chat_runs_thread_running_unique
   ON job_chat_runs(thread_id)
   WHERE status = 'running'`,

  // Backfill: Create "Applied" events for legacy jobs that have applied_at set but no event entry
  `INSERT INTO stage_events (id, application_id, title, from_stage, to_stage, occurred_at, metadata)
   SELECT
     'backfill-applied-' || id,
     id,
     'Applied',
     NULL,
     'applied',
     CAST(strftime('%s', applied_at) AS INTEGER),
     '{"eventLabel":"Applied","actor":"system"}'
   FROM jobs
   WHERE applied_at IS NOT NULL
     AND id NOT IN (SELECT application_id FROM stage_events WHERE to_stage = 'applied')`,

  // Backfill: Create "Closed" events for legacy jobs already closed via outcome.
  `INSERT INTO stage_events (id, application_id, title, from_stage, to_stage, occurred_at, metadata, outcome)
   SELECT
     'backfill-closed-' || jobs.id,
     jobs.id,
     'Closed',
     (
       SELECT se.to_stage
       FROM stage_events se
       WHERE se.application_id = jobs.id
       ORDER BY se.occurred_at DESC, se.id DESC
       LIMIT 1
     ),
     'closed',
     COALESCE(
       jobs.closed_at,
       CAST(strftime('%s', jobs.applied_at) AS INTEGER),
       CAST(strftime('%s', jobs.updated_at) AS INTEGER),
       CAST(strftime('%s', jobs.discovered_at) AS INTEGER),
       CAST(strftime('%s', 'now') AS INTEGER)
     ),
     '{"eventLabel":"Closed","actor":"system"}',
     jobs.outcome
   FROM jobs
   WHERE jobs.outcome IS NOT NULL
     AND jobs.id NOT IN (SELECT application_id FROM stage_events WHERE to_stage = 'closed')`,

  // Backfill: Sync legacy workflow status from latest stage event.
  `UPDATE jobs
   SET
     status = 'in_progress',
     updated_at = datetime('now')
   WHERE status = 'applied'
     AND COALESCE((
       SELECT se.to_stage
       FROM stage_events se
       WHERE se.application_id = jobs.id
       ORDER BY se.occurred_at DESC, se.id DESC
       LIMIT 1
     ), 'applied') IN (
       'recruiter_screen',
       'assessment',
       'hiring_manager_screen',
       'technical_interview',
       'onsite',
       'offer',
       'closed'
     )`,

  // Branching conversations: add parent_message_id and active_child_id to job_chat_messages
  `ALTER TABLE job_chat_messages ADD COLUMN parent_message_id TEXT`,
  `ALTER TABLE job_chat_messages ADD COLUMN active_child_id TEXT`,
  `ALTER TABLE job_chat_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE job_chat_threads ADD COLUMN active_root_message_id TEXT`,
  `ALTER TABLE job_chat_threads ADD COLUMN selected_note_ids TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE job_chat_threads ADD COLUMN selected_email_ids TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE job_chat_threads ADD COLUMN selected_document_ids TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE pipeline_runs ADD COLUMN config_snapshot TEXT`,
  `ALTER TABLE analytics_install_state ADD COLUMN raw_event_replay_version INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE analytics_install_state ADD COLUMN raw_event_replay_completed_at TEXT`,

  // Backfill: link existing messages into a linear chain (each message's parent = its predecessor)
  `UPDATE job_chat_messages
   SET parent_message_id = (
     SELECT prev.id
     FROM job_chat_messages prev
     WHERE prev.thread_id = job_chat_messages.thread_id
       AND prev.created_at < job_chat_messages.created_at
     ORDER BY prev.created_at DESC
     LIMIT 1
   )
   WHERE parent_message_id IS NULL`,

  // Backfill: for regenerated messages, re-link as siblings (same parent as the message they replaced)
  `UPDATE job_chat_messages
   SET parent_message_id = (
     SELECT orig.parent_message_id
     FROM job_chat_messages orig
     WHERE orig.id = job_chat_messages.replaces_message_id
   )
   WHERE replaces_message_id IS NOT NULL`,

  // Backfill: set active_child_id on every parent to its newest child
  `UPDATE job_chat_messages
   SET active_child_id = (
     SELECT child.id
     FROM job_chat_messages child
     WHERE child.parent_message_id = job_chat_messages.id
     ORDER BY child.created_at DESC
     LIMIT 1
   )
   WHERE id IN (SELECT DISTINCT parent_message_id FROM job_chat_messages WHERE parent_message_id IS NOT NULL)`,

  `CREATE INDEX IF NOT EXISTS idx_job_chat_messages_parent ON job_chat_messages(parent_message_id)`,

  // Backfill: Mark closed applications from latest stage event.
  `UPDATE jobs
   SET
     status = 'in_progress',
     closed_at = (
       SELECT se.occurred_at
       FROM stage_events se
       WHERE se.application_id = jobs.id
       ORDER BY se.occurred_at DESC, se.id DESC
       LIMIT 1
     ),
     outcome = COALESCE((
       SELECT se.outcome
       FROM stage_events se
       WHERE se.application_id = jobs.id
       ORDER BY se.occurred_at DESC, se.id DESC
       LIMIT 1
     ), outcome),
     updated_at = datetime('now')
   WHERE status IN ('applied', 'in_progress')
     AND COALESCE((
       SELECT se.to_stage
       FROM stage_events se
       WHERE se.application_id = jobs.id
       ORDER BY se.occurred_at DESC, se.id DESC
       LIMIT 1
     ), 'applied') = 'closed'`,

  // ---------------------------------------------------------------------------
  // Investigator tables (INV-002)
  // ---------------------------------------------------------------------------

  `CREATE TABLE IF NOT EXISTS investigator_dossiers (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    company_name TEXT NOT NULL,
    canonical_company_key TEXT NOT NULL,
    company_url TEXT,
    normalized_domain TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','watchlist','interviewing','archived','declined')),
    tags TEXT,
    last_researched_at INTEGER,
    archived_at TEXT,
    created_from_job_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, canonical_company_key)
  )`,

  `CREATE TABLE IF NOT EXISTS investigator_dossier_jobs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    dossier_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    link_reason TEXT NOT NULL CHECK(link_reason IN ('seeded','manual','suggested')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    UNIQUE(tenant_id, dossier_id, job_id)
  )`,

  `CREATE TABLE IF NOT EXISTS investigator_research_runs (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    dossier_id TEXT NOT NULL,
    run_kind TEXT NOT NULL CHECK(run_kind IN ('company_brief','people_scan','dossier_refresh')),
    status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','partial_failed','failed','cancelled')),
    initiated_by TEXT NOT NULL DEFAULT 'user' CHECK(initiated_by IN ('user','system')),
    seed_context TEXT,
    started_at INTEGER,
    completed_at INTEGER,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS investigator_sources (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    dossier_id TEXT NOT NULL,
    run_id TEXT,
    source_type TEXT NOT NULL CHECK(source_type IN ('company_site','news_article','public_profile','github_profile','review_site','salary_site','job_metadata','manual_note','other_web_page')),
    title TEXT NOT NULL,
    url TEXT,
    source_host TEXT,
    captured_excerpt TEXT NOT NULL,
    retrieved_at INTEGER NOT NULL,
    review_state TEXT NOT NULL DEFAULT 'unreviewed' CHECK(review_state IN ('unreviewed','verified','low_confidence','outdated','rejected')),
    reviewer_note TEXT,
    content_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS investigator_people (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    dossier_id TEXT NOT NULL,
    run_id TEXT,
    full_name TEXT NOT NULL,
    person_type TEXT NOT NULL CHECK(person_type IN ('recruiter','hiring_manager','interviewer','executive','founder','employee')),
    title TEXT,
    profile_url TEXT,
    role_context TEXT,
    notes TEXT,
    confidence_label TEXT NOT NULL CHECK(confidence_label IN ('high','medium','low','unknown')),
    source_ids TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS investigator_salary_observations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    dossier_id TEXT NOT NULL,
    run_id TEXT,
    role_scope TEXT,
    geo_scope TEXT,
    currency TEXT,
    pay_interval TEXT CHECK(pay_interval IN ('annual','monthly','hourly','unknown')),
    min_amount REAL,
    max_amount REAL,
    equity_text TEXT,
    bonus_text TEXT,
    confidence_label TEXT NOT NULL CHECK(confidence_label IN ('high','medium','low','unknown')),
    source_id TEXT,
    observed_at INTEGER,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS investigator_summaries (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    dossier_id TEXT NOT NULL,
    run_id TEXT,
    summary_type TEXT NOT NULL CHECK(summary_type IN ('company_brief','people_brief','interview_angles')),
    title TEXT NOT NULL,
    body_markdown TEXT NOT NULL,
    facts_json TEXT NOT NULL,
    hypotheses_json TEXT NOT NULL,
    review_state TEXT NOT NULL DEFAULT 'draft' CHECK(review_state IN ('draft','reviewed')),
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS investigator_timeline_events (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    dossier_id TEXT NOT NULL,
    run_id TEXT,
    event_type TEXT NOT NULL CHECK(event_type IN ('dossier_created','job_linked','run_started','run_completed','run_partial_failed','run_failed','source_saved','source_reviewed','person_saved','salary_saved','summary_saved','status_changed','dossier_merged','url_fetched','search_queried')),
    payload TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`,

  `CREATE UNIQUE INDEX IF NOT EXISTS idx_investigator_dossiers_tenant_canonical_key_unique ON investigator_dossiers(tenant_id, canonical_company_key)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_dossiers_tenant_status ON investigator_dossiers(tenant_id, status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_investigator_dossier_jobs_tenant_dossier_job_unique ON investigator_dossier_jobs(tenant_id, dossier_id, job_id)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_dossier_jobs_dossier_id ON investigator_dossier_jobs(dossier_id)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_research_runs_dossier_status ON investigator_research_runs(dossier_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_research_runs_tenant_status ON investigator_research_runs(tenant_id, status)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_sources_dossier_id ON investigator_sources(dossier_id)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_sources_dossier_review_state ON investigator_sources(dossier_id, review_state)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_people_dossier_id ON investigator_people(dossier_id)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_people_dossier_person_type ON investigator_people(dossier_id, person_type)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_salary_observations_dossier_id ON investigator_salary_observations(dossier_id)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_summaries_dossier_summary_type ON investigator_summaries(dossier_id, summary_type)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_timeline_events_dossier_occurred_at ON investigator_timeline_events(dossier_id, occurred_at)`,
  `CREATE INDEX IF NOT EXISTS idx_investigator_timeline_events_dossier_event_type ON investigator_timeline_events(dossier_id, event_type)`,
  ...(shouldAddInvestigatorDossiersArchivedAt
    ? [`ALTER TABLE investigator_dossiers ADD COLUMN archived_at TEXT`]
    : []),
];

console.log("🔧 Running database migrations...");

for (const migration of migrations) {
  try {
    sqlite.exec(migration);
    console.log("✅ Migration applied");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isDuplicateColumn =
      (migration.toLowerCase().includes("alter table jobs add column") ||
        migration
          .toLowerCase()
          .includes("alter table pipeline_runs add column") ||
        migration.toLowerCase().includes("alter table tasks add column") ||
        migration
          .toLowerCase()
          .includes("alter table pipeline_runs add column") ||
        migration
          .toLowerCase()
          .includes("alter table post_application_messages add column") ||
        migration
          .toLowerCase()
          .includes("alter table stage_events add column") ||
        migration
          .toLowerCase()
          .includes("alter table job_chat_messages add column") ||
        migration
          .toLowerCase()
          .includes("alter table job_chat_threads add column") ||
        migration
          .toLowerCase()
          .includes("alter table analytics_install_state add column")) &&
      message.toLowerCase().includes("duplicate column name");

    if (isDuplicateColumn) {
      console.log("↩️ Migration skipped (column already exists)");
      continue;
    }

    const isLegacyBackfillOnFreshSchema =
      migration.toLowerCase().includes("update post_application_messages") &&
      message.toLowerCase().includes("no such column");
    if (isLegacyBackfillOnFreshSchema) {
      console.log("↩️ Migration skipped (legacy backfill not applicable)");
      continue;
    }

    // Optional performance-only migration: if this fails we should still boot
    // existing databases and continue without the index.
    const isOptionalOptimizationMigration = migration.includes(
      "idx_jobs_status_discovered_at",
    );
    if (isOptionalOptimizationMigration) {
      console.warn("⚠️ Optional migration skipped:", message);
      continue;
    }

    console.error("❌ Migration failed:", error);
    process.exit(1);
  }
}

function ensureTenantColumns(): void {
  for (const tableName of [
    "stage_events",
    "tasks",
    "job_notes",
    "interviews",
    "job_chat_threads",
    "job_chat_messages",
    "job_chat_runs",
    "design_resume_documents",
    "design_resume_assets",
    "job_documents",
    "post_application_integrations",
    "post_application_sync_runs",
    "post_application_messages",
    "tracer_links",
    "tracer_click_events",
    "auth_sessions",
  ]) {
    addTenantColumn(tableName);
  }

  if (
    tableExists("auth_sessions") &&
    !tableHasColumn("auth_sessions", "user_id")
  ) {
    sqlite.exec("ALTER TABLE auth_sessions ADD COLUMN user_id TEXT");
  }
}

function ensurePrivateUserColumns(): void {
  for (const tableName of [
    "jobs",
    "stage_events",
    "tasks",
    "job_notes",
    "interviews",
    "pipeline_runs",
    "settings",
    "job_chat_threads",
    "job_chat_messages",
    "job_chat_runs",
    "design_resume_documents",
    "design_resume_assets",
    "job_documents",
    "post_application_integrations",
    "post_application_sync_runs",
    "post_application_messages",
    "tracer_links",
    "tracer_click_events",
  ]) {
    addUserColumn(tableName);
  }

  for (const tableName of [
    "jobs",
    "pipeline_runs",
    "settings",
    "design_resume_documents",
    "post_application_integrations",
    "post_application_sync_runs",
  ]) {
    backfillUserFromTenantOwner(tableName);
  }

  for (const tableName of [
    "stage_events",
    "tasks",
    "job_notes",
    "interviews",
  ]) {
    backfillUserFromParent({
      tableName,
      parentTableName: "jobs",
      localColumnName: "application_id",
      parentColumnName: "id",
    });
    backfillUserFromTenantOwner(tableName);
  }

  for (const tableName of ["job_documents", "tracer_links"]) {
    backfillUserFromParent({
      tableName,
      parentTableName: "jobs",
      localColumnName: "job_id",
      parentColumnName: "id",
    });
    backfillUserFromTenantOwner(tableName);
  }

  for (const tableName of [
    "job_chat_threads",
    "job_chat_messages",
    "job_chat_runs",
  ]) {
    backfillUserFromParent({
      tableName,
      parentTableName: "jobs",
      localColumnName: "job_id",
      parentColumnName: "id",
    });
    backfillUserFromTenantOwner(tableName);
  }

  backfillUserFromParent({
    tableName: "design_resume_assets",
    parentTableName: "design_resume_documents",
    localColumnName: "document_id",
    parentColumnName: "id",
  });
  backfillUserFromTenantOwner("design_resume_assets");

  for (const tableName of ["post_application_messages"]) {
    backfillUserFromParent({
      tableName,
      parentTableName: "post_application_integrations",
      localColumnName: "integration_id",
      parentColumnName: "id",
    });
    backfillUserFromParent({
      tableName,
      parentTableName: "jobs",
      localColumnName: "matched_job_id",
      parentColumnName: "id",
    });
    backfillUserFromTenantOwner(tableName);
  }

  backfillUserFromParent({
    tableName: "tracer_click_events",
    parentTableName: "tracer_links",
    localColumnName: "tracer_link_id",
    parentColumnName: "id",
  });
  backfillUserFromTenantOwner("tracer_click_events");
}

function rebuildSettingsTable(): void {
  if (!tableExists("settings")) return;

  sqlite.exec(`CREATE TABLE IF NOT EXISTS settings_new (
    tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
    user_id TEXT,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(tenant_id, user_id, key),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
  )`);

  const hasTenantId = tableHasColumn("settings", "tenant_id");
  const hasUserId = tableHasColumn("settings", "user_id");
  const tenantExpression = hasTenantId
    ? `COALESCE(tenant_id, ${sqlString(DEFAULT_TENANT_ID)})`
    : sqlString(DEFAULT_TENANT_ID);
  const ownerExpression = `(SELECT tenant_memberships.user_id
    FROM tenant_memberships
    WHERE tenant_memberships.tenant_id = ${tenantExpression}
    ORDER BY CASE tenant_memberships.role WHEN 'owner' THEN 0 ELSE 1 END,
      tenant_memberships.created_at ASC,
      tenant_memberships.user_id ASC
    LIMIT 1)`;
  const userExpression = hasUserId
    ? `COALESCE(user_id, ${ownerExpression})`
    : ownerExpression;
  sqlite.exec(`INSERT OR REPLACE INTO settings_new(tenant_id, user_id, key, value, created_at, updated_at)
    SELECT ${tenantExpression}, ${userExpression}, key, value, created_at, updated_at
    FROM settings`);
  sqlite.exec("DROP TABLE IF EXISTS settings");
  sqlite.exec("ALTER TABLE settings_new RENAME TO settings");
}

// SQLite cannot ALTER CHECK constraints. Rebuild the three post-application
// tables to allow provider IN ('gmail', 'imap', 'o365'). The rebuild is
// skipped when all tables that exist already include 'o365' in their
// CHECK constraint (i.e. on fresh DBs or after this migration has run
// once), so it is cheap on repeated starts.
function rebuildPostApplicationTablesForO365(): void {
  if (!tableExists("post_application_integrations")) return;

  function tableHasO365(tableName: string): boolean {
    const row = sqlite
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
      )
      .get(tableName) as { sql: string } | undefined;
    return Boolean(row?.sql?.includes("'o365'"));
  }

  const allTablesHaveO365 = [
    "post_application_integrations",
    ...(tableExists("post_application_sync_runs")
      ? ["post_application_sync_runs"]
      : []),
    ...(tableExists("post_application_messages")
      ? ["post_application_messages"]
      : []),
  ].every(tableHasO365);

  if (allTablesHaveO365) return;

  const foreignKeysPragma = sqlite.prepare("PRAGMA foreign_keys").get() as
    | { foreign_keys?: number }
    | undefined;
  const foreignKeysWereEnabled =
    Number(foreignKeysPragma?.foreign_keys ?? 1) === 1;

  sqlite.exec("PRAGMA foreign_keys = OFF");
  try {
    sqlite.transaction(() => {
      sqlite.exec("DROP TABLE IF EXISTS post_application_integrations_new");
      sqlite.exec(`CREATE TABLE post_application_integrations_new (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
        provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
        account_key TEXT NOT NULL DEFAULT 'default',
        display_name TEXT,
        status TEXT NOT NULL DEFAULT 'disconnected' CHECK(status IN ('disconnected', 'connected', 'error')),
        credentials TEXT,
        last_connected_at INTEGER,
        last_synced_at INTEGER,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(tenant_id, provider, account_key),
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
      )`);
      sqlite.exec(`INSERT OR REPLACE INTO post_application_integrations_new
        (id, tenant_id, provider, account_key, display_name, status, credentials,
         last_connected_at, last_synced_at, last_error, created_at, updated_at)
        SELECT id, tenant_id, provider, account_key, display_name, status, credentials,
         last_connected_at, last_synced_at, last_error, created_at, updated_at
        FROM post_application_integrations`);
      sqlite.exec("DROP TABLE IF EXISTS post_application_integrations");
      sqlite.exec(
        "ALTER TABLE post_application_integrations_new RENAME TO post_application_integrations",
      );

      if (tableExists("post_application_sync_runs")) {
        sqlite.exec("DROP TABLE IF EXISTS post_application_sync_runs_new");
        sqlite.exec(`CREATE TABLE post_application_sync_runs_new (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
          provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
          account_key TEXT NOT NULL DEFAULT 'default',
          integration_id TEXT,
          status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
          started_at INTEGER NOT NULL,
          completed_at INTEGER,
          messages_discovered INTEGER NOT NULL DEFAULT 0,
          messages_relevant INTEGER NOT NULL DEFAULT 0,
          messages_classified INTEGER NOT NULL DEFAULT 0,
          messages_matched INTEGER NOT NULL DEFAULT 0,
          messages_approved INTEGER NOT NULL DEFAULT 0,
          messages_denied INTEGER NOT NULL DEFAULT 0,
          messages_errored INTEGER NOT NULL DEFAULT 0,
          error_code TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
          FOREIGN KEY (integration_id) REFERENCES post_application_integrations(id) ON DELETE SET NULL
        )`);
        sqlite.exec(`INSERT OR REPLACE INTO post_application_sync_runs_new
          (id, tenant_id, provider, account_key, integration_id, status, started_at, completed_at,
           messages_discovered, messages_relevant, messages_classified, messages_matched,
           messages_approved, messages_denied, messages_errored, error_code, error_message,
           created_at, updated_at)
          SELECT id, tenant_id, provider, account_key, integration_id, status, started_at, completed_at,
           messages_discovered, messages_relevant, messages_classified, messages_matched,
           messages_approved, messages_denied, messages_errored, error_code, error_message,
           created_at, updated_at
          FROM post_application_sync_runs`);
        sqlite.exec("DROP TABLE IF EXISTS post_application_sync_runs");
        sqlite.exec(
          "ALTER TABLE post_application_sync_runs_new RENAME TO post_application_sync_runs",
        );
        // Recreate index dropped with the old table.
        sqlite.exec(
          "CREATE INDEX IF NOT EXISTS idx_post_app_sync_runs_provider_account_started_at ON post_application_sync_runs(provider, account_key, started_at)",
        );
      }

      if (tableExists("post_application_messages")) {
        sqlite.exec("DROP TABLE IF EXISTS post_application_messages_new");
        sqlite.exec(`CREATE TABLE post_application_messages_new (
          id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
          provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
          account_key TEXT NOT NULL DEFAULT 'default',
          integration_id TEXT,
          sync_run_id TEXT,
          external_message_id TEXT NOT NULL,
          external_thread_id TEXT,
          from_address TEXT NOT NULL DEFAULT '',
          from_domain TEXT,
          sender_name TEXT,
          subject TEXT NOT NULL DEFAULT '',
          received_at INTEGER NOT NULL,
          snippet TEXT NOT NULL DEFAULT '',
          classification_label TEXT,
          classification_confidence REAL,
          classification_payload TEXT,
          relevance_llm_score REAL,
          relevance_decision TEXT NOT NULL DEFAULT 'needs_llm' CHECK(relevance_decision IN ('relevant', 'not_relevant', 'needs_llm')),
          match_confidence INTEGER,
          message_type TEXT NOT NULL DEFAULT 'other' CHECK(message_type IN ('interview', 'rejection', 'offer', 'update', 'other')),
          stage_event_payload TEXT,
          processing_status TEXT NOT NULL DEFAULT 'pending_user' CHECK(processing_status IN ('auto_linked', 'pending_user', 'manual_linked', 'ignored')),
          matched_job_id TEXT,
          decided_at INTEGER,
          decided_by TEXT,
          error_code TEXT,
          error_message TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
          FOREIGN KEY (integration_id) REFERENCES post_application_integrations(id) ON DELETE SET NULL,
          FOREIGN KEY (sync_run_id) REFERENCES post_application_sync_runs(id) ON DELETE SET NULL,
          FOREIGN KEY (matched_job_id) REFERENCES jobs(id) ON DELETE SET NULL,
          UNIQUE(tenant_id, provider, account_key, external_message_id)
        )`);
        sqlite.exec(`INSERT OR REPLACE INTO post_application_messages_new
          (id, tenant_id, provider, account_key, integration_id, sync_run_id,
           external_message_id, external_thread_id, from_address, from_domain, sender_name,
           subject, received_at, snippet, classification_label, classification_confidence,
           classification_payload, relevance_llm_score, relevance_decision,
           match_confidence, message_type, stage_event_payload, processing_status,
           matched_job_id, decided_at, decided_by, error_code, error_message,
           created_at, updated_at)
          SELECT id, tenant_id, provider, account_key, integration_id, sync_run_id,
           external_message_id, external_thread_id, from_address, from_domain, sender_name,
           subject, received_at, snippet, classification_label, classification_confidence,
           classification_payload, relevance_llm_score, relevance_decision,
           match_confidence, message_type, stage_event_payload, processing_status,
           matched_job_id, decided_at, decided_by, error_code, error_message,
           created_at, updated_at
          FROM post_application_messages`);
        sqlite.exec("DROP TABLE IF EXISTS post_application_messages");
        sqlite.exec(
          "ALTER TABLE post_application_messages_new RENAME TO post_application_messages",
        );
        // Recreate index dropped with the old table.
        sqlite.exec(
          "CREATE INDEX IF NOT EXISTS idx_post_app_messages_provider_account_processing_status ON post_application_messages(provider, account_key, processing_status)",
        );
      }
    })();
  } finally {
    sqlite.exec(
      `PRAGMA foreign_keys = ${foreignKeysWereEnabled ? "ON" : "OFF"}`,
    );
  }
}

// SQLite cannot ALTER CHECK constraints. Rebuild investigator_timeline_events
// when it does not include newer event types.
function rebuildInvestigatorTimelineEventsTable(): void {
  if (!tableExists("investigator_timeline_events")) return;

  const timelineTableSql = (
    sqlite
      .prepare(
        `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
      )
      .get("investigator_timeline_events") as { sql?: string } | undefined
  )?.sql;

  const hasNewEventTypes =
    typeof timelineTableSql === "string" &&
    timelineTableSql.includes("'url_fetched'") &&
    timelineTableSql.includes("'search_queried'");

  if (hasNewEventTypes) return;

  const foreignKeysPragma = sqlite.prepare("PRAGMA foreign_keys").get() as
    | { foreign_keys?: number }
    | undefined;
  const foreignKeysWereEnabled =
    Number(foreignKeysPragma?.foreign_keys ?? 1) === 1;

  sqlite.exec("PRAGMA foreign_keys = OFF");
  try {
    sqlite.transaction(() => {
      sqlite.exec("DROP TABLE IF EXISTS investigator_timeline_events_new");
      sqlite.exec(`CREATE TABLE investigator_timeline_events_new (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
        dossier_id TEXT NOT NULL,
        run_id TEXT,
        event_type TEXT NOT NULL CHECK(event_type IN ('dossier_created','job_linked','run_started','run_completed','run_partial_failed','run_failed','source_saved','source_reviewed','person_saved','salary_saved','summary_saved','status_changed','dossier_merged','url_fetched','search_queried')),
        payload TEXT NOT NULL,
        occurred_at INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
      )`);
      sqlite.exec(`INSERT OR REPLACE INTO investigator_timeline_events_new
        (id, tenant_id, dossier_id, run_id, event_type, payload, occurred_at, created_at, updated_at)
        SELECT id, tenant_id, dossier_id, run_id, event_type, payload, occurred_at, created_at, updated_at
        FROM investigator_timeline_events`);
      sqlite.exec("DROP TABLE IF EXISTS investigator_timeline_events");
      sqlite.exec(
        "ALTER TABLE investigator_timeline_events_new RENAME TO investigator_timeline_events",
      );
      sqlite.exec(
        "CREATE INDEX IF NOT EXISTS idx_investigator_timeline_events_dossier_occurred_at ON investigator_timeline_events(dossier_id, occurred_at)",
      );
      sqlite.exec(
        "CREATE INDEX IF NOT EXISTS idx_investigator_timeline_events_dossier_event_type ON investigator_timeline_events(dossier_id, event_type)",
      );
    })();
  } finally {
    sqlite.exec(
      `PRAGMA foreign_keys = ${foreignKeysWereEnabled ? "ON" : "OFF"}`,
    );
  }
}

function ensureTracerLinksUniqueIndex(): void {
  if (!tableExists("tracer_links")) return;

  for (const columnName of [
    "tenant_id",
    "user_id",
    "job_id",
    "source_path",
    "destination_url_hash",
  ]) {
    if (!tableHasColumn("tracer_links", columnName)) return;
  }

  if (tableExists("tracer_click_events")) {
    sqlite.exec(`
      WITH duplicate_links AS (
        SELECT
          id,
          first_value(id) OVER (
            PARTITION BY tenant_id, coalesce(user_id, ''), job_id, source_path, destination_url_hash
            ORDER BY created_at ASC, id ASC
          ) AS keep_id
        FROM tracer_links
      )
      UPDATE tracer_click_events
      SET tracer_link_id = (
        SELECT keep_id
        FROM duplicate_links
        WHERE duplicate_links.id = tracer_click_events.tracer_link_id
      )
      WHERE tracer_link_id IN (
        SELECT id
        FROM duplicate_links
        WHERE id <> keep_id
      )
    `);
  }

  sqlite.exec(`
    WITH duplicate_links AS (
      SELECT
        id,
        first_value(id) OVER (
          PARTITION BY tenant_id, coalesce(user_id, ''), job_id, source_path, destination_url_hash
          ORDER BY created_at ASC, id ASC
        ) AS keep_id
      FROM tracer_links
    )
    DELETE FROM tracer_links
    WHERE id IN (
      SELECT id
      FROM duplicate_links
      WHERE id <> keep_id
    )
  `);

  sqlite.exec(
    "DROP INDEX IF EXISTS idx_tracer_links_tenant_job_source_destination_unique",
  );
  sqlite.exec(
    "DROP INDEX IF EXISTS idx_tracer_links_tenant_user_job_source_destination_unique",
  );
  sqlite.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_tracer_links_tenant_user_job_source_destination_unique ON tracer_links(tenant_id, coalesce(user_id, ''), job_id, source_path, destination_url_hash)",
  );
}

function rebuildPostApplicationPrivateTables(): void {
  if (
    !tableExists("post_application_integrations") ||
    !tableExists("post_application_messages") ||
    !tableExists("tracer_links")
  ) {
    return;
  }

  for (const tableName of [
    "post_application_integrations",
    "post_application_messages",
    "tracer_links",
  ]) {
    if (
      !tableHasColumn(tableName, "tenant_id") ||
      !tableHasColumn(tableName, "user_id")
    ) {
      return;
    }
  }

  sqlite.exec("PRAGMA foreign_keys = OFF");
  try {
    sqlite.exec(`
      DROP TABLE IF EXISTS post_application_integrations_new;
      CREATE TABLE post_application_integrations_new (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
        user_id TEXT,
        provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
        account_key TEXT NOT NULL DEFAULT 'default',
        display_name TEXT,
        status TEXT NOT NULL DEFAULT 'disconnected' CHECK(status IN ('disconnected', 'connected', 'error')),
        credentials TEXT,
        last_connected_at INTEGER,
        last_synced_at INTEGER,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        UNIQUE(tenant_id, user_id, provider, account_key)
      );
      INSERT OR IGNORE INTO post_application_integrations_new (
        id, tenant_id, user_id, provider, account_key, display_name, status,
        credentials, last_connected_at, last_synced_at, last_error, created_at, updated_at
      )
      SELECT
        id, tenant_id, user_id, provider, account_key, display_name, status,
        credentials, last_connected_at, last_synced_at, last_error, created_at, updated_at
      FROM post_application_integrations
      ORDER BY created_at ASC, id ASC;
      DROP TABLE post_application_integrations;
      ALTER TABLE post_application_integrations_new RENAME TO post_application_integrations;

      DROP TABLE IF EXISTS post_application_messages_new;
      CREATE TABLE post_application_messages_new (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
        user_id TEXT,
        provider TEXT NOT NULL CHECK(provider IN ('gmail', 'imap', 'o365')),
        account_key TEXT NOT NULL DEFAULT 'default',
        integration_id TEXT,
        sync_run_id TEXT,
        external_message_id TEXT NOT NULL,
        external_thread_id TEXT,
        from_address TEXT NOT NULL DEFAULT '',
        from_domain TEXT,
        sender_name TEXT,
        subject TEXT NOT NULL DEFAULT '',
        received_at INTEGER NOT NULL,
        snippet TEXT NOT NULL DEFAULT '',
        classification_label TEXT,
        classification_confidence REAL,
        classification_payload TEXT,
        relevance_llm_score REAL,
        relevance_decision TEXT NOT NULL DEFAULT 'needs_llm' CHECK(relevance_decision IN ('relevant', 'not_relevant', 'needs_llm')),
        match_confidence INTEGER,
        message_type TEXT NOT NULL DEFAULT 'other' CHECK(message_type IN ('interview', 'rejection', 'offer', 'update', 'other')),
        stage_event_payload TEXT,
        processing_status TEXT NOT NULL DEFAULT 'pending_user' CHECK(processing_status IN ('auto_linked', 'pending_user', 'manual_linked', 'ignored')),
        matched_job_id TEXT,
        decided_at INTEGER,
        decided_by TEXT,
        error_code TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (integration_id) REFERENCES post_application_integrations(id) ON DELETE SET NULL,
        FOREIGN KEY (sync_run_id) REFERENCES post_application_sync_runs(id) ON DELETE SET NULL,
        FOREIGN KEY (matched_job_id) REFERENCES jobs(id) ON DELETE SET NULL,
        UNIQUE(tenant_id, user_id, provider, account_key, external_message_id)
      );
      INSERT OR IGNORE INTO post_application_messages_new (
        id, tenant_id, user_id, provider, account_key, integration_id, sync_run_id,
        external_message_id, external_thread_id, from_address, from_domain, sender_name,
        subject, received_at, snippet, classification_label, classification_confidence,
        classification_payload, relevance_llm_score, relevance_decision, match_confidence,
        message_type, stage_event_payload, processing_status, matched_job_id, decided_at,
        decided_by, error_code, error_message, created_at, updated_at
      )
      SELECT
        id, tenant_id, user_id, provider, account_key, integration_id, sync_run_id,
        external_message_id, external_thread_id, from_address, from_domain, sender_name,
        subject, received_at, snippet, classification_label, classification_confidence,
        classification_payload, relevance_llm_score, relevance_decision, match_confidence,
        message_type, stage_event_payload, processing_status, matched_job_id, decided_at,
        decided_by, error_code, error_message, created_at, updated_at
      FROM post_application_messages
      ORDER BY created_at ASC, id ASC;
      DROP TABLE post_application_messages;
      ALTER TABLE post_application_messages_new RENAME TO post_application_messages;

      DROP TABLE IF EXISTS tracer_links_new;
      CREATE TABLE tracer_links_new (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT 'tenant_default',
        user_id TEXT,
        token TEXT NOT NULL UNIQUE,
        job_id TEXT NOT NULL,
        source_path TEXT NOT NULL,
        source_label TEXT NOT NULL,
        destination_url TEXT NOT NULL,
        destination_url_hash TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
        UNIQUE(tenant_id, user_id, job_id, source_path, destination_url_hash)
      );
      INSERT OR IGNORE INTO tracer_links_new (
        id, tenant_id, user_id, token, job_id, source_path, source_label,
        destination_url, destination_url_hash, is_active, created_at, updated_at
      )
      SELECT
        id, tenant_id, user_id, token, job_id, source_path, source_label,
        destination_url, destination_url_hash, is_active, created_at, updated_at
      FROM tracer_links
      ORDER BY created_at ASC, id ASC;
      DROP TABLE tracer_links;
      ALTER TABLE tracer_links_new RENAME TO tracer_links;
    `);
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
}

function ensureNullableUserPasswordColumns(): void {
  const columns = sqlite.prepare("PRAGMA table_info(users)").all() as Array<{
    name: string;
    notnull: number;
  }>;
  const passwordHash = columns.find(
    (column) => column.name === "password_hash",
  );
  if (!passwordHash || passwordHash.notnull === 0) return;

  sqlite.exec("PRAGMA foreign_keys = OFF");
  try {
    sqlite.exec(`
      DROP TABLE IF EXISTS users_new;
      CREATE TABLE users_new (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT,
        password_hash TEXT,
        password_salt TEXT,
        is_system_admin INTEGER NOT NULL DEFAULT 0,
        is_disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO users_new (
        id, username, display_name, password_hash, password_salt,
        is_system_admin, is_disabled, created_at, updated_at
      )
      SELECT
        id, username, display_name, password_hash, password_salt,
        is_system_admin, is_disabled, created_at, updated_at
      FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
}

function seedLegacyOwnerFromBasicAuth(): void {
  const existing = sqlite
    .prepare("SELECT count(*) AS count FROM users")
    .get() as { count: number };
  if (existing.count > 0) return;

  const rawUsername = (process.env.BASIC_AUTH_USER || "").trim();
  const username = rawUsername.toLowerCase();
  const password = (process.env.BASIC_AUTH_PASSWORD || "").trim();
  if (!username || !password) return;

  const now = new Date().toISOString();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const { passwordHash, passwordSalt } = hashPasswordSync(password);

  sqlite
    .prepare(
      `INSERT INTO users(id, username, display_name, password_hash, password_salt, is_system_admin, is_disabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)`,
    )
    .run(
      userId,
      username,
      rawUsername || username,
      passwordHash,
      passwordSalt,
      now,
      now,
    );

  sqlite
    .prepare(
      `INSERT OR IGNORE INTO tenant_memberships(id, user_id, tenant_id, role, created_at, updated_at)
       VALUES (?, ?, ?, 'owner', ?, ?)`,
    )
    .run(membershipId, userId, DEFAULT_TENANT_ID, now, now);

  sqlite.exec("DELETE FROM auth_sessions");
}

function seedLegacyOnboardingMigration(): void {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS app_data_migrations (
    id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  const migrationId = "onboarding-markers-v1";
  const applied = sqlite
    .prepare("SELECT 1 FROM app_data_migrations WHERE id = ?")
    .get(migrationId);
  if (applied) return;

  sqlite.exec(`INSERT OR IGNORE INTO settings(
    tenant_id, user_id, key, value, created_at, updated_at
  )
  SELECT scopes.tenant_id, scopes.user_id, 'onboardingLegacyMigrationPending', '1', datetime('now'), datetime('now')
  FROM (
    SELECT tenant_id, user_id FROM settings WHERE key NOT LIKE 'onboarding%'
    UNION
    SELECT tenant_id, user_id FROM design_resume_documents
  ) AS scopes
  WHERE NOT EXISTS (
    SELECT 1 FROM settings existing
    WHERE existing.tenant_id = scopes.tenant_id
      AND coalesce(existing.user_id, '') = coalesce(scopes.user_id, '')
      AND existing.key IN (
        'onboardingProfileCompleted',
        'onboardingLlmCompleted',
        'onboardingResumeConfirmedSource',
        'onboardingLegacyMigrationPending'
      )
  )`);
  sqlite
    .prepare("INSERT INTO app_data_migrations(id) VALUES (?)")
    .run(migrationId);
}

console.log("🔐 Applying tenancy compatibility migrations...");
rebuildAccountSubscriptionsKey();
ensureTenantColumns();
// Must run before ensurePrivateUserColumns: this rebuild does not carry user_id.
rebuildPostApplicationTablesForO365();
ensureNullableUserPasswordColumns();
seedLegacyOwnerFromBasicAuth();
ensurePrivateUserColumns();
rebuildPostApplicationPrivateTables();
rebuildSettingsTable();
rebuildInvestigatorTimelineEventsTable();
seedLegacyOnboardingMigration();
ensureTracerLinksUniqueIndex();
sqlite.exec("DROP INDEX IF EXISTS idx_settings_tenant_key_unique");
sqlite.exec("DROP INDEX IF EXISTS idx_settings_tenant_user_key_unique");
sqlite.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_settings_tenant_user_key_unique ON settings(tenant_id, coalesce(user_id, ''), key)",
);
sqlite.exec("DROP INDEX IF EXISTS idx_jobs_tenant_job_url_unique");
sqlite.exec("DROP INDEX IF EXISTS idx_jobs_tenant_user_job_url_unique");
sqlite.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_tenant_user_job_url_unique ON jobs(tenant_id, coalesce(user_id, ''), job_url)",
);
sqlite.exec("DROP INDEX IF EXISTS idx_jobs_tenant_status");
sqlite.exec(
  "DROP INDEX IF EXISTS idx_post_app_integrations_tenant_user_provider_account_unique",
);
sqlite.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_post_app_integrations_tenant_user_provider_account_unique ON post_application_integrations(tenant_id, coalesce(user_id, ''), provider, account_key)",
);
sqlite.exec(
  "DROP INDEX IF EXISTS idx_post_app_messages_tenant_user_provider_account_external_unique",
);
sqlite.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_post_app_messages_tenant_user_provider_account_external_unique ON post_application_messages(tenant_id, coalesce(user_id, ''), provider, account_key, external_message_id)",
);
sqlite.exec(
  "DROP INDEX IF EXISTS idx_tracer_links_tenant_user_job_source_destination_unique",
);
sqlite.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_tracer_links_tenant_user_job_source_destination_unique ON tracer_links(tenant_id, coalesce(user_id, ''), job_id, source_path, destination_url_hash)",
);
sqlite.exec(
  "CREATE INDEX IF NOT EXISTS idx_jobs_tenant_user_status ON jobs(tenant_id, user_id, status)",
);
sqlite.exec(
  "CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id ON auth_sessions(user_id)",
);

sqlite.close();
console.log("🎉 Database migrations complete!");
