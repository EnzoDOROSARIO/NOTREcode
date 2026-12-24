# Does our sync engine help, or should a localfirst.fm engine replace it? (2026-12-23)

**Provisional answer: keep ours, adopt none, and cut the parts that show no gain.** Two parts of ours carry the
measured saving: reads answered "not modified", and views sharing one read. Three others (page catalogs, stored pages,
followed reads) saved no clear bytes in the one recorded session and are candidates for removal. No engine in the field
fits as a whole: most need their own database or service, and the one that runs on a SQLite server, Syncular, wants to
own our tables and is ten months old.

The trial supports it: Syncular moves about the same bytes as ours, and costs 535 kB gzipped in the page (see
[The trial](#the-trial)). A council of two agrees on keeping the engine (see [The council](#the-council-2026-12-24)). The
answer stays provisional because the trial was small and some engines were not studied; Instant, Jazz and RxDB were read
on 2026-12-24 and do not change it (see [Instant, Jazz and RxDB](#instant-jazz-and-rxdb)). **The answer on the three parts stays provisional
until each is measured** (see [What is not checked](#what-is-not-checked)). Nothing in the product changes on the strength of this note.

## What we need

One SQLite server that is the authority; several devices; long threads; data whose shape plugins define; and
permissions decided on the server, where every read is an operation that a plugin may guard, change or observe.

## Do our own parts earn their keep?

Source: the page-session recordings of the network thread (`ab784327`, 2026-12-23), read again for this note. Each row
is the same scripted session with one part switched off. **One run per row**, so small differences are noise, and the
recorded times are too scattered to use. Values are WebSocket bytes received, in kB, and calls sent.

| Session step   | All parts     | No "not modified" | No sharing     | No catalogs | No stored pages | No followed reads | None of the five |
| -------------- | ------------- | ----------------- | -------------- | ----------- | --------------- | ----------------- | ---------------- |
| Reload         | 15.8 / 155    | **77.5** / 155    | 18.4 / 343     | 16.4 / 151  | 15.9 / 154      | 16.1 / 152        | 108.8 / 339      |
| Open long      | 82.5 / 73     | 83.9 / 69         | 83.7 / 134     | 82.6 / 75   | 82.5 / 72       | 83.3 / 80         | 115.6 / 142      |
| Open another   | 10.0 / 69     | **46.6** / 71     | 13.6 / 119     | 10.0 / 70   | 10.0 / 71       | 10.0 / 75         | 47.4 / 125       |
| One agent turn | 40.7 / 291    | 43.6 / 308        | **57.4** / 835 | 36.2 / 287  | 39.6 / 293      | 36.4 / 297        | 59.5 / 839       |
| Reconnect      | 3.9 / 44      | **29.5** / 44     | 4.4 / 185      | 4.0 / 45    | 4.0 / 45        | 4.0 / 44          | 60.2 / 182       |
| Second tab     | 33.4 / 217    | **95.4** / 216    | 36.3 / 455     | 33.8 / 217  | 34.0 / 215      | 34.1 / 222        | 126.7 / 454      |
| Scroll up      | **45.7** / 19 | 46.0 / 19         | 30.0 / 99      | 45.6 / 18   | 45.5 / 19       | 45.6 / 18         | 21.4 / 96        |

What it says:

1. **Keep "not modified" answers.** A reload, a reconnect, a second tab and opening another thread get 3 to 8 times
   smaller.
2. **Keep shared reads.** An agent turn sends 291 calls instead of 835, and about 30 % fewer bytes.
3. **Page catalogs, stored pages, followed reads: no clear byte saving.** This session does not test what each is for.
   Stored pages may show a thread before the network answers; followed reads keep a value fresh without polling;
   catalogs may save server work. Each should show that gain in a test of its own purpose, or go.
4. **Scrolling up looks worse with our engine** (45.7 kB against 21.4 kB with nothing). The cause is unknown: the step
   follows "open long", so work may have moved between the two steps. It needs a repeat before anyone acts on it.

## The field

Versions and dates come from npm and GitHub on 2026-12-23; the fit comes from each project's documentation or code
unless marked. "Not studied" means exactly that, not "unsuitable".

| Engine                       | Version, release       | Licence              | Fit with one SQLite authority                                                            |
| ---------------------------- | ---------------------- | -------------------- | ---------------------------------------------------------------------------------------- |
| **Syncular**                 | 0.112.0, 12-07         | Apache-2.0           | **Trial.** Server library on Node with SQLite; scopes and write checks run on the server |
| **TanStack DB**              | 1.0.0-rc.1.10, 12-16   | MIT                  | **Trial.** Client store only: our server and protocol stay                               |
| Zero                         | 1.13.0, 12-11          | Apache-2.0           | No: Postgres 15+ with logical replication                                                |
| PowerSync                    | web 2.7.2, 12-09       | Apache-2.0 (client)  | No: its own service, and SQLite is not a source database                                 |
| Electric                     | client 1.5.28, 09-09   | Apache-2.0           | No: Postgres source (from our 2026-12-18 plan, not rechecked)                            |
| Convex                       | 1.52.0, 12-17          | Apache-2.0 on npm    | No: it is its own database                                                               |
| LiveStore                    | 0.5.1, 11-23           | Apache-2.0           | Poor: an event log is the truth, and permissions are left to the app                     |
| Triplit                      | unknown                | AGPL-3.0             | No: licence; last push 2026-01-19                                                        |
| Jazz                         | 2.0.0-beta.11          | MIT                  | No for now, the closest: it would own our tables and their permissions                   |
| Instant                      | 1.0.67, 08-31          | Apache-2.0           | No: its own Postgres backend, and the hosted service ends in 2027                        |
| RxDB                         | 17.8.0, 12-23          | Apache-2.0           | No: a page-side store only, and its faster storages are paid                             |
| TinyBase                     | 10.1.0, 11-12          | MIT                  | Not studied beyond its table store                                                       |
| Evolu, SignalDB, Dexie Cloud | 8.30.0, 2.1.1, 4.4.16  | MIT, MIT, Apache-2.0 | Not studied                                                                              |
| Yjs, Automerge, Loro         | 13.6.33, 3.6.0, 1.21.2 | MIT                  | Another job: merging edits without an authority. We already chose Yjs for shared drafts  |

The localfirst.fm data was read from its GitHub snapshot (`be53ff66`); some of its maturity labels are older than the
releases above.

## Instant, Jazz and RxDB

Read from their documentation only on 2026-12-24: nothing installed, nothing tried. **None changes "keep ours".**

**Instant: no.**

1. Would replace: our storage, server and permissions. Data sits in its own Postgres table behind its own sync server.
2. Would cost: running Postgres and a JVM server next to every installation, and rewriting each guard as an Instant rule.
3. Why: it cannot sit on our SQLite server, and its hosted service ends on 2027-08-31 (the code is open and can be
   self-hosted). Sources: [architecture](https://www.instantdb.com/essays/architecture),
   [announcement](https://www.instantdb.com/essays/instant_team_joins_openai),
   [self-hosting](https://www.instantdb.com/docs/self-hosting).

**Jazz: no for now, the closest of the three.**

1. Would replace: our thread tables, the reads over them and their permissions. It runs inside a backend on SQLite.
2. Would cost: moving the tables to its schema, restating our guards as its fixed policies, and about 190 kB gzipped in
   the page, or about 4 MB more for the client that keeps data offline.
3. Why: plugins could no longer guard or change a read, and 2.x is still a beta. Look again at a stable 2.x that
   documents existing tables. Sources: [how it works](https://jazz.tools/docs/how-jazz-works),
   [policies](https://jazz.tools/docs/schemas/policies),
   [thin client](https://jazz.tools/docs/setup/web-client/thin-client).

**RxDB: no.**

1. Would replace: only the store in the page. The server stays ours.
2. Would cost: new pull, push and stream endpoints with checkpoints, and rows marked deleted instead of removed. The
   faster browser storages are paid, from $99 a month.
3. Why: we would still write the server half, which is where our measured saving is. Sources:
   [replication](https://rxdb.info/replication.html), [premium](https://rxdb.info/premium/).

The pages read for Jazz and RxDB do not say what happens to rows already in the browser when a reader loses access.

## The two finalists

| Question                  | Ours                                      | Syncular                                                                                         | TanStack DB                                                 |
| ------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| What it would replace     |                                           | Our wire format, watches, resume, client cache, and the tables that are synced                   | Shared rows in the page, optimistic overlays, derived lists |
| What it would not replace |                                           | Agent streams, and every read computed by an operation                                           | Transport, resume, "not modified", guards                   |
| Plugin-defined data       | Any operation with a Schema               | A versioned table list with typed columns; every synced table declares a scope                   | Any object with a key                                       |
| Permissions               | Guards on each operation                  | A server callback names the scopes an actor may read; write checks run inside the commit         | Not its job                                                 |
| Writes made by the server | The operation writes our tables           | Must enter its commit log, or devices never learn of them (inferred from its design)             | Not its job                                                 |
| Offline edit              | Refused; the draft stays                  | Queued in an outbox, sent later                                                                  | Separate package for queued writes                          |
| Second tab                | Its own connection, stored answers shared | One tab leads, the others go through it                                                          | One store per tab                                           |
| Extra weight in the page  | none                                      | 1,299 kB, 535 kB gzipped (SQLite wasm is 865 kB of it, 401 kB gzipped)                           | 221 kB, 68 kB gzipped                                       |
| Project health            | ours                                      | 325 stars, repository created 2026-02-17; its README says API and protocol may change before 1.0 | 4020 stars, release candidate                               |

**Syncular** is the only one that matches "one SQLite server is the authority", and its permission model is a real
one. The mismatch is what gets synced. It syncs rows of tables it owns, chosen by scope. We sync answers of operations,
which plugins may guard, reshape or compute from things that are not rows (a running agent, git, the file system).
Adopting it would leave two systems: its rows for threads and messages, ours for everything else.

**TanStack DB** fits beside our server without a fight. It would add a second reactivity model next to Effect UI, and
it does nothing for the bytes, since the wire stays ours. That matches the 2026-12-18 decision to defer it until a view
has to join entities in the page. This note found no reason to change that.

## The trial

`poc/sync-engines`, run on 2026-12-24: one thread of 2000 messages, a view on the newest 100. Uncompressed bytes, both
directions; the [README](../poc/sync-engines/README.md) has the deflated sizes, the times and the limits.

| Case                       | Ours                     | Syncular                         |
| -------------------------- | ------------------------ | -------------------------------- |
| Open the newest page       | 433.8 kB                 | 439.9 kB                         |
| Reload, nothing new        | 0.7 kB                   | 0.4 kB                           |
| Reconnect after 3 messages | 13.7 kB                  | 14.1 kB                          |
| Second tab                 | 0.7 kB                   | Not run: its tabs need a browser |
| Offline edit               | Refused, the draft stays | 1.1 kB, reached a second device  |

1. **No saving on the wire.** The two are within 3 % when messages travel, and under 1 kB when nothing is new.
2. **Syncular's one gain is the offline edit.** We refuse that by decision, so it is a product question, not a reason to
   change engine.
3. **TanStack DB changes no bytes**, as expected: it adds 68 kB gzipped and holds the page in 1.4 ms.

The trial also exposed a fault of ours: when a stream fails unexpectedly on the server, the page seems never to be told
and waits (backlog `r3a8`; read in the code, no test yet).

## The council, 2026-12-24

Two rounds, two seats: Claude Opus 5.6 and GPT 6.3 Astra. **The Flash seat was empty** (not run). Both read a neutral
brief that called the engine "System X", from an empty folder.

| Question       | Round 1                         | Round 2                                       | Standing                                  |
| -------------- | ------------------------------- | --------------------------------------------- | ----------------------------------------- |
| The engine     | Keep, both                      | Keep, both                                    | Keep; scores 7 and 8 of 10 in both rounds |
| Page catalogs  | Opus simplify, GPT keep         | Keep, both, if a permission change drops them | Provisional: keep                         |
| Stored pages   | Remove unless a test rescues it | Remove unless use, speed and access all pass  | Provisional: remove, nothing removed yet  |
| Followed reads | Opus keep, GPT simplify         | Keep, both, for fresh views, not fewer calls  | Provisional: keep                         |

What the code says about their arguments:

1. **"Not modified" does not cover a thread's older pages.** It covers the four catalogs and the agent list, so a stored
   page saves the whole trip. A fast result there is close to arithmetic; how often it happens is the real question.
2. **A stored page was drawn before the access check, and that is a real fault.** A test on main (2026-12-24) removed a
   person from the organization: their reloaded tab still drew the stored page of their thread. A page kept only in an open tab's memory was shown too. The fix, on its own
   line, asks the server first, so a stored page now waits for one small answer and is no longer drawn offline.
   A guard added later that hides part of a message would still not reach a stored page (read in the code, not tested).
3. **Messages are only added or deleted, never edited**, which removes most of the staleness Opus feared.
4. **A change of access does not drop the kept catalogs, and need not.** They list what is installed and do not depend
   on who asks: the same test finds the two page catalogs equal to what the server still answers the removed person.
   For the plugin and tool lists this was read in the code, not tested. A new plugin generation does drop them.

What settles each part is in the plan: [web-sync-engine](../plans/work/web-sync-engine.md), items `^w5tcatgs`, `^w5tpages`
and `^w5tfresh`. The numbers there are judgements of the seats and this note, not product requirements.

## Ideas worth taking

1. **One tab leads** (Syncular, LiveStore). Already deferred here; the second-tab step costs 33.4 kB, so it stays
   deferred until many-tab use is shown to hurt.
2. **A write stays pending until the server's copy of that row arrives**, not merely until the write is acknowledged
   (Syncular's README). Check our overlays against this rule: dropping one on acknowledgement can flash the old value.
3. **Old clients behind a pruned history get a clear "start again"** (Syncular). We have it as `Gone`.

## What is not checked

1. The trial ran once, on a shared host, without a browser. Syncular's worker, its storage in the page and its second tab
   were not exercised, and our side used a small in-memory thread instead of the threads plugin.
2. The council had two seats, without Flash, and `megacook`'s outside rounds (`ask-rephrased`) have not run.
3. The table of our own parts rests on one run each, recorded by another thread, on short synthetic sessions.
4. TinyBase, Evolu, SignalDB and Dexie Cloud were not studied and could still hold a fit. Instant, Jazz and RxDB were
   read, not tried.
5. Server time per read. "Not modified" saves bytes only: the server computes the answer in full each time (read in the
   code). Opus would doubt the engine if the 95th percentile of a read passed 200 ms at real load.
