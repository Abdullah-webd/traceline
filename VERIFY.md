# Verification map

Live URL: https://engine-production-9447161e.up.railway.app
Local checks: `tools/check.sh` (needs an empty Postgres at `TEST_DATABASE_URL`)
Deploy the engine and website: `tools/deploy.sh`
Deploy the Forge apps: `tools/deploy-apps.sh`, then `forge install --upgrade` if the permissions changed

## Critical flows

| Flow | How it is tested |
| --- | --- |
| Investigation: ticket to report, with evidence checked | Engine tests, 30 live eval scenarios, demo ticket SHOPOPS-1 |
| Merged pull request reaches the change index | Engine tests, live in `traceline-labs` |
| Several customer reports become one incident | Engine tests, live in SHOPHELP and SHOPOPS |
| Resolved incident becomes a postmortem draft | Live on SHOPOPS-2 |
| Revert, hotfix, link tickets, status update, postmortem | Engine tests, browser tests, run once against the demo site |
| Panel, Jira settings and Bitbucket page | Browser tests with a stand-in for the Forge bridge |
| Website: home, setup, support, privacy | Smoke crawl, motion check |
| Requests without a valid Atlassian signature are refused | Engine tests, `curl` on the live URL |

## By hand, in a browser, before a release

1. Assign a ticket to Traceline and watch its progress in Jira's agent panel.
2. Open the Traceline panel on an investigated ticket. Open an action, read the preview and confirm it.
3. Mention Traceline in a comment, then ask it a follow-up question in Rovo chat.
4. Save a change in the Jira settings, then open the Bitbucket workspace page.
5. Repeat step 2 with Jira in dark mode.

## Known gaps

- Deployment events need Bitbucket Pipelines, which the demo workspace does not use. They are covered by tests only.
- The "Linked work" part of the panel reads Teamwork Graph as the person viewing it, so it can only be checked in a browser.
