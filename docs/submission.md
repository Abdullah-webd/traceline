# Submission drafts

Text for the Devpost entry, the Marketplace listing and the video. Nothing here is published yet.

## Devpost entry

**Name:** Traceline

**Tagline:** Find the code change that broke it, without leaving Jira.

**Category:** Apps for Software Teams

### The problem

When something breaks, the person on call has to answer the same questions. What changed? Has this happened before? Who is affected? Who can fix it? The answers already exist in Bitbucket, Confluence and Jira, but someone has to open a dozen tabs and connect them while customers wait.

### What it does

You assign the incident to Traceline like a teammate. It works out when the problem really began, reads the code merged before that, looks for the same failure in past postmortems, and finds customers who reported it. Within about 30 seconds the ticket has a report. It names the pull request to look at first, quotes the lines that matter, and says what speaks against its own answer.

From the report you can open a revert, create a hotfix ticket, link the customer tickets, post a status update or draft the postmortem. Each action shows exactly what it will do and waits for a click. Traceline never merges code.

It also works the other way round. When several customers describe the same problem within a few minutes, Traceline opens the incident itself.

### How we built it

- **Forge Remote agent** (`rovo:agentConnector`, A2A 1.0), so Traceline can be assigned, mentioned and asked questions in Rovo chat.
- **Two Forge apps**, one for Jira and Confluence and one for Bitbucket, because a single app cannot hold both kinds of permission.
- **Teamwork Graph** for the pull requests and deployments linked to a ticket, read as the person viewing it.
- **Rovo MCP** with five tools, so other agents can start an investigation or read its result.
- **Our own engine** in Node with Postgres, and OpenAI models. Code decides the steps and ranks the changes first. The models read and explain. A final check rejects any reason that does not point to real evidence, or any change merged after the problem began.

The models cannot change anything. Everything that writes to Jira, Confluence or Bitbucket is ordinary code.

### How we know it works

We wrote 30 incidents with known causes, with real diffs, decoy changes and noisy tickets, and run them against the live models. The latest run named the right cause first in all 30, including four where no code was to blame. Ranking the changes by score alone, with no model reading the code, gets 14. We wrote the incidents and fixed problems they revealed, so this is a regression check and not a promise about real ones.

### Challenges

- Bitbucket and Jira permissions cannot share a Forge app, so the two apps had to find each other. If the same person installs both, they now connect on their own.
- A revert is only safe if nobody touched the files since. Traceline compares each file before it offers one, and checks that the person clicking can write to the repository.

### What is next

Logs and metrics as evidence, next to code, documents and tickets.

### Testing instructions for judges

The quickest test takes about three minutes and needs only a Jira site where you are an admin. A free developer site works: https://go.atlassian.com/cloud-dev

1. Open the install link for Jira (on the guide below), choose your site and approve the permissions. Keep Confluence ticked if the site has it. On a brand-new site, if Confluence says the install failed, choose Install again a minute later.
2. On the guide, type your site's name and choose **Open the settings**.
3. Under **Try it with a sample incident**, pick an incident and a project, then choose **Create the sample incident**. A brand-new site needs a space of your own first: in Jira, choose **Create** and make one from any template. Traceline creates the incident and a few customer reports, labelled `traceline-sample`, and starts investigating.
4. Open the incident and find the **Traceline** panel. In about half a minute it names the pull request behind the problem, quotes the lines, and links to the sample shop's code and runbooks. Try the actions. A revert in the sample only shows a preview.

To use it on your own code, also install the Bitbucket app. The guide has the link and steps.

Guide with both install links: https://engine-production-9447161e.up.railway.app/setup/

> To fill in: the video link, and the bonus categories you want to enter.

## Marketplace listing

**Tagline:** Find the code change behind an incident

**Summary:** Assign an incident to Traceline. It reads merged code, past postmortems and customer tickets, then names the change that most likely caused it.

**Highlights:**

1. **An answer you can check.** The suspect pull request, the lines that matter, and a link to the evidence for every reason.
2. **The fix from last time.** Traceline finds the postmortem or runbook that matches, and who is affected right now.
3. **You approve every fix.** Reverts, hotfix tickets and customer updates show what they will do and wait for a click. Nothing is ever merged.

**Privacy policy:** https://engine-production-9447161e.up.railway.app/privacy/
**Support:** https://engine-production-9447161e.up.railway.app/support/

**Data notice:** Traceline processes data outside Atlassian, on Railway and with OpenAI, so it does not carry the "Runs on Atlassian" badge.

## Video, about three minutes

| Time | On screen | Say |
| --- | --- | --- |
| 0:00 | A ticket arrives: card payments are failing | "It's half past two and a third of card payments are failing. Somebody changed something. The question is what." |
| 0:15 | Assign the ticket to Traceline, show live progress | "I assign it to Traceline, like I would to a teammate. It reads the code merged before this began, our old postmortems, and what customers are saying." |
| 0:45 | The report in the panel | "Half a minute later it names one pull request. This change removed the code that refreshed an expired card token." |
| 1:05 | Scroll to the code lines, then to "What speaks against it" | "Here are the lines. And here is why it might be wrong, so I know what to check." |
| 1:25 | "What worked last time" | "We had this in March. The fix is already written down." |
| 1:40 | Open the revert, show the diff, confirm, show the pull request in Bitbucket | "I can open a revert from here. It shows me the diff and waits. My team still reviews and merges it." |
| 2:05 | Ask a follow-up in Rovo chat | "I can ask it why it ruled the other change out." |
| 2:20 | Three customer tickets come in, an incident appears | "And sometimes customers notice first. Three of them report broken discounts, and Traceline opens the incident before anyone is paged." |
| 2:45 | Resolve the incident, open the postmortem draft | "When it's over, the postmortem is already drafted. Next time, Traceline reads that one too." |
| 3:00 | Home page | "Traceline. Find the change that broke it." |
