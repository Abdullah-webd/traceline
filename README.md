# Traceline

Traceline finds the code change behind an incident, from inside Jira. Assign a ticket to it like any teammate. It reads the code merged before the problem began, past postmortems and matching customer tickets, then names the pull request to look at first and shows why. People approve every fix.

Built for Codegeist 2026, in Apps for Software Teams. Website: https://engine-production-9447161e.up.railway.app

## What it does

- **Investigates a ticket** when you assign it, mention Traceline, press the button in the panel, ask in Rovo chat, or when a new ticket matches your rules.
- **Writes a report on the ticket** with the suspect change, the lines of code that matter, what speaks against it, the fix that worked last time and who is affected. Every reason links to its source.
- **Offers five actions**: open a revert, create a hotfix ticket, link matching tickets, post a status update and draft a postmortem. Each shows what it will do and waits for a click. Traceline never merges code.
- **Opens an incident by itself** when several customers report the same problem within a few minutes.
- **Drafts the postmortem** in Confluence when the incident is resolved.
- **Gives other agents its tools** through Rovo MCP.

In 30 staged incidents it named the right cause first every time, in a median of 27 seconds and for about $0.03 each. We wrote those incidents ourselves. [docs/evals.md](docs/evals.md) explains what that does and does not prove.

## How it fits together

| Folder | What it is |
| --- | --- |
| [apps/jira](apps/jira) | Forge app for Jira and Confluence: the agent, MCP tools, ticket panel, settings and events |
| [apps/bitbucket](apps/bitbucket) | Forge app for Bitbucket: merge, push and deployment events, and a workspace settings page |
| [apps/ui](apps/ui) | The screens both apps show (React) |
| [apps/site](apps/site) | The public website, served by the engine |
| [services/engine](services/engine) | The server: investigations, actions, chat and the index of code changes (Node 24, Hono, Postgres) |
| [packages/contracts](packages/contracts) | Types and schemas shared by all of the above |
| [evals](evals) | 30 incident scenarios with known causes, and the demo data |

[ARCHITECTURE.md](ARCHITECTURE.md) has the design and the reasons behind it. [docs/research.md](docs/research.md) has the sources, and [docs/spikes.md](docs/spikes.md) the platform tests.

## Run it yourself

You need Node 24, Postgres, an OpenAI API key, an Atlassian site, a Bitbucket workspace and the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/).

1. `npm install`, then copy `.env.example` to `.env` and fill it in.
2. Register both apps with `forge register`, one in `apps/jira` and one in `apps/bitbucket`. Put the two app IDs in `.env`.
3. Host the engine somewhere public, using the [Dockerfile](Dockerfile). Set the same variables there, and put its address in both `manifest.yml` files.
4. Run `tools/deploy-apps.sh`. Then run `forge install` for Jira, Confluence and Bitbucket.
5. Follow the [setup page](https://engine-production-9447161e.up.railway.app/setup/) to choose what Traceline watches.

Database migrations run when the engine starts.

## Check your changes

`tools/check.sh` runs type checks, lint, tests, the production build, browser tests of every screen and a crawl of the website. It needs an empty Postgres database at `TEST_DATABASE_URL`. `npm run eval -w @traceline/evals` runs the 30 scenarios against the live models and costs about $1.

[VERIFY.md](VERIFY.md) lists what to test before a release.
