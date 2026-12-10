# Traceline: architecture

> Status: v1 · approved 2026-12-10
> Codegeist 2026 · category: **Apps for Software Teams** · research: [docs/research.md](docs/research.md)

## 1. Overview

**One line:** Traceline is an autonomous on-call investigator that lives inside Atlassian. When production breaks, the incident gets assigned to Traceline like any teammate. It investigates across Jira, JSM, Bitbucket, Confluence and Teamwork Graph, and returns an evidence-backed root-cause dossier with one-click, human-approved fixes. It follows the Resolve AI "Primary On-call" model, built entirely on Atlassian context.

**Problem:**
- When something breaks, the on-call engineer spends 30–60 minutes jumping between tabs to answer the same questions:
  - What changed?
  - Has this happened before?
  - How many customers are hit?
  - Who owns it?
- The answers already sit in Atlassian (PRs in Bitbucket, postmortems in Confluence, customer reports in JSM, links in Teamwork Graph), but nobody connects them under pressure.

**Users:**
- The on-call engineer (primary).
- The incident commander.
- Support leads, who need a plain-language status update.
- Engineering managers, who want postmortems that actually get written.

**Jobs to be done:**
1. "Tell me the most likely cause and show me why."
2. "Show me whether we've seen this before and what fixed it."
3. "Group the customer noise into one incident."
4. "Let me act (revert, assign, update support) without leaving the ticket."

**Success metrics (measured on the eval set, §13):**

| Metric | Target |
|---|---|
| Top-1 suspect accuracy | ≥ 70% |
| Top-3 suspect accuracy | ≥ 90% |
| Every claim in a dossier cites an existing evidence item | 100% |
| Median time from assignment to dossier | ≤ 90 s |
| Spike detected after the 3rd similar ticket | ≤ 60 s |
| Cost per investigation | ≤ $0.50 |

## 2. Scope

**In scope (v1, production quality):**
- Assignable remote agent (`rovo:agentConnector`), triggered by assignment, @mention, automation or Rovo chat.
- Automatic triggers:
  - A high-priority incident or bug is created.
  - A customer-ticket spike (≥ N similar tickets within a window, configurable).
- Parallel investigation:
  - Recent changes: PRs, commits, diffs, deployments.
  - Past incidents and runbooks in Confluence.
  - Duplicate and affected customer tickets in JSM.
  - Code ownership and on-call owner.
- Ranked suspect list with evidence, shown live in the Jira agent panel and saved as a dossier in a Jira issue panel.
- One-click actions, each needing human confirmation:
  - Revert PR.
  - Hotfix ticket assigned to the PR author.
  - Link duplicates to the master incident.
  - Customer-facing status update.
  - Draft postmortem in Confluence.
- Follow-up questions in chat ("why not PR #139?", "check the payments runbook").
- **Shadow mode**: suggest only, with a recorded "what I would have done".
- Full audit trail of every tool call and conclusion.
- Rovo actions exposed as an MCP server (`rovo:mcp`), so Rovo agents and IDE agents can call Traceline's tools.
- Teamwork Graph consumption (linked PRs and deployments for a work item).
- Admin configuration page: projects to watch, spike thresholds, repo↔service mapping, shadow mode on/off.

**Out of scope (later):**
- Telemetry and log ingestion (Datadog, Grafana). Possible later through Teamwork Graph connectors.
- Auto-merge of any fix. **Traceline never merges.**
- Server and Data Center editions.
- Languages other than English.

**Assumptions:**
- The customer uses Jira Cloud (+JSM), Confluence Cloud and Bitbucket Cloud.
- Bitbucket repos are linked to Jira (dev info).
- The LLM provider is the **OpenAI API** (user decision).

## 3. Requirements

**Functional:**
- **F1** Assigning a work item to Traceline, or @mentioning it, starts an investigation. Status streams into the Jira agent panel within 3 s.
- **F2** A new issue matching the configured trigger (project + priority/type filter) is auto-assigned to Traceline.
- **F3** When ≥ N tickets with the same symptom signature arrive in the window, Traceline creates one incident issue, links the reports and assigns the incident to itself.
- **F4** The investigation collects evidence from:
  - (a) changes merged or deployed in the lookback window before the incident's first signal;
  - (b) Confluence postmortems and runbooks;
  - (c) similar or duplicate Jira and JSM issues;
  - (d) file ownership.
- **F5** Evidence is limited to before the incident started (no future commits; see Resolve AI's failure mode in research §2).
- **F6** The dossier lists up to 3 ranked hypotheses. Each has a confidence band (High/Medium/Low), the reasons for it, and links to evidence. A claim with no evidence is rejected before output.
- **F7** The dossier is saved to the issue (entity property + issue panel). A short summary comment is added unless the admin turns comments off.
- **F8** Each action runs only after an explicit user click. It is idempotent, logged, and reversible where the platform allows.
- **F9** Follow-up chat reuses the investigation's context and can re-run single investigators.
- **F10** In shadow mode, actions are recorded as "would have done" and never run.
- **F11** MCP tools: `traceline_investigate`, `traceline_get_dossier`, `traceline_find_suspect_changes`, `traceline_find_similar_incidents`, `traceline_link_duplicates`.

**Non-functional:**
- **Latency:** first status ≤ 3 s; full dossier median ≤ 90 s, p95 ≤ 4 min (Jira allows up to 1 h).
- **Reliability:** an investigation survives a remote restart (durable task and job store). At-least-once event handling with idempotency keys.
- **Security:**
  - Reads use the invoking user's token, so users only see what they can access.
  - Writes are app-attributed.
  - Tenants are isolated by `installationId`.
  - FIT is verified on every inbound request.
- **Cost:** hard cap of $1.00 per investigation; a per-tenant daily cap is configurable.
- **Accessibility:** panels use Atlassian Design System components and tokens, are keyboard navigable, and respect `prefers-reduced-motion`.

## 4. System context

```mermaid
flowchart LR
  subgraph Atlassian Cloud site
    J[Jira + JSM]
    C[Confluence]
    TWG[(Teamwork Graph)]
    R[Rovo chat / agent panel]
    FA["Forge app A: traceline-jira<br/>agentConnector · issuePanel · triggers<br/>rovo:mcp + actions · adminPage"]
  end
  subgraph Bitbucket Cloud workspace
    B[Bitbucket repos]
    FB["Forge app B: traceline-bitbucket<br/>PR/push triggers · revert page"]
  end
  subgraph Traceline Engine on Railway
    API[A2A JSON-RPC + Forge Remote endpoints]
    Q[(Postgres + pg-boss queue)]
    ORC[Investigation orchestrator]
    W[Investigator workers]
  end
  OAI[OpenAI Responses API]

  J -- assign / @mention / chat --> R --> FA
  FA -- A2A 1.0 streaming --> API
  FA -- issue events --> API
  FB -- PR merged, push, deploy events + diffs --> API
  API --> Q --> ORC --> W
  W -- user/system tokens --> J & C
  FA -- requestTeamworkGraph asUser --> TWG
  W --> OAI
  ORC -- dossier, status --> API --> FA --> J
```

**How a request flows:**
1. A user assigns INC-42 to Traceline (or a trigger auto-assigns it).
2. Jira sends `SendStreamingMessage` to the engine with the FIT plus user and system tokens.
3. The engine opens a task, replies with SSE `TASK_STATE_WORKING`, and enqueues an `investigate` job.
4. The orchestrator plans the investigation and runs four investigators in parallel. Each pulls evidence through Atlassian APIs and the engine's own change index (filled by Forge app B).
5. The synthesizer ranks hypotheses and the verifier checks every citation.
6. The dossier is written to INC-42 (entity property + comment).
7. The task completes with a summary. The issue panel renders the full dossier with action buttons.

## 5. Tech stack

| Layer | Choice | Why | Rejected |
|---|---|---|---|
| Forge apps | Forge CLI, Node 24 runtime, TypeScript | Required platform. The reference remote-agent app uses Node 24 | — |
| Issue panel and admin UI | Forge **Custom UI** (React + Vite) with `@atlaskit/tokens`, Atlassian Design System and Motion (`motion/react`) | We need a rich timeline, evidence cards and calm motion; UI Kit can't animate | UI Kit (too limited for the dossier timeline) |
| Engine | Node 24, TypeScript, **Hono** HTTP server, SSE streaming | Small and fast, good streaming support, runs anywhere | Express (weaker streaming ergonomics), Next.js (no UI needed) |
| Queue and jobs | **pg-boss** on Postgres | Durable, retries and idempotency in one database, no Redis | BullMQ + Redis (extra infrastructure) |
| Database | **Postgres 17** (Railway) with Drizzle ORM | Relational task, evidence and audit data; full-text search for the change index | Forge SQL (the engine lives outside Forge) |
| LLM | **OpenAI Responses API** via the official `openai` SDK | User decision. Responses is OpenAI's recommended API for new projects, with strict function tools and structured outputs | Chat Completions (tool calling limited on luna), Agents SDK (we need fine control of streaming; ADR-4) |
| Models | `gpt-6.2-sol` orchestrator and synthesizer, `gpt-6-luna` investigators and signature extraction, `gpt-6.2-astra` only as an escalation | Cost vs. quality, see §7 | Astra everywhere (5× the cost of Sol with no evidence it's needed) |
| Validation | Zod (shared schemas between engine and UI) | Typed tool I/O and dossier schema | — |
| Tracing | OpenTelemetry → Langfuse (cloud free tier) | Traces every LLM call and tool call with cost | Custom logging only |
| Hosting | Railway (engine + Postgres) | Public HTTPS, managed Postgres, simple deploys | Cloudflare tunnel (dev only), Fly.io (fine, but more setup) |
| Testing | Vitest, Forge tunnel, eval harness (§13), Playwright for the panel | — | — |

## 6. Components

### 6.1 Forge app A: `traceline-jira` (installed on the Jira site, plus Confluence; see Spike S2)
- **`rovo:agentConnector` "Traceline"**: A2A 1.0, `streaming: true`, `appUserToken` and `appSystemToken` enabled, endpoint pointing at the engine.
- **`trigger`** on `avi:jira:created:issue` and `avi:jira:updated:issue`. Sends issue events to the engine (Forge Remote) for:
  - auto-assignment (F2);
  - spike detection (F3);
  - recording incident timestamps.
- **`jira:issuePanel` "Incident investigation"** (Custom UI): renders the dossier from the issue entity property and fires actions. Its resolver also calls **Teamwork Graph** `requestTeamworkGraph` as the user, using ready-made queries for linked PRs and deployments. The result goes to the engine as extra evidence and is shown in the panel.
- **`rovo:mcp` "Traceline"** plus `action` modules (F11), backed by Forge functions that call the engine through Forge Remote.
- **`jira:adminPage`** (`useAsConfig`): watched projects, trigger filters, spike thresholds, repo↔service map, shadow mode, comment policy. Signs the `installationId` and sends it to the engine.
- **`avi:forge:installed:app`** trigger: registers the tenant (cloudId, base URL) with the engine.

### 6.2 Forge app B: `traceline-bitbucket` (installed on the Bitbucket workspace)
Two apps because one Forge app reportedly can't hold both Bitbucket workspace and Jira site scopes (research §3).
- **Triggers** on PR fulfilled (merged) and repo push. On each event it collects PR metadata, the merge commit, changed files and the **diff** (`requestBitbucket` as the app), and posts them to the engine's change index. Diffs are captured at merge time, so investigations never need Bitbucket tokens on demand.
- **Deployment events** (Bitbucket Pipelines deployments), when available, are recorded as a "deployed to env X at T" change event.
- **Repository page "Traceline revert"**: the human-in-the-loop page for revert PRs. The Jira panel deep-links here with a signed action ID. The user reviews the revert preview and clicks Confirm. The app then creates branch `traceline/revert-<pr>` and opens a PR. It **never merges**.
- Linking app B to tenant A: the admin page in A generates a one-time link code that the B config page accepts. The engine joins them by workspace UUID and cloudId.

### 6.3 Traceline engine (Railway)
- **Transport:**
  - `/a2a/json-rpc` handles `SendMessage`, `SendStreamingMessage`, `GetTask`, `SubscribeToTask` and `CancelTask`.
  - `/forge/*` serves Forge Remote endpoints (events, actions, config).
  - `/bitbucket/*` receives change ingestion.
  - FIT/JWKS verification middleware runs on every route.
- **Task manager:** maps A2A tasks and contexts to investigations. Enforces one active task per context. Keeps tasks readable for ≥ 1 h after completion (required by Jira). Streams status events from the investigation event bus (Postgres `LISTEN/NOTIFY`).
- **Spike detector:**
  1. Each new support ticket gets a symptom signature from `gpt-6-luna` (structured output: `service`, `symptom`, `error_signature`, `customer_impact`).
  2. Signatures are matched against open clusters in a sliding window.
  3. At the threshold, it creates the incident through Jira REST (system token), links the reports and assigns the incident to the Traceline agent account.
- **Investigation orchestrator and workers:** see §7.
- **Action executor:** carries out confirmed actions idempotently (key = `dossierId:actionType:target`) and writes the audit log.
- **Change index:** a Postgres table of PRs, commits, diffs (truncated per file) and deploys, keyed by repo and service, with full-text search (`tsvector`) over paths, symbols and messages.

**Failure behavior:**
- If an investigator fails, the dossier is still produced and marks that source "unavailable", with lower confidence.
- If OpenAI fails, retry with backoff. If it keeps failing, the task ends `TASK_STATE_FAILED` with the partial evidence attached.
- If the budget is exceeded, the investigation stops early, produces a dossier from the evidence it has, and flags it.

## 7. AI / agent architecture

**Pattern: orchestrator–workers with a verifier.** Code controls the steps; the LLM decides inside them. The task is broad and its parts are independent (changes, history, customer signal, ownership), which fits parallel workers. The steps themselves are known, so it isn't an open-ended autonomous loop. Verification is deterministic plus one LLM critique, and is capped.

```mermaid
flowchart TD
  T[Trigger: assignment / spike / mention / MCP] --> P["Planner (gpt-6.2-sol)<br/>parses the incident: service, symptom,<br/>error signature, start time T0, lookback"]
  P --> CH["Change investigator (gpt-6-luna)<br/>change index + TWG + diffs"]
  P --> KN["Knowledge investigator (gpt-6-luna)<br/>Confluence postmortems/runbooks (CQL)"]
  P --> SG["Signal investigator (gpt-6-luna)<br/>JQL duplicates, affected customers, spike stats"]
  P --> OW["Ownership investigator (code only)<br/>file authors, reviewers, on-call"]
  CH & KN & SG & OW --> E[(Evidence store: typed items with IDs)]
  E --> S["Synthesizer (gpt-6.2-sol, effort high)<br/>ranked hypotheses + actions"]
  S --> V{"Verifier<br/>code: every claim cites real evidence,<br/>timestamps < T0, schema valid"}
  V -- fail, max 2 rounds --> S
  V -- low confidence and evidence conflicts --> X["Escalate once to gpt-6.2-astra"]
  V -- pass --> D[Dossier → Jira]
  X --> V
```

**Agents:**

| Agent | Model / effort | Tools | Output |
|---|---|---|---|
| Planner | `gpt-6.2-sol`, medium | none (structured output) | `IncidentBrief` {service, symptoms[], errorSignature, t0, lookbackHours, hypothesesToTest[]} |
| Change investigator | `gpt-6-luna`, medium | `search_changes`, `get_diff`, `get_twg_linked_changes` | `Evidence[]` of kind `change` with suspicion features |
| Knowledge investigator | `gpt-6-luna`, low | `search_confluence`, `get_page_excerpt` | `Evidence[]` of kind `prior_incident` / `runbook` |
| Signal investigator | `gpt-6-luna`, low | `search_issues`, `get_issue`, `get_spike_cluster` | `Evidence[]` of kind `customer_signal` / `duplicate` |
| Ownership investigator | deterministic code | Bitbucket metadata in the change index | `Evidence[]` of kind `owner` |
| Synthesizer | `gpt-6.2-sol`, high | none (structured output, `Dossier` schema) | `Dossier` |
| Verifier | code + optional Sol critique | — | pass/fail with reasons |

**Scoring and calibration:**
- Change suspicion is a **deterministic feature score** that the synthesizer must explain:
  - time proximity to T0;
  - service/repo match;
  - overlap between files or symbols and the error signature;
  - match with a past postmortem;
  - diff risk markers (config, migrations, dependency bumps, error handling removed);
  - whether it was deployed to the affected environment.
- The LLM can reorder suspects only with a stated reason.
- Confidence bands (High/Medium/Low) come from score margins calibrated on the eval set. **No fake percentages.**

**Context and memory:**
- Each worker gets only the `IncidentBrief` and its own tools, and returns compact `Evidence` (≤ 1.5k tokens each; diffs are summarized per hunk, raw text stays in the evidence store).
- Follow-up chat loads the dossier and evidence IDs, not raw transcripts.
- No memory is shared across tenants or users.

**Tool contracts:**
- All tools are OpenAI function tools with **strict JSON schemas** (Zod → JSON Schema), named per namespace (`changes_search`, `confluence_search`, ...).
- They return IDs + summaries, are paginated, and return actionable error strings.
- Investigator tools are **read-only**. LLMs have no write tools at all. Writes happen only in the action executor after a human click.

**Guardrails:**
- **Prompt injection:** ticket text, comments, diffs and Confluence pages are untrusted. They are wrapped in delimited data blocks, and the system prompt says to treat them as data. Because LLMs have no write tools, an injection can at worst distort a dossier, which the verifier and the human review catch.
- **Time bound:** tools filter by `before = T0 + grace`.
- **Budgets:** max 12 tool calls per worker, max 3 synthesis rounds, $1.00 cost cap per investigation (tracked from `usage`), 4-minute wall clock.
- **Output:** dossier schema validation; links checked against the evidence store; PII (emails, phone numbers) redacted in customer-facing status drafts.

**Human in the loop:** every action button opens a confirm step showing exactly what will happen (diff preview, ticket fields, comment text). Shadow mode turns all actions into recorded suggestions.

**Cost per investigation** (estimated before measurement; measured in §13):
- Planner: Sol ~3k input / 0.5k output.
- 3 Luna workers: ~15k input / 3k output each.
- Synthesizer: Sol ~12k input / 2k output.
- Total ≈ $0.06–0.12. Astra escalation adds ~$0.30.
- Spike signatures: ~$0.0005 per ticket.

**Fallbacks:** if Sol is unavailable, retry, then use Astra. If Luna is unavailable, use Sol for workers. If all models fail, return a deterministic-only dossier (ranked by feature score) clearly labeled "AI unavailable".

## 8. Data model (Postgres)

```mermaid
erDiagram
  TENANT ||--o{ INVESTIGATION : has
  TENANT ||--o{ CHANGE_EVENT : indexes
  TENANT ||--o{ SIGNAL_CLUSTER : detects
  INVESTIGATION ||--o{ EVIDENCE : collects
  INVESTIGATION ||--|| DOSSIER : produces
  INVESTIGATION ||--o{ A2A_TASK : "served by"
  DOSSIER ||--o{ ACTION : offers
  INVESTIGATION ||--o{ AUDIT_EVENT : logs
  SIGNAL_CLUSTER ||--o{ CLUSTER_MEMBER : groups
  TENANT { uuid id; text cloud_id; text installation_id; text bb_workspace_uuid; jsonb config; bool shadow_mode }
  CHANGE_EVENT { uuid id; text repo; text service; text kind; text pr_id; text commit; text author_account; timestamptz at; jsonb files; text diff_excerpt; tsvector search }
  INVESTIGATION { uuid id; text issue_key; text trigger; timestamptz t0; text status; numeric cost_usd; jsonb brief }
  EVIDENCE { uuid id; text kind; text source_url; jsonb data; real score; timestamptz observed_at }
  DOSSIER { uuid id; int version; jsonb hypotheses; jsonb actions; text summary }
  ACTION { uuid id; text type; text idempotency_key; text status; text actor_account; jsonb payload; jsonb result }
  A2A_TASK { text id; text context_id; text state; text user_account; jsonb last_message }
  SIGNAL_CLUSTER { uuid id; text signature; int count; timestamptz window_start; text incident_key }
  CLUSTER_MEMBER { uuid cluster_id; text issue_key }
  AUDIT_EVENT { uuid id; text actor; text type; jsonb payload; timestamptz at }
```

- Indexes:
  - `change_event(tenant_id, service, at desc)`;
  - GIN on `change_event.search`;
  - `investigation(tenant_id, issue_key)`;
  - unique `action(idempotency_key)`.
- Retention: diffs and evidence 90 days; audit 1 year; all tenant data deleted on uninstall (`preUninstall` trigger).
- Migrations: Drizzle Kit, run on deploy.

## 9. API design

- **A2A** (`POST /a2a/json-rpc`): A2A 1.0 JSON-RPC methods, SSE for streaming. Error codes per spec; `-32004` when subscribing to a finished task.
- **Forge Remote endpoints** (FIT-verified):
  - `POST /forge/events/issue`: issue created/updated.
  - `POST /forge/installed`: tenant registration.
  - `POST /forge/config`: read/write config.
  - `POST /forge/actions/:type`: confirmed action.
  - `POST /forge/mcp/:tool`: MCP tool backends.
  - `POST /forge/twg-evidence`: TWG results pushed from the panel resolver.
- **Bitbucket ingestion** (FIT-verified, app B): `POST /bitbucket/change` (PR merged, push, deploy).
- **Dossier contract** (Zod, shared): `Dossier { summary, severity, t0, hypotheses: [{rank, title, confidence: "high"|"medium"|"low", reasons[], evidenceIds[], suspectChange?}], similarIncidents[], affectedCustomers{count, sampleKeys[]}, recommendedActions[] }`.
- **Rate limits:**
  - Engine: per-tenant token bucket (60 investigations/hour default).
  - Jira and Confluence: honor `Retry-After` and back off.
  - OpenAI: SDK retries plus a concurrency limit of 8 calls per tenant.

## 10. Key flows

### 10.1 Assignment → dossier (main flow)
```mermaid
sequenceDiagram
  participant U as On-call engineer
  participant J as Jira
  participant E as Engine
  participant W as Workers
  participant O as OpenAI
  U->>J: Assign INC-42 to Traceline
  J->>E: SendStreamingMessage (FIT, user token, issue data)
  E-->>J: SSE Task WORKING "Reading the incident..."
  E->>O: Planner → IncidentBrief
  E-->>J: status "Checking 9 changes in payments-service since 13:40"
  par investigators
    E->>W: Change / Knowledge / Signal / Ownership
    W->>O: tool loops (luna)
    W->>J: JQL, Confluence CQL (user token)
  end
  E-->>J: status "Found matching postmortem PM-2025-11"
  E->>O: Synthesizer → Dossier
  E->>E: Verifier (citations, T0 bound)
  E->>J: Set issue property + summary comment (system token)
  E-->>J: SSE Task COMPLETED (summary + top suspect)
  U->>J: Opens Incident investigation panel → full dossier + actions
```
**Failure paths:**
- The SSE stream drops: Jira calls `SubscribeToTask` and the engine resumes from the task state.
- An investigator times out: its source is marked unavailable.
- The verifier fails twice: the dossier is published with lower confidence and an "unverified claims removed" note.

### 10.2 Customer spike → incident
Customer tickets arrive → app A trigger → engine signature (luna) → cluster count reaches the threshold within the window → engine creates INC (system token) with links to every report → assigns it to the Traceline agent → flow 10.1 starts. Tickets arriving later attach to the open cluster and incident.

### 10.3 Revert PR (human-approved)
1. The user clicks "Prepare revert of PR #142" in the panel.
2. The engine checks safety: for each file, is the file on `main` still the same as at the merge commit?
3. **Safe:** the user is deep-linked to app B's revert page, which shows a preview. On Confirm, app B builds the revert:
   - restores the parent versions of the files through `POST /2.0/repositories/{ws}/{repo}/src` onto branch `traceline/revert-142`;
   - opens a PR assigned to the original author, linked to INC-42.
4. **Unsafe (later edits to those files):** the button becomes "Create hotfix ticket" instead. It creates a Jira issue assigned to the PR author with the dossier attached.

### 10.4 Follow-up chat
"Why not PR #139?" arrives in Rovo chat with the same `contextId`. The engine loads the dossier and evidence and answers with the synthesizer in chat mode, using read-only tools. If the user asks for a re-check, the relevant investigator runs again and the dossier version is bumped.

### 10.5 Resolution → postmortem
When the incident moves to Resolved, the update trigger fires. The engine drafts a Confluence postmortem (timeline, cause, fix, follow-ups) as a **draft** page and posts a link in the issue. A human publishes it. Published postmortems feed the Knowledge investigator, so the system gets better with every incident.

## 11. Security and privacy

- **Authentication:**
  - FIT verified with JWKS on every inbound call.
  - Admin config identity uses signed `installationId` JWTs (HMAC secret in Railway env).
- **Authorization:**
  - Investigations read with `appUserToken`, so they respect the invoking user's permissions.
  - Spike-triggered investigations run as the app, see only projects the admin selected, and the panel shows only evidence the viewer can open. Links are re-checked with the viewer's token in the panel resolver.
- **Secrets:** OpenAI key and HMAC secret in Railway env vars. Forge secrets in encrypted Forge env vars. Nothing in the repo; `.env.example` only.
- **Threat model:**

  | Risk | Mitigation |
  |---|---|
  | Prompt injection via ticket, diff or page content | Data/instruction separation, no LLM write tools, verifier, human confirmation |
  | Cross-tenant leakage | Every query scoped by `tenant_id` (enforced in the repository layer), no shared memory, tenant ID taken from the verified FIT |
  | Privilege escalation through the system token | System token only for writes the admin configured; reads use the user token |
  | Replay of action links | Signed, single-use, 10-minute action IDs bound to the user account |
  | Data sent to OpenAI | Only the excerpts needed. API data isn't used for training by default (OpenAI policy, VERIFY wording). Disclosed in the listing and admin page. Emails and phone numbers redacted |

- **Data retention:** see §8. Uninstall deletes the tenant's data.

## 12. Reliability and observability

- **Idempotency:**
  - Event handling keyed by `(tenant, issueId, eventTimestamp)`.
  - Change ingestion keyed by `(repo, commit)`.
  - Actions keyed by an idempotency key.
- **Retries:** pg-boss with exponential backoff (max 5). OpenAI and Atlassian calls honor `Retry-After`.
- **Timeouts:** per tool call 20 s, per worker 90 s, per investigation 4 min.
- **Tracing:** OpenTelemetry spans per investigation → worker → LLM call → tool call, exported to Langfuse with token cost.
- **Logging:** structured JSON logs with tenant and investigation IDs. No raw customer text in logs.
- **Metrics:** investigation latency, success/failure, cost, top-k accuracy (shadow-mode feedback), spike detections.
- **Alerts:** error rate > 5% or p95 latency > 5 min triggers a Railway alert.
- **Backups:** daily Railway Postgres backups.

## 13. Testing strategy

- **Unit (Vitest):** scorers, verifier, signature clustering, revert safety check, FIT verification, A2A state machine.
- **Integration:** A2A conformance against the reference app's simulator scenarios ([explore-forge-remote-agent](https://github.com/atlassian-labs/explore-forge-remote-agent)); Forge tunnel against a dev site.
- **End to end:** a seeded Atlassian dev site (see Demo world below), driven by a script and Playwright on the issue panel. Covers assignment → dossier → revert PR, plus spike → incident.
- **AI evals (built before prompt tuning):**
  - 30 incident scenarios, each with a ground-truth culprit (planted bug PRs over several services, decoy PRs, past postmortems, noisy tickets).
  - Metrics: top-1/top-3 accuracy, citation validity, time-bound violations (must be 0), latency, cost.
  - The LLM judge (`gpt-6.2-sol`) scores dossier clarity against a rubric.
  - Runs in CI whenever a prompt or model changes; results go in `docs/evals.md`.
- **Demo world (seed data, also used in tests):**
  - A Bitbucket workspace with 3 real services (`payments-service`, `checkout-web`, `notifications`) and a real commit history.
  - A Confluence space with 6 postmortems and 4 runbooks.
  - A JSM project with customers.
  - A seeding script that creates all of it from `fixtures/`.

## 14. Deployment and environments

- **Forge:** `development` (tunnel), `staging`, `production` environments for both apps. The judges' install link points to production.
- **Engine:** Railway service + Postgres. Preview environment per PR, production on `main`. GitHub Actions run lint, typecheck, unit tests, evals (on prompt changes) and Forge lint.
- **Environment variables:**
  - `OPENAI_API_KEY`
  - `DATABASE_URL`
  - `ACTION_SIGNING_SECRET`
  - `CONFIG_JWT_SECRET`
  - `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY`
  - `FORGE_APP_A_ID` / `FORGE_APP_B_ID`
  - `PUBLIC_BASE_URL`
- **Estimated cost:** Railway ~$5–20/month; OpenAI ~$0.10 per investigation (≈ $10 for 100 demo and eval runs); Forge consumption pricing (low at demo volume); Langfuse free tier.

## 15. Milestones

Each milestone ships and gets pushed on its own.

1. **M0 Spikes** (§16): two-app split, Confluence access from app A, TWG queries, remote token behavior. *Done when each spike has a written yes/no with evidence in `docs/spikes.md`.*
2. **M1 Engine skeleton + A2A:** assign an issue → streamed "hello" status → COMPLETED. FIT verified, tasks stored durably. *Done when it passes the reference simulator scenarios.*
3. **M2 Change index:** app B ingests PR merges with diffs; search works. *Done when merging a PR in the demo repo shows up in the index within 10 s.*
4. **M3 Investigation pipeline:** planner, 4 investigators, synthesizer, verifier, dossier written to the issue. *Done at ≥ 60% top-1 on the first 15 eval cases.*
5. **M4 Issue panel:** dossier timeline, evidence cards, TWG panel section, motion. *Done when the panel renders every dossier field and Playwright passes.*
6. **M5 Actions:** link duplicates, hotfix ticket, status update, revert PR (app B page), shadow mode. *Done when each action is idempotent and audited.*
7. **M6 Spike detection + auto-triggers.** *Done when the 3rd similar ticket creates an incident within 60 s.*
8. **M7 MCP + follow-up chat + postmortem drafts.**
9. **M8 Evals at target, hardening, demo world script, Marketplace submission, video.**

## 16. Risks and open questions

**Spikes (M0):**
- **S1:** One app with both Jira and Bitbucket scopes? If yes, merge into a single app.
- **S2:** Can app A's remote tokens call Confluence (app installed on Confluence too)? Fallback: Confluence search via a Forge function in a Confluence-installed module, posting results to the engine.
- **S3:** Do TWG ready-made queries work from the issue panel resolver on our dev site? Fallback: rely on our own change index; TWG becomes optional.
- **S4:** Does `rovo:mcp` work alongside `rovo:agentConnector` in the same app?
- **S5:** Can the engine create Jira issues and assign them to the agent account with the system token?

**Other risks:**
- **Ops Expert overlap** with the Innovation criterion. Mitigation: lead with code-level diff evidence, customer-spike detection, availability on any plan, assignable teammate + approved actions, and the postmortem feedback loop.
- **A2A / agentConnector is new** and its behavior may change. Pinned to A2A 1.0; conformance tests.
- **LLM accuracy.** Deterministic scoring as the backbone, plus evals and the verifier.

**Resolved questions (2026-12-10):**
1. Name stays **Traceline**.
2. Bonus prizes are not a design driver. The goal is solving the on-call problem for real teams; bonuses follow from good design.
3. Hosting: Railway (user's paid account).
4. Environment: a real setup, not a seeded demo. Forge demo site (enterprise Jira + JSM + Confluence + Rovo) used as a real workspace with our own projects, plus a real Bitbucket Cloud workspace with real services and real PRs, linked to the site.

## 17. Decisions log

| # | Date | Decision | Why | Alternatives |
|---|---|---|---|---|
| 1 | 2026-12-10 | Remote agent via `rovo:agentConnector` | Gives the Resolve-style assignable on-call teammate; long jobs (up to 1 h); our own model and tools; Agents bonus | `rovo:agent` only (no assignment, Forge time limits) |
| 2 | 2026-12-10 | Two Forge apps (Jira, Bitbucket) + shared engine | Reported scope conflict between Jira and Bitbucket; diffs captured at merge time | Single app (blocked), Bitbucket OAuth from engine (breaks Forge auth model) |
| 3 | 2026-12-10 | OpenAI API (Responses) | User decision; Responses recommended for new projects | Claude API, Forge LLMs |
| 4 | 2026-12-10 | Hand-written orchestration on the Responses API, not the Agents SDK | Fixed steps with parallel workers; need exact streaming of status into A2A, budgets and the verifier gate | `@openai/agents` (more abstraction than needed) |
| 5 | 2026-12-10 | Deterministic suspicion score + LLM explanation, confidence bands | Judges value real, inspectable logic; avoids fake percentages | LLM-only ranking |
| 6 | 2026-12-10 | No write tools for LLMs; all writes need a human click | Safety against prompt injection; matches Resolve-style trust building | Autonomous remediation |
| 7 | 2026-12-10 | Postgres + pg-boss on Railway | One durable store for tasks, jobs, evidence and audit | Redis/BullMQ, Forge storage |
| 8 | 2026-12-10 | Forge demo site (`forge site provision`) as the working site | Includes Rovo; the free developer site reportedly lacks Rovo chat and agents | Free developer site (no Rovo), paid Standard trial |
| 9 | 2026-12-10 | Problem first, not bonus-driven | User direction: build something that really solves on-call pain | Optimizing the feature list for bonus categories |
