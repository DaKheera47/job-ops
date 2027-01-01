---
id: self-hosting
title: Self-Hosting (Docker Compose)
description: Deploy JobOps with Docker Compose and configure onboarding integrations.
sidebar_position: 1
---

The easiest way to run JobOps is via Docker Compose. The app is self-configuring and guides you through setup on first launch.

## Prerequisites

- Docker Desktop or Docker Engine + Compose v2

## 1) Start the stack

Example Docker Compose file:

```yaml
---
services:
  job-ops:
    build:
      context: .
      dockerfile: Dockerfile
      secrets:
        - github_token
    image: ghcr.io/dakheera47/job-ops:latest
    container_name: job-ops
    ports:
      - "3005:3001"
    volumes:
      # Persist database and generated PDFs
      - ./data:/app/data
      # Persist Codex login/session data for app-server provider
      - codex-home:/app/codex-home
    environment:
      # Server config
      - NODE_ENV=production
      - PORT=3001

      # Python path (uses system python in container)
      - PYTHON_PATH=/usr/bin/python3
      # Codex runtime home (stores auth and config)
      - CODEX_HOME=/app/codex-home

    env_file:
      - path: ./.env
        required: false
    develop:
      watch:
        # Rebuild container when package.json changes
        - path: ./orchestrator/package.json
          action: rebuild
        - path: ./orchestrator/package-lock.json
          action: rebuild
        # Sync source code changes and rebuild inside container
        - path: ./orchestrator/src
          target: /app/orchestrator/src
          action: sync+restart
        - path: ./visa-sponsor-providers
          target: /app/visa-sponsor-providers
          action: sync+restart
        - path: ./career-boards/bamboohr/src
          target: /app/career-boards/bamboohr/src
          action: sync+restart
        - path: ./career-boards/workday/src
          target: /app/career-boards/workday/src
          action: sync+restart
        # Sync extractor changes
        - path: ./extractors/gradcracker/src
          target: /app/extractors/gradcracker/src
          action: sync+restart
        - path: ./extractors/hiringcafe/src
          target: /app/extractors/hiringcafe/src
          action: sync+restart
        - path: ./extractors/ukvisajobs/src
          target: /app/extractors/ukvisajobs/src
          action: sync+restart
        - path: ./extractors/workingnomads/src
          target: /app/extractors/workingnomads/src
          action: sync+restart
        - path: ./extractors/golangjobs/src
          target: /app/extractors/golangjobs/src
          action: sync+restart
        - path: ./extractors/jobindex/src
          target: /app/extractors/jobindex/src
          action: sync+restart
        - path: ./extractors/seek/src
          target: /app/extractors/seek/src
          action: sync+restart
        - path: ./extractors/jobspy
          target: /app/extractors/jobspy
          action: sync+restart
        - path: ./extractors/naukri
          target: /app/extractors/naukri
          action: sync+restart
        - path: ./extractors/fiveamsat
          target: /app/extractors/fiveamsat
          action: sync+restart
        - path: ./extractors/wazzuf
          target: /app/extractors/wazzuf
          action: sync+restart
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:3001/health"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 10s

secrets:
  github_token:
    environment: GITHUB_TOKEN

volumes:
  codex-home:
```

The default self-hosted service can start without credentials. Supply credentials for the features you enable.

| Feature | Runtime credentials |
| --- | --- |
| LLM API providers | Set `LLM_API_KEY` for the selected provider (including OpenAI or Gemini). When it is unset, OpenRouter reads `OPENROUTER_API_KEY`, OrcaRouter reads `ORCAROUTER_API_KEY`, Requesty reads `REQUESTY_API_KEY`, API Route reads `API_ROUTE_API_KEY`, and Atlas Cloud reads `ATLASCLOUD_API_KEY`. Each needs only its own key. |
| LiteLLM proxy | If the proxy requires a virtual key, use `LLM_API_KEY` or its fallback `LITELLM_API_KEY`. |
| CLI providers | Gemini CLI supports CLI sign-in or `GEMINI_API_KEY`. Claude CLI accepts `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`. For Codex, sign in and persist the Codex home volume. |
| Initial admin account | Supply `BASIC_AUTH_USER` and `BASIC_AUTH_PASSWORD` together to seed the account, or create it during onboarding. |
| Session signing | Optionally set `JWT_SECRET` (at least 32 characters). When absent, JobOps generates a secret on first use and persists it in `DATA_DIR/jwt-secret`. |
| Webhooks | Optionally set `WEBHOOK_SECRET`. External callers of `POST /api/webhook/trigger` send it as `Authorization: Bearer <secret>`. JobOps sends the same header on outbound pipeline and job-completion webhooks. When unset, the trigger route requires a signed-in session and outbound webhooks omit the `Authorization` header. |
| Gmail Tracking Inbox | Set both `GMAIL_OAUTH_CLIENT_ID` and `GMAIL_OAUTH_CLIENT_SECRET`. Set `GMAIL_OAUTH_REDIRECT_URI` to override the callback URL. |
| Google or GitHub SSO | For Google, configure `SSO_GOOGLE_CLIENT_ID` and `SSO_GOOGLE_CLIENT_SECRET`. For GitHub, configure `SSO_GITHUB_CLIENT_ID` and `SSO_GITHUB_CLIENT_SECRET`. Each client ID enables its provider. |
| Generic OIDC SSO | Set `SSO_OIDC_ISSUER_URL` and `SSO_OIDC_CLIENT_ID` together. Add `SSO_OIDC_CLIENT_SECRET` for a confidential client. A public client uses PKCE. |
| Reactive Resume | Use `RXRESUME_API_KEY` for v5 API access. Set `RXRESUME_URL` when using your own instance. |
| Job sources | Adzuna needs both `ADZUNA_APP_ID` and `ADZUNA_APP_KEY`. UKVisaJobs automatic login needs both `UKVISAJOBS_EMAIL` and `UKVISAJOBS_PASSWORD`. Seek needs `APIFY_TOKEN`. |

### Load credentials from a host-managed file

For a deployment managed by chezmoi and Bitwarden Secrets Manager (BWS), replace the optional `./.env` entry under the service with this required file:

```yaml
services:
  job-ops:
    env_file:
      - path: /etc/jobops/runtime.env
        required: true
```

1. Keep the BWS access token with the host renderer. Have the helper render only the enabled features' JobOps variable names as Compose-compatible `KEY=value` lines. Quote literal values containing dollar signs or other special characters according to Compose env-file syntax.
2. Render to a temporary file in `/etc/jobops`, outside the checkout and image build context. Create it with mode `0600` and the deployment account as owner. After a successful render, atomically rename it to `/etc/jobops/runtime.env`. On failure, discard the temporary file and retain the previous version.
3. After rotation, run `docker compose up -d --force-recreate job-ops` so the service receives the new values.

#### Test the file contract

Run this smoke test in a disposable directory on a Docker host. It uses a dummy file and checks a nonsecret sentinel after rotation.

```sh
(
  set -eu
  work=$(mktemp -d)
  cd "$work"
  trap 'docker compose down >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
  cat >compose.yaml <<'YAML'
services:
  job-ops:
    image: busybox:1.36
    command: ["sleep", "3600"]
    env_file:
      - path: ./runtime.env
        required: true
YAML
  if docker compose config --quiet; then exit 1; fi
  umask 077
  echo 'JOBOPS_SENTINEL=initial' >runtime.tmp
  mv runtime.tmp runtime.env
  docker compose config --quiet
  docker compose up -d job-ops
  echo 'JOBOPS_SENTINEL=rotated' >runtime.tmp
  mv runtime.tmp runtime.env
  docker compose up -d --force-recreate job-ops
  docker compose exec -T job-ops sh -c 'test "$JOBOPS_SENTINEL" = rotated'
)
```

### Start JobOps

```bash
docker compose up -d
```

This pulls the pre-built image from GHCR and starts the API, UI, and scrapers in one container.

To build locally instead:

```bash
docker compose up -d --build
```

If GitHub rate limits the Camoufox download during a local build, supply
`GITHUB_TOKEN` in the build shell. Compose passes it to BuildKit as the optional
`github_token` build secret. Keep it out of the service env file.

## 2) Access the app and onboard

Open:

- **Dashboard**: `http://localhost:3005`

The onboarding flow saves three durable setup decisions:

1. **Workspace account**: On brand-new installs, create the first username/password account directly in onboarding. This first account becomes the system admin and owns the initial private workspace.
2. **Search preferences**: Select a required country, optionally enter preferred cities, and choose workplace styles. Remote, hybrid, and onsite are selected by default, and visa sponsorship is enabled by default. JobOps applies these values as defaults for future runs and sponsor-aware features.
3. **LLM provider**: Choose OpenRouter by default, or connect another supported hosted or local provider such as Atlas Cloud or a LiteLLM proxy. The step completes only after the server verifies and persists the connection.
4. **Resume review**: Upload a PDF/DOCX/Reactive Resume JSON, or connect Reactive Resume. JobOps shows the parsed resume and requires confirmation of the current document before setup completes.

Search terms are not part of onboarding. Choose or edit them when starting your first run.

Settings and user accounts are saved to the local database. If you are upgrading an older single-user install, JobOps migrates existing rows into one default private workspace. When `BASIC_AUTH_USER` and `BASIC_AUTH_PASSWORD` are present during that migration, they seed the first system admin account; otherwise onboarding requires first-run account setup before private APIs are usable.

System admins can create more users from **Settings → Environment & Workspaces**. Each created user receives a separate private workspace with isolated jobs, settings, resumes, integrations, PDFs, pipeline runs, chat, analytics, and post-application data.

### Verify the slim-image deployment

After onboarding, check the slim image through its deployed URL with demo mode disabled:

1. Request `GET /health` through the public hostname and expect HTTP 200.
2. Request `GET /api/jobs` without a session and expect HTTP 401.
3. Sign in at the same URL and open the jobs list. In the browser's Network panel, confirm the authenticated `GET /api/jobs` returns HTTP 200 and a response with `ok: true`.

## Hosted single-tenant mode

JobOps defaults to local/self-hosted mode when hosted flags are unset. Hosted mode is an env-gated deployment mode for running one configured tenant with multiple users in that tenant.

To enable hosted mode, set:

```bash
JOBOPS_APP_MODE=hosted
JOBOPS_HOSTED_TENANT_ID=tenant_hosted
```

`JOBOPS_HOSTED_TENANT_ID` is required in hosted mode. JobOps fails startup if `JOBOPS_APP_MODE=hosted` is set without a hosted tenant ID. The tenant must already exist in the database before hosted signup can create users for it; hosted signup does not create tenants.

Optional hosted capabilities default to disabled:

```bash
JOBOPS_HOSTED_SIGNUPS_ENABLED=false
JOBOPS_HOSTED_PLATFORM_LLM_ENABLED=false
JOBOPS_HOSTED_QUOTAS_ENABLED=false
```

These flags only affect hosted mode. Leaving `JOBOPS_APP_MODE` unset keeps the current first-run setup, private-workspace user creation, settings, and local behavior unchanged.

When `JOBOPS_HOSTED_PLATFORM_LLM_ENABLED=true`, every hosted account uses the deployment's configured LLM provider, model, and credentials. Free and Pro accounts share that AI configuration; their monthly hosted limits remain different.

When hosted mode is active, first-run setup is disabled. Hosted users must be created through hosted signup when `JOBOPS_HOSTED_SIGNUPS_ENABLED=true`, or by a later tenant-owner/admin user-management flow. Hosted signup appears on `/sign-in` as a **Create account** tab only when hosted mode and hosted signups are both enabled.

The Tracking Inbox is available only in local/self-hosted mode. Hosted mode hides it from navigation and redirects direct `/tracking-inbox` links to **Overview**.

## Single sign-on

JobOps can accept sign-ins from Google, GitHub, or a generic OpenID Connect provider alongside its own username/password accounts. Providers are enabled with environment variables, and each user connects one from **Settings → Environment & Workspaces → Security → Connected accounts**.

Behind a TLS-terminating reverse proxy, set the public URL explicitly so the registered redirect URI matches:

```bash
SSO_REDIRECT_BASE_URL=https://your-domain.com
SSO_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
SSO_GOOGLE_CLIENT_SECRET=your-client-secret
```

For provider-by-provider setup, redirect URIs, and just-in-time account creation, see:

- [Single Sign-On Setup](/docs/next/getting-started/sso-setup)

## Codex sign-in

For full Codex auth troubleshooting (including device-code authorization errors), see:

- [Codex Authentication](/docs/next/getting-started/codex-auth)

## Gmail OAuth (Tracking Inbox)

If you want Gmail integration, configure OAuth credentials.

### 1) Create Google OAuth credentials

In Google Cloud:

1. Configure OAuth consent screen.
2. Enable Gmail API.
3. Create OAuth client ID (`Web application`).
4. Add redirect URI:
  - `http://localhost:3005/oauth/gmail/callback`
  - Or your production URL, for example `https://your-domain.com/oauth/gmail/callback`

### 2) Configure environment variables

- `GMAIL_OAUTH_CLIENT_ID` (required)
- `GMAIL_OAUTH_CLIENT_SECRET` (required)
- `GMAIL_OAUTH_REDIRECT_URI` (optional, recommended in production)

### 3) Restart and connect

- Recreate the service with `docker compose up -d --force-recreate job-ops`
- Open Tracking Inbox and click **Connect Gmail**

For a full step-by-step setup, exact scope requirements, and troubleshooting, see:

- [Gmail OAuth Setup](/docs/next/getting-started/gmail-oauth-setup)

## Email-to-job matching overview

```mermaid
flowchart TD
    A[Recruitment email arrives in Gmail] --> B[Smart Router AI analyzes content]
    B --> C{How confident is the match?}

    C -->|95-100%| D[Auto-linked to job]
    D --> E[Timeline updated automatically]

    C -->|50-94%| F[Goes to Inbox for review with suggested job match]

    C -->|<50%| G{Is it relevant?}
    G -->|Yes| H[Goes to Inbox as orphan]
    G -->|No| I[Ignored]

    F --> J{User review}
    H --> J
    J -->|Approve| K[Linked to job + timeline update]
    J -->|Ignore| L[Marked not relevant]
```

## Persistent data

`./data` bind-mount stores:

- SQLite DB: `data/jobs.db`
- Generated PDFs: `data/pdfs/`
- Cloudflare challenge cookies: `data/cloudflare-cookies/`

## Public demo mode

Set `DEMO_MODE=true` for sandbox deployments.

Behavior in demo mode:

- Anonymous read-only access to the seeded demo workspace
- Works locally: browsing/filtering/viewing timelines
- Simulated: pipeline run/summarize/process/rescore/pdf/apply
- Blocked: settings writes, DB clear, backups
- Disabled: first-run account setup
- Auto-reset: every 6 hours

## Updating

```bash
git pull
docker compose pull
docker compose up -d
```

## Self-hosted Reactive Resume

If you self-host Reactive Resume, set:

- `RXRESUME_URL=http://rxresume.local.net`
- `RXRESUME_API_KEY=...` (or configure `rxresumeApiKey` in JobOps Settings)



## Local PDF rendering

JobOps supports 3 PDF renderers:

- `rxresume`: export the final PDF through RxResume
- `latex`: render locally from tailored resume data using LaTeX and `tectonic`
- `typst`: render locally from tailored resume data using Typst and a selectable theme

When using local renderers:

- The Docker image installs `tectonic` and `typst` for you.
- For non-Docker local runs, install `tectonic` yourself and optionally set `TECTONIC_BIN` if it is not on your `PATH`.
- For non-Docker local runs with Typst, install `typst` yourself and optionally set `TYPST_BIN` if it is not on your `PATH`.

RxResume remains the source of truth for base resume data, project visibility, and tailoring inputs when importing from Reactive Resume. Local renderers use the structured Design Resume data at render time.
