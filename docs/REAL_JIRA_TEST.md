# Test against a real Jira Cloud site (24 Dec 2026)

**Setup:** a Jira Cloud free-plan site, connected with an API token. I created a company-managed Scrum project **FM** with 100 tickets: 6 epics, 70 stories, 16 bugs and 8 tasks. The site's existing team-managed projects (KAN: 3 tickets, SAM1: 10) were synced too.

The FM tickets cover:
- estimates on 57 tickets, 418 story points in total (one of 21 points, which is too big for one sprint)
- acceptance criteria on about 60% of tickets; some vague or missing descriptions
- tickets that are overdue, flagged, blocked or unassigned
- **Sprint 1:** started, then closed with 14 of 20 done; the 6 unfinished tickets carried over to Sprint 2
- **Sprint 2:** active; 3 tickets added within seconds of the start, then 2 added and 1 removed about 10 minutes later; one ticket reopened
- **Sprint 3:** planned, not started
- an empty sprint that Jira created automatically, with the same name as Sprint 1

Scripts: `scripts/real-jira/` (`seed.mjs` → `sprints.mjs` → `midsprint.mjs` → `truth.mjs` → `connect.mjs` → `compare.mjs` / `sprintcheck.mjs`). They read credentials from `jira.env`, which is git-ignored.

## Results (after fixes)

| Check | Flowmetric | Jira | |
|---|---|---|---|
| Tickets synced (3 projects) | 113 | 113 | ✓ |
| FM tickets by status category (to do / in progress / done) | 70 / 9 / 21 | 70 / 9 / 21 | ✓ |
| FM story points total / estimated tickets | 418 / 57 | 418 / 57 | ✓ |
| Unassigned, flagged | 46, 3 | 46, 3 | ✓ |
| Sprint 1 (closed): planned / done / carried over | 94 / 71 / 23 pts | 94 total, 71 done, 23 not done | ✓ |
| Sprint 2 (active): planned / added / removed | 99 / +1 / −5 pts | FM-60 (1 pt) and FM-59 (no estimate) added; FM-42 (5 pts) removed | ✓ |
| Sprint 2: done / not done | 3 / 92 pts | 3 / 92 pts | ✓ |
| Sprint 2 ticket list | 28 + FM-42 labelled "removed" | 28 (Jira leaves removed tickets out) | ✓ |
| Future sprints, including Jira's empty sprint with a repeated name | 10 and 0 tickets | 10 and 0 tickets | ✓ |
| KAN and SAM1 (team-managed): counts, statuses | match | | ✓ |
| Edited summary picked up by incremental sync | ✓ | | ✓ |
| Full sync time / Jira API calls | 3.7 s / 14 | | |
| Browser console errors on all pages | 0 | | |

## Bugs found by real data, and fixed

1. **Story points read as 0 on sites with two estimate fields.** Jira Cloud sites often have both "Story point estimate" (`customfield_10016`, used by team-managed projects) and "Story Points" (`customfield_10036`, used here by the company-managed board). Flowmetric picked the first one site-wide, so every estimate was missed.
   **Fix:** sync now asks each board which field it estimates in (`/rest/agile/1.0/board/{id}/configuration`), and falls back to any other story-points field that has a value. An explicit per-connection setting still wins. Regression tests use this site's real field list.
2. **Sprint ticket list included tickets that left in the first minute.** They showed as normal rows, giving 30 tickets where Jira has 28. The list now holds tickets in the sprint at its end, plus the removed ones, labelled "removed".
3. **Every unfinished ticket in an active sprint was labelled "Carried over".** That label now appears only on closed sprints.
4. **Predictability showed 100% after one finished sprint.** It now says "not enough data" until there are 2 finished sprints, and the health score leaves it out and scales the other parts up.
5. **The 30-day health trend showed flat lines before the project had any tickets.** The backfill now starts on the day the first ticket was created.
6. Wording: "1 people" now reads "1 person".

## Working as designed (checked, not changed)

- Tickets added within **1 minute** of a sprint starting count as planned work. This keeps a bulk move at sprint start from looking like a scope change. The 3 tickets my script added after 1–3 seconds were therefore counted as planned. Changes made 10 minutes later were counted as added or removed.
- Restarting with a different `ENCRYPTION_KEY` makes saved Jira credentials unreadable. That's intended; keep the key stable in production.

## Not covered by this test

- **History:** Jira can't backdate tickets, so all history is from one day. Cycle-time history, trends and forecasts look thin; they need weeks of real use.
- **Atlassian OAuth (3LO):** not tested yet. It needs an app registered at developer.atlassian.com.
- **Live webhooks:** not tested, because Jira can only call a public HTTPS URL, not this local test server.
- **Deleted tickets:** not tested, because the account isn't allowed to delete tickets in this project.
