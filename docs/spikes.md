# M0 platform spikes

Run on 2026-12-10 against the Forge demo site `one-atlas-gobg.atlassian.net` with Forge CLI 16.1.0 on Node 24.24.0. Each test used a throwaway app (`traceline-spike-s1`), which was uninstalled afterwards.

| # | Question | Result | Evidence |
|---|---|---|---|
| S1 | Can one Forge app hold Jira site scopes and Bitbucket workspace scopes? | **No.** Confirms the two-app design (ADR-2). | `forge lint` error: `Workspace scopes can not be used with site scopes (MANIFEST_INVALID_RULE)` for a manifest with `read:jira-work` + `read:pullrequest:bitbucket` |
| S2 | Can the Jira app also hold Confluence scopes and install into Confluence? | **Yes.** One app, two installs on the same site, each with its own app token. The engine reads and writes Confluence with the Confluence one. | `forge install --product jira` printed "requires scopes across multiple Atlassian apps", then `forge install -p Confluence` succeeded. On 2026-12-12 the live engine wrote a postmortem draft |
| S3 | Do Teamwork Graph ready-made queries work from an issue panel resolver? | **Built, not confirmed.** The panel asks for linked pull requests, deployments and commits as the viewer. It hides the section if the call fails. Needs a signed-in browser. | The endpoint refuses API tokens, so it cannot be tested from a script |
| S4 | Can `rovo:mcp` and `rovo:agentConnector` (A2A 1.0, streaming) live in the same app? | **Yes.** Lint passed and `forge deploy` succeeded. | Deploy of v2.0.0 to development succeeded |
| S5 | Can the engine create issues and assign them to the agent account with the system token? | **Creating: yes. Assigning through the API: yes, picked up from the issue event.** | On 2026-12-12 three matching customer tickets made the live engine create SHOPOPS-2 and investigate it |

## Other findings
- **`app.rovo` metadata becomes required on 2027-01-05** for apps with `rovo:mcp`; the deploy shows a warning until then. Add it to the manifest from the start.
- **`SYSTEM_USER_CHANGE_RULE`:** deploying an app with app-system-token endpoints needs `--approve SYSTEM_USER_CHANGE_RULE`. The linter notes "The app system user will no longer be mentionable". Users @mention the agent through the `agentConnector` agent account, not the app system user; confirm this in M1.
- **No "Runs on Atlassian" badge:** an app with a `remotes` block isn't eligible. This is expected (the agent runs on our engine) and gets disclosed in the listing.
- **Developer Space:** Forge now needs one to register apps. Created "Traceline" (`2f33d250-c6f2-4c4a-bc94-15236de1be06`).
- **Node version:** Forge CLI 16 supports Node 22.x and 24.x only. The repo pins Node 24 (`.nvmrc`).
