# Traceline: research notes

Collected 2026-12-10 for Codegeist 2026 ("Build with context. Ship with confidence."). Every claim links to its source. Items marked **VERIFY** are unconfirmed or come only from community reports; each one maps to a spike in ARCHITECTURE.md §16.

## 1. The hackathon (from the Devpost page)

- Build on Forge and integrate with at least one of Jira, Confluence, JSM, Bitbucket, Teamwork Graph or Rovo.
- Categories: Software Teams, Business Teams, Specialized Industries. Traceline enters **Apps for Software Teams**. The page's examples for that category are "deployment awareness" and "issue triage that actually understands what matters".
- Judging has five criteria at 20% each:
  - Technological implementation: "not just a shallow wrapper or a single hardcoded demo path".
  - Design: "complete, coherent product experience".
  - Potential impact.
  - Innovation: "does the project differ from existing concepts".
  - Presentation: the video shows the product working end to end.
- Bonus prizes ($1,500 × 6 each):
  - **Agents**: `rovo:agent`, `rovo:agentConnector`, or reusable `rovo:skill`/`rovo:action`.
  - **MCP**: a Forge app exposing an MCP server.
  - **Teamwork Graph**: connects data into and/or consumes the TWG API.
  - **Marketplace**: published, or submitted for listing.
- Forge LLMs are optional and no credits are provided.
- Submission: an install link with test instructions, a public YouTube video under 5 minutes, the chosen category and bonuses, and an explanation of the technology.
- Aggregators say one submission can win at most one category prize and one bonus prize. **VERIFY** against the official rules ([thegenaimagazine](https://thegenaimagazine.com/atlassian-codegeist-2026-hackathon-prizes-mcp-ideas)).

## 2. Comparable products

### Resolve AI (the reference product)
- **Primary On-call** takes the page, investigates "across telemetry, infrastructure, code, and operational knowledge", closes what it can, and escalates to a human with the investigation attached. It also groups related alerts into a single problem ([Resolve AI news](https://resolve.ai/news/introduces-SRE-1-model-and-primary-on-call), [SiliconANGLE](https://siliconangle.com/2026/11/19/resolve-ais-sre-1-model-finds-root-causes-of-production-alerts-as-ai-agents-go-on-call/)).
- **Shadow mode** records the call the agent *would* have made on each page. Every investigation and decision is recorded for review ([Inside SRE-1](https://theairuntime.com/p/inside-sre-1-how-resolveai-built)).
- **SRE-1** is a 27B model trained with reinforcement learning for root-cause work. Company-reported figures: up to 80% of pages handled without a human, up to 95% root-cause accuracy. Their research flags a failure mode where the agent "discovers its own incident's fix" in later commits, so investigations must be time-bounded.
- What Traceline takes from it: the on-call loop, alert grouping, an evidence trail, shadow mode, and limiting evidence to what existed at incident time.

### Atlassian Ops Expert (formerly Rovo Ops), the built-in alternative
- Built into JSM. It investigates incidents and suggests likely root causes from historical data, drafts stakeholder communications, and writes post-incident reviews. Its Teamwork Graph links deployments, PRs and feature flags. Only on Service Collection **Premium and Enterprise** plans ([support docs](https://support.atlassian.com/rovo/docs/using-ops-guide/), [AI for IT ops](https://www.atlassian.com/collections/service/guides/ai-it-operations)).
- How Traceline differs:
  1. It reads diffs at the code level and matches them to the incident's error signature.
  2. It detects incidents from support-ticket spikes before monitoring catches them.
  3. It works on any plan.
  4. You assign the incident to it as an on-call teammate, and it offers human-approved one-click fixes (revert PR, hotfix ticket, duplicate linking).
  5. It writes a postmortem back to Confluence, so each incident adds to the history it searches next time.

### Other Codegeist 2026 entries nearby (public repos)
- [green-light](https://github.com/A-RYAN-1/green-light), [contextpilot-forge](https://github.com/ccfdfvapour/contextpilot-forge), [shipmill](https://github.com/shipmill/shipmill-atlassian), [arbonomous](https://github.com/arbonomous/hack-2026-atlassian-codegeist).
- All of them check whether a release is safe *before* shipping. Traceline works *after* a production break. That lane is uncrowded.

## 3. Platform facts

### Forge Remote Agents (`rovo:agentConnector`)
Source: [Integrate remote agents with Jira](https://developer.atlassian.com/platform/forge/remote-agents-in-jira/), last updated 2026-12-07.
- Remote agents "can be assigned work items, @mentioned in comments, and chatted with via the Rovo Chat panel". The agent runs on our own infrastructure; the Forge app sits in between.
- Protocol is **A2A 1.0** over JSON-RPC (0.3 is rejected at deploy, per the [migration guide](https://developer.atlassian.com/platform/forge/migrate-remote-agents-in-jira-from-a2a-0.3-to-1.0/)). Methods we must implement: `SendMessage`, `SendStreamingMessage`, `GetTask`, `SubscribeToTask`, `CancelTask`.
- `invocationType` values: `ISSUE_ASSIGNMENT`, `ISSUE_COMMENT_MENTION`, `ISSUE_WORKFLOW_ASSIGNMENT`, `ISSUE_MANUAL_TRIGGER`, `AUTOMATION`.
- The data part of each message carries `userAccountId`, `agentAccountId`, `issue.id/key/summary/description`, `comment.body` and `automation.prompt`.
- With `streaming: true`, status updates show live in the Jira agent panel. Jira waits up to **1 hour** per task and polls `GetTask` about every 10 minutes as a backup.
- Task states: SUBMITTED, WORKING, INPUT_REQUIRED, AUTH_REQUIRED, then COMPLETED, FAILED, CANCELED or REJECTED. INPUT_REQUIRED lets the user "Refine in Chat".
- Auth:
  - Every inbound request carries a Forge Invocation Token (FIT) that we must verify against JWKS.
  - `appUserToken` acts as the invoking user and is the default for reading user data. `appSystemToken` acts as the app and is used for app-attributed writes.
  - Calls go through `https://api.atlassian.com/ex/jira/{cloudId}/...`.
- Conversations are private to the user. Status updates are **not** copied to the work item, so we must write the dossier to the issue ourselves.
- Reference app: [atlassian-labs/explore-forge-remote-agent](https://github.com/atlassian-labs/explore-forge-remote-agent). It uses an in-memory store and a Cloudflare tunnel; a production version needs durable task storage.

### Rovo modules and MCP
- `rovo:agent` uses prompt + actions + skills ([module ref](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-agent/)).
- `rovo:mcp` (Preview) "lets you expose actions as tools". At most one per app, max 50 actions. Third-party clients connect at `https://mcp.atlassian.com/forge/<appId>` with OAuth 2.1 once an admin enables it. From **2027-01-05**, apps with `rovo:mcp` must also define `app.rovo` metadata ([module ref](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/), [RFC-134](https://community.developer.atlassian.com/t/rfc-134-forge-rovo-tools-and-mcp/100683)).
- Rovo agents triggered from automation may fail to run their write skills; community reports exist ([thread](https://community.atlassian.com/forums/Rovo-questions/Rovo-Agent-with-Jira-Skills-Edit-issue-Transition-issue-works/qaq-p/3269835)). So **all writes go through our own functions**.

### Teamwork Graph API (EAP)
- Calls use `api.asUser().requestTeamworkGraph`. Scopes look like `read:graph:pull-request:external` and `read:graph:deployment:external` ([Call the TWG API](https://developer.atlassian.com/platform/teamwork-graph/call-the-teamwork-graph-api/)).
- Free-form `cypherQuery` is reportedly blocked for apps; ready-made queries such as `jiraWorkItemDevelopmentArtifacts`, `jiraWorkItemLinkedExternalPullRequests` and `jiraWorkItemLinkedExternalDeployments` work ([issue](https://github.com/shipmill/shipmill-atlassian/issues/25)). **VERIFY**
- These calls work from a UI resolver but reportedly fail inside a Rovo action with "User is not permitted to query this organization" ([thread](https://community.developer.atlassian.com/t/requestteamworkgraph-works-from-a-ui-resolver-but-returns-user-is-not-permitted-to-query-this-organization-inside-a-rovo-action/104086)). **VERIFY**
- Work items are referenced by ARI (`ari:cloud:jira:{cloudId}:issue/{numericId}`), not by key ([DEV](https://dev.to/mihai_leanzero/atlassian-teamwork-graph-api-forge-rovo-agent-3mcc)).

### Bitbucket in Forge
- `requestBitbucket` calls the Bitbucket Cloud REST API ([docs](https://developer.atlassian.com/platform/forge/apis-reference/fetch-api-product.requestbitbucket/)). Bitbucket triggers include PR events ([automate Bitbucket](https://developer.atlassian.com/platform/forge/automate-bitbucket-using-triggers)).
- Several 2026 community projects report that **one Forge app cannot hold both Bitbucket workspace scopes and Jira site scopes**, and that installs are per product. They split into two apps ([PreFlight #49](https://github.com/hoangviet2/PreFlight/issues/49), [ECO-329](https://jira.atlassian.com/browse/ECO-329)). **VERIFY**. Our design assumes two apps either way.

### Forge runtime limits
- Timeouts:
  - UI functions: 25 s.
  - Web trigger, action and `rovo:agentConnector` endpoints: 55 s.
  - Async-event and scheduled consumers: up to **900 s** via `timeoutSeconds`.
  - Events invoked by Forge Remote: 5 s.
  - Source: [invocation limits](https://developer.atlassian.com/platform/forge/limits-invocation/).
- Async events: max 50 per push, 500/min, 200 KB per push. Delay up to 15 minutes. At-least-once delivery within 24 h ([async events](https://developer.atlassian.com/platform/forge/runtime-reference/async-events-api/)).
- KVS: 240 KiB per value. Custom entities: 20 per app. Forge SQL: 1 GiB per install in production ([KVS limits](https://developer.atlassian.com/platform/forge/limits-kvs-ce/), [SQL limits](https://developer.atlassian.com/platform/forge/limits-sql/)).
- Jira events: `avi:jira:created:issue`, `avi:jira:updated:issue`, `avi:jira:commented:issue`, `avi:jira:assigned:issue`. JSM-specific events only cover request types and service desks; ticket creation arrives as a normal Jira issue event ([Jira events](https://developer.atlassian.com/platform/forge/events-reference/jira/), [JSM events](https://developer.atlassian.com/platform/forge/events-reference/jira-service-management/)).
- Forge moved to consumption pricing on 2026-01-01.

### LLMs
- Forge LLMs (Atlassian-hosted Claude, `@forge/llm`) qualify for "Runs on Atlassian" but are billed to the developer with no free tier ([docs](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api/), [pricing](https://developer.atlassian.com/platform/forge/runtime-reference/forge-llms-api-pricing/)).
- **Decision (user, 2026-12-10): use the OpenAI API.** Our investigation engine runs on our own remote (required by `rovo:agentConnector` anyway), so it calls OpenAI directly with the official `openai` Node SDK.
- Models, from OpenAI's official docs (read 2026-12-10: [models](https://developers.openai.com/api/docs/models), [pricing](https://developers.openai.com/api/docs/pricing)):

  | Model | Role | Input / output per 1M tokens | Cached input | Context |
  |---|---|---|---|---|
  | `gpt-6.2-astra` | flagship, complex reasoning | $8 / $40 | $0.40 | 1.05M |
  | `gpt-6.2-sol` | balanced | $2 / $10 | $0.10 | 1.05M |
  | `gpt-6-luna` | cheap, high volume | $0.10 / $0.50 | $0.01 | 1.05M |

- **Responses API is recommended for all new projects.** Quote: "While Chat Completions remains supported, Responses is recommended for all new projects" ([migration guide](https://developers.openai.com/api/docs/guides/migrate-to-responses)). Structured outputs use `text.format`.
- All three models support function calling, structured outputs, streaming and prompt caching ([gpt-6.2-sol page](https://developers.openai.com/api/docs/models/gpt-6.2-sol), [gpt-6-luna page](https://developers.openai.com/api/docs/models/gpt-6-luna)).
- Reasoning effort:
  - `gpt-6.2-sol` and `gpt-6.2-astra` accept low, medium, high, xhigh and max; Sol rejects `none`.
  - `gpt-6-luna` accepts none through max (default medium). Chat Completions supports function calling only at effort `none`, which is another reason to use Responses.
- OpenAI's TypeScript Agents SDK ([openai-agents-js](https://github.com/openai/openai-agents-js)) is listed as current. We don't use it: our flow is a code-driven workflow, and we need direct control of streaming into A2A status updates (ARCHITECTURE ADR-4).
- **VERIFY**: strict JSON-schema function tools (`strict: true`) per model. The model pages list `structured_outputs` but don't spell out strict tools.

## 6. Home page story and design (December 2026 rewrite)

### Why rewrite
The first home page explained features in big bold type. It did not show the problem: one person, woken at night, hunting through merged code, tickets and old postmortems while customers keep failing.

### What the research says about the problem
- "SRE has found that roughly 70% of outages are due to changes in a live system." Google, *Site Reliability Engineering*, Introduction, Change Management: https://sre.google/sre-book/introduction/
- The same chapter: a written playbook gives "roughly a 3x improvement in MTTR" over "winging it".
- Vendor surveys (directional only, written by companies selling incident tooling): NeuBird 2026 State of Production Reliability, Catchpoint SRE Report 2025, PagerDuty on interruptions at night and burnout. We do not quote their numbers on the page, because we could not check them against the primary reports.

### What comparable sites do (read 15 Dec 2026)
- Rootly (https://rootly.com/): the hero is a night incident with real timestamps (2:09, 2:11, 2:14), a highlighted summary sentence, and the diff that caused it inline. It is the strongest depiction of the night page.
- incident.io (https://incident.io/): the problem comes before the product ("Incidents are slowing you down"), and there is a before/after pair for the human cost.
- Linear (https://linear.app/): a short numbered stepper that is a real sequence, and noun-then-verb labels.

### Decisions
- The page tells one night, in order, with a clock: 02:14 the page, the manual hunt until 03:30, then the same night with Traceline (28 seconds), then 07:30 the morning after. Numbers and times are real where they come from our product (the sample incident, PR #102, 28 s, 30 staged incidents) and from Google SRE for the 70%.
- Show the real product (report screenshots) and the real diff of PR #102, not only words.
- Typography: Archivo stays for display; Source Serif 4 carries the story narration, so it reads like a story and not a feature list; JetBrains Mono only for the clock and code, where it is the real material.
- Colour: the page moves from night (deep green) to morning (pale sage paper) as the incident resolves.
- Imagery (Higgsfield): the existing phone-at-night photograph, plus the desk at 3 a.m. and the same desk at morning.
