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
- [x] Slice A: the [`fabric`](../../plugins/fabric/README.md) plugin, off by default, only reads: finds a Fabric app from its address, lists its files, copies its source and shared data into a new folder, never runs any of it. Proof: `plugins/fabric/test`, red without its checks and green with them. Not yet tried on someone else's app (from fabrc4sk) ^fabrread
- [x] `fabric.copy` asks before it writes, like `fs.write`, in the approval mode `ask` and in a shared thread: one press for the whole copy, and the question says "changes files". The operation declares it (`changesFiles`) and both rules read that. The two other operations of the plugin only read. Proof: a test per rule and one with the real copy, red before (5fec490af05eee50) (orchestrator, mail cc49e0c4) ^fabrask7
- [ ] Slice B: an optional plugin host on Workers as a part of `deploy/`. It needs a paid Workers plan, which no longer blocks it. Not now (the orchestrator, 2026-12-27; the owner may veto); why, and what is missing, is in "Slice B: why not now" below (from fabrc4sk) ^fabrh0st
- [ ] For slice B, the check on real data without `facets.clone`, which Cloudflare does not document. Found so far in "Fabric: a way back without `facets.clone`" below; choosing one waits for slice B (from fabrc4sk) ^fabrw4yb
- [ ] For slice B, old code on a newer database is refused without a hand-written list. Our storage already holds both halves, see "Database steps" below; building it waits for slice B (from fabrc4sk) ^fabrstep
- [ ] Slice C: send a change or a question to someone else's Fabric app, with a yes for each send. Waits for the owner, because it sends to an outside service (from fabrc4sk) ^fabrsend
- [ ] Slice D: publish a small app made in NOTREcode so it works while the laptop is off. The plan is no longer what blocks it. Missing: the owner's yes for each publication, and a sign-in through Cloudflare's own CLI, never a token we store (from fabrc4sk) ^fabrpvb4
- [ ] Answer `/_fabric` ourselves for chosen resources, so other Fabric tools can read them. Waits for slice A and the owner, because it makes something public (from fabrc4sk) ^fabrserv
- [ ] Services outside no longer get the ids of our own traces from any plugin; the list is in "Trace ids sent outside" below. Kept out of the Fabric line because it changes every one of these plugins; starts when the orchestrator gives it to someone (from fabrc4sk) ^fabrtrc3

## Slice B: why not now

1. The check on real data has no documented base yet.
2. Callers wait while the copy is made: about half a second to a second at 200 MB.
3. Nothing protects the other plugins in the same host.

It also needs a paid Workers plan, for [Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/pricing/). Still missing
before it starts again: a documented way to check on real data, a measurement on a real account of what a neighbour plugin feels
during a copy, the ids of each plugin's database steps published with it, and the owner's yes for the first deployment, signed in
through Cloudflare's own CLI.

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

## Trace ids sent outside

Effect's HTTP client adds `b3` and `traceparent` to every request. `web.fetch` and `web.request` turn that off. These still send them (read in the code on 2026-12-27, not run):

- web-tools: the search providers
- ai-accounts: Mistral billing, OpenCode Go usage, version lookup
- artifacts: S3 and sources
- backlog: Linear
- chat-discord, chat-slack, compute-hetzner, tweet-context, watchtower
- decide: jev
- inbox: web push
- mcp: sign-in and forwarding
- models: the catalog and OpenAI-compatible providers
- plugin-manager: the plugin index
- workspace: GitHub and GitLab

Our own servers and the trace exporter keep them. One default for outside addresses is better than a line in each plugin.
