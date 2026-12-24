# 5-minute demo script

1. **Login page → click "Owner".** "There are five demo roles so you can see permissions working. The demo data comes from a mock Jira that returns the same JSON as the real Jira API."
2. **Portfolio.** "One screen for a delivery lead. The heatmap is 30 days of health for every project. On day one we don't have 30 days of snapshots, so I rebuild the past from Jira's change history." Click a row in the heatmap.
3. **Project → Overview.** "The health score is made of five parts, and each part is shown, so nobody has to trust a black box." Point at the burndown: "the orange line is scope. You can see work being added mid-sprint."
4. **Flow tab.** "Cycle time is from 'started' to 'done'. The dashed lines are the 50th, 85th and 95th percentiles. Click a dot to open that ticket." Drag the CFD slider.
5. **Forecast tab → Run.** "No story-point guessing. It replays real days from the team's history 10,000 times. 85% is the date I'd commit to."
6. **Backlog health.** Click the biggest bar. "One click from a chart to the exact tickets to fix."
7. **Roles & permissions.** "26 permissions, 5 built-in roles, plus custom roles. You can't give someone more than you have, and the last owner can't be removed."
8. **Sign out → sign in as Viewer.** "Same app, but only two projects, no admin pages, no export. The API checks this again on every request; hiding a button is not security."

# Questions you may get, with short answers

**Why Postgres and not MongoDB?** Users, roles, memberships and the audit log are relational and need transactions. Jira's flexible fields go into a `jsonb` column, so I get both.

**How does it handle 10,000 users?** The API keeps no state of its own, so I can run many copies. Dashboards are cached per project and per sync version, so 10,000 people looking at the same project cost one calculation. Users never call Jira directly; only one background worker does. I measured about 300 requests per second on one small process; 10k users at one click every 10 seconds is about 1,000–1,500 per second, so about 4–6 instances, and Kubernetes autoscaling handles that.

**How do you avoid stale cache?** The cache key contains the project's data version. Every sync bumps the version, so old cache entries are simply never read again.

**What about Jira rate limits?** Since March 2026 Jira uses points per hour. I read `Retry-After`, back off with jitter, and if the hourly quota is used up I stop the sync and show "rate limited" instead of retrying in a loop.

**What was the hardest bug to design for?** Jira's new search pagination sometimes returns the same page token again. Without a guard, a sync would loop forever. I keep the tokens I've seen and stop if one repeats. There's a test for it.

**How is login secure?** A short-lived token in memory, and a refresh cookie JavaScript can't read. Every refresh gives a new cookie; if an old one is used again, I assume it was stolen and end the whole session.

**What would you build next?** SSO (SAML/OIDC) and SCIM for big companies, email delivery for invites and alerts, and an optional AI summary on top of the insights.
