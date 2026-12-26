---
work: plan
id: fabrp7an
workstream: rcjhw814
short: Fabric
audience: internal
---

# Fabric: what it does better, and what NOTREcode takes from it

Source: the owner's message of 2026-12-27 00:43 ("and i also found out about fabric so i got this other handoff"), with a
handoff attached: find out what [Fabric](https://stevekrouse.com/fabric) by Steve Krouse does better than NOTREcode, prove
the useful part small, then bring it in through the plugin system we have. Order (the orchestrator, the owner may veto):
a proof in [`poc/worker-plugin-host`](../../poc/worker-plugin-host/README.md), then slice A; the others wait as written.

No licence was found for Fabric's source, so none of its code, names or comments is copied.

- [ ] Find out what Fabric does better than NOTREcode, prove the useful part small, then bring it in through our plugins. Closes when the proof and slice A are on main and the lines below are decided (the owner, 2026-12-27 00:43) ^fabrc4sk
- [ ] Slice A: a `fabric` plugin, off by default, that only reads: find a Fabric app from its address, show its versions, download its source and the data it shares into a new folder, never run any of it. Starts when the proof is handed over. Fabric's row in COMPARISON.md goes with it, through watchtower's list, which generates that file (from fabrc4sk) ^fabrread
- [ ] Slice B: an optional plugin host on Workers as a part of `deploy/`. Waits for the orchestrator's reading of the proof's numbers; plugins would have to publish the ids of their database steps first (from fabrc4sk) ^fabrh0st
- [ ] For slice B, the check on real data without `facets.clone`, which Cloudflare does not document. Found so far in "Fabric: a way back without `facets.clone`" below; choosing one waits for slice B (from fabrc4sk) ^fabrw4yb
- [ ] For slice B, old code on a newer database is refused without a hand-written list. Our storage already holds both halves, see "Database steps" below; building it waits for slice B (from fabrc4sk) ^fabrstep
- [ ] Slice C: send a change or a question to someone else's Fabric app, with a yes for each send. Waits for the owner, because it sends to an outside service (from fabrc4sk) ^fabrsend
- [ ] Slice D: publish a small app made in NOTREcode so it works while the laptop is off. Waits for the owner, because it deploys to an outside account (from fabrc4sk) ^fabrpvb4
- [ ] Answer `/_fabric` ourselves for chosen resources, so other Fabric tools can read them. Waits for slice A and the owner, because it makes something public (from fabrc4sk) ^fabrserv

## Fabric: a way back without `facets.clone`

Read on 2026-12-27 in Cloudflare's own pages. Nothing here was built or run.

| Way | What the pages say | For a facet |
| --- | ------------------ | ----------- |
| [Point-in-time recovery](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api), as the way back | A SQLite Durable Object goes back to any point of the last 30 days, in place, and that can be undone. Writes made after that point are gone. Not supported in local development, so only a real account can prove it | Not stated. The [facets page](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/) says a facet uses the standard storage APIs on its own database, and names neither recovery nor how a facet restarts for it |
| Row copy through the host, for the check | No page describes it as a feature. Its parts are documented: SQL reads and writes, RPC to a facet, one database per facet name, `delete` for the copy | Not stated as a whole. The host cannot read a facet's database, so the class around the plugin has to hand the rows out and take them in. Every row is billed as read once and written once |
| `abort`, then `get` with another class | The facets page gives this as the way to update code; the storage stays | Stated |

Recovery restores one database; it cannot make a copy to check on. So the two do different jobs: the row copy checks, recovery goes back.

## Database steps

`migrate` in [`packages/storage/src/index.ts`](../../packages/storage/src/index.ts) already has both halves in one place: the
steps applied (`_migrations`) and the plugin's own list (`options.migrations`). It compares them only to find what is still to
run, and says nothing when the database holds a step the list does not know.

Smallest change: `migrate` remembers, per database, the ids each plugin handed it, and one function returns the applied steps
of those plugins that nobody handed in. The plugins themselves change nothing. It has to look after all plugins are set up,
because a plugin may migrate in several lists; a list that runs only on first use would still look unknown, and so would a
step we deleted from the code on purpose. Neither case was counted yet.
