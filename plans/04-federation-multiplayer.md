# Federation and multiplayer

## Requirements

1. **No centralized logical authority as a long-term default** (`MUST`, T:2473). No mandatory global server, identity authority, database, coordinator or cluster.
2. **Share individual agents, threads and workers across independent installations** (`MUST`, T:2477: "definitely yes, that's also part of the multiplayer story"). **Status:** threads, agents and fleet workers are shareable (2026-11-25: `federation.agents.share`, `workers.share`, `peers.discover`, redaction, [`plugins/federation`](../plugins/federation/README.md#sharing-an-agent-or-a-worker); F4/F5 in [14-gap-audit.md](14-gap-audit.md#5-multiplayer-p05-and-federation-p03)); a public directory and TLS/NAT transport remain.
3. **Multiplayer from day 1**: multiple people on one or several threads/projects (`MUST`, T:1113).
4. **Players are humans or agents** (`MUST`, T:2920): agents from other threads, API webhooks, MCP events, external bots (OpenClaw, Grok bot, OpenAI Dots …).
5. An installation works alone and connects to peers later.
6. Offline collaborative merging is `DEFERRED` (T:2052); do not make it impossible with unnecessary identity coupling.

## Direction (`DECIDED` 2026-11-23, assistant proposal T:2485 ratified)

**Federated, P2P-capable, resource-scoped authority.** Each installation hosts resources, shares selected ones, replicates selected data and uses other installations' compute. Authority is scoped per resource (thread, workspace, owner), not per network. Peers connect directly or through optional relays.

Borrowed ideas (the user asked "mirror atproto? torrents? iroh?"):

| Source     | Borrow                                                                          | Avoid                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ATProto    | portable identity separate from hosting; signed repos                           | `did:plc` as a hard dependency (it relies on a centrally operated directory); its public records for anything private; its private spaces for anything but an opt-in copy into the person's own space ([below](#atproto-what-it-is-good-for-2026-12-28)) |
| Iroh       | QUIC peer connectivity, NAT traversal, relays, blobs, gossip                    | assuming it runs in browsers or Cloudflare Workers (no UDP there)                                                                                                                                                                                        |
| BitTorrent | content addressing, swarms, seeders/leechers for artifacts, resources and tasks | copying its protocol                                                                                                                                                                                                                                     |
| Git/JJ     | history, content-addressed snapshots                                            | —                                                                                                                                                                                                                                                        |
| Matrix     | federated rooms as a reference                                                  | room-wide state resolution for everything                                                                                                                                                                                                                |

### ATProto: what it is good for (2026-12-28)

`PREFERRED` (research for owner ask `nh5twzyj`, one reduced council round of two seats; the owner has the next step on a
card). This corrects the earlier reason "public by default": ATProto has had private, permissioned spaces in public beta
since 2026-12-01. They control who may read, but they are not end-to-end encrypted: the host and every authorised app can
read the content ([proposal 0016](https://github.com/bluesky-social/proposals/tree/main/0016-permissioned-data)).

**The rule for private data** (owner, 2026-12-28, ask `zfz5f1yj`: "just a way to have ownership of my own data in a cloud
that i may own"). Threads, messages, memory and usage may go to ATProto only as a copy the person turns on, into their own
personal space. It is off by default, and NOTREcode's own database stays the source. The page that turns it on says plainly
who can read the copy:

- **On a host the person runs**: they, whoever runs the machine or cloud account under it, and each app they authorise.
- **On a hosted account**: the hosting company as well (Bluesky, for an account there).
- **In a space shared with others**: every member and every member's host. A deletion asks them to delete, and nothing
  proves they did. So private data is never copied into a shared space.

Nothing is public without an opt-in, and `did:plc` is never a requirement.
[The design of that copy](#a-copy-of-my-data-in-my-own-atproto-space-design-2026-12-28) follows this section.

| Use                                                      | Verdict                   | Why                                                                                                                                                               |
| -------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plugin, pack and skill releases                          | Best use, not now         | A publisher name that survives a change of host, and a list anyone can rebuild. npm, git and self-hosted catalogs already allow publishing without our permission |
| "This is also my ATProto account" beside a publisher     | Optional, with releases   | Our `did:key` signature stays the only proof; the account and the key must name each other, or a copied record passes as the original                             |
| Withdrawal notices and reviews                           | Not on ATProto            | Notices go in our own catalog first (`^w7dn4kzr` in [marketplace-plan](work/marketplace-plan.md)); reviews stay rejected (D9)                                     |
| Shared public pages                                      | No                        | Our own server can delete its copy and end a link                                                                                                                 |
| Finding people or installations, sign-in for shared work | Opt-in extra at most      | Invitations and our own keys work with no third party                                                                                                             |
| Small shared notes in a space                            | Look again after the beta | Hosts can read them; needs its own sync and conflict handling                                                                                                     |
| Encrypted backup in a space                              | Not as the backup         | Object storage the person owns is simpler for a full backup, and key recovery is ours either way                                                                  |
| Threads, messages, memory                                | Opt-in copy only          | Into the person's own space, under the rule above. Never the source, never a shared space: writers have no common order there, and a deletion cannot be checked   |
| Usage                                                    | Opt-in copy only          | Same rule. It shows when a person works and what they spend, so a hosted account shows that to its host                                                           |
| Presence and hand-over                                   | No                        | Needs a live connection; hosted accounts have write limits                                                                                                        |

Evidence, checked 2026-12-28: a CMS plugin registry on ATProto (EmDash) listed 447 packages from 162 publishers. It publishes no
install counts, so this shows that the shape works, not that ATProto attracts authors. Not verified: creating a space from
an ordinary hosted account, and the hosts' rules on storing other apps' files.

### A copy of my data in my own ATProto space (design, 2026-12-28)

`CANDIDATE`, for owner asks `zfz5f1yj`, `z5pn5jgk`, `1dqxga1q` and `6dkxre8d`. Nothing is built. The proof below
passed on 2026-12-28 with invented data. "Read in the source" means the official server's code or docs, not something we ran.

**In short.** A plugin of its own, off by default, copies what a person picks from NOTREcode to a personal space on
their ATProto account, one way: usage, memory, and conversations. Of a conversation only two things go: what the person
wrote and the agent's final answer of each turn (the owner's idea, 2026-12-28). No tool calls, no thinking, no steps in
between, no mail between agents and no notices. That leaves one readable record per turn, which another app can show.
The space is built first. A bucket the person owns stays a later item of its own, for a full backup (orchestrator's
decision, 2026-12-28; the owner may veto).

**What the person chooses.** The account; then usage, memory and conversations, each off at first; then the projects, none
at first. Personal memory notes belong to no project and have their own switch. Before the first copy, a preview shows how
many items go, their size, what is held back and who can read them.

| Data          | What is sent                                                                                     | Form                                      |
| ------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| Usage         | Totals per day, project, account label and model. No single calls, no account address            | One record per total, updated in place    |
| Memory        | The notes, with scope, kind, tags and project                                                    | One record per note                       |
| Conversations | The person's own messages and the final answer. An attachment is counted, neither sent nor named | One record per turn, written when it ends |

**One record per turn.** A turn is one run of the agent, from what set it off to its end. The record's key comes from the
run, so sending it again changes nothing.

| Field                       | Holds                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| `thread`, `turn`, `project` | The ids, and the project's name                                                          |
| `at`, `endedAt`, `model`    | When it was asked, when it ended, which model answered                                   |
| `user`                      | A list of the person's messages: id, time, text. One sent while the agent worked is here |
| `answer`                    | Id, time, text. Missing when the turn ended without one; `state` then says how it ended  |

One record per message was the other choice. It is simpler and each record stays smaller, but it costs twice the writes
and a reader has to join question and answer again. A turn too large for one record is cut (below).

**Which turns.** Choosing threads is not enough: in a thread a person writes in, agents and automations can start turns
too. So a turn is copied only when all of these hold, and anything unknown stays here:

1. The thread is in a project the person chose. They can leave a thread out.
2. The person who owns the copy wrote a message in it: they started it, or wrote while it ran. Other people's messages in a
   shared thread are left out, and so are the turns only they wrote in.
3. The turn has ended. A running one waits.

The final answer is the last message with text that the agent wrote in that turn. Nothing stores it as such today:
`threads.turns` keeps only its first characters, cut for a list row, and begins a new turn at every message of a person, even
in the middle of a run. The plugin needs one read operation that returns, for one run, the person's messages and the whole
final answer. Two limits are said on the page: an answer can quote a file or a command's output, and a command an agent ran
under the person's name looks like the person.

**Long answers.** Up to 100 KB of text stays in the turn's record; the server takes 1 MB. A longer answer goes on in follow-on
records of the same turn, and nothing is attached as a file. Three rules keep half an answer from passing as a whole one:

1. Every part carries its number, the total and the hash of the whole answer. A reader that misses part 3 of 5, or finds a
   part of another version, says so instead of showing the rest.
2. The follow-on records are sent first and the turn's own record last. A copy that stops in between leaves parts without a
   turn, which no reader shows; the next run finishes them.
3. The key filter runs on the whole answer before it is cut, so a key that lies across a cut is found too.

**Edits.** NOTREcode never rewrites a message: editing one makes a fork. The copy follows. The new turn becomes a new
record, and turns a fork shares with its source are copied once, under the source. A record is written again only when the
key filter got better.

**Where it can live, and who can read it.** Spaces are in beta everywhere, and every official server from version 0.6.0 has
them.

| Host                               | Who can read the copy                                                       | Cost                                                                                                          | State                                                                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Official server, run by the person | The person, the machine's provider, apps they allow                         | A machine with 1 GB of memory: 6 USD a month at DigitalOcean, for example. Also a domain and an open port 443 | Personal spaces are in its code                                                                                                             |
| Cirrus, on the person's Cloudflare | The person, Cloudflare, apps they allow                                     | Free tier for a small copy: 5 GB of database (1 GB per space) and 10 GB of files. Then from 5 USD a month     | Calls itself experimental. Spaces are behind a flag, and a breaking change means erasing all space data                                     |
| Hosted account                     | The person, **the hosting company** (Bluesky, for example), apps they allow | Free today at Bluesky                                                                                         | The beta opened to hosts on 2026-12-01. Not verified: that an ordinary account may create one, and the rules on storing another app's files |

On every host the account's name and server address are public. With `did:plc` they are also listed in a public directory
that keeps its history.

**Limits of the server.** The official server counts space writes apart from public ones: 5,000 points an hour and
35,000 a day, where a new record costs 3. That is about 11,600 new records a day. One record per turn costs one new
record for each turn; one record per message costs one for each message and each tool result. A record may hold 1 MB. A
person who runs the server can turn these limits off; Cirrus has none of its own.

An invented example: a person whose messages start 100 turns a day uses 300 of the 35,000 points. A history with more
records than a day allows is copied over several days, newest first. A refused write waits for the time the server
names; the copy then says how far behind it is.

**What a deletion here does there.** Forgetting a note or purging a thread queues the same deletion in the space, and
the page shows it as waiting until the server confirms it. A purge deletes every record of that thread, parts of an
interrupted copy included, and touches no other. NOTREcode has no way to delete a single message; the plugin's page can
take one turn out of the copy, and it is then not sent again. No read returns a deleted record. Its text can stay in the
server's own files for a while; we found it there right after a deletion. What else stays out of reach is named on the
page: backups of that machine, 30 days of recovery points in Cloudflare's database, and copies an allowed app already
made. Three safeguards:

1. "Missing here" never deletes there: an empty or damaged database must not erase the copy. Only a deletion the person made
   does. One made while the plugin was off shows up as "in the copy, not here", and the person decides.
2. Stopping the copy keeps it. "Delete the copy" removes the whole space, after a preview.
3. Each installation writes to its own space, so two machines never overwrite each other.

**Keys and pasted secrets.** People paste keys into messages, and answers repeat them. Three steps run on every text before
anything is sent, and before a long answer is cut: the values of secrets NOTREcode knows are replaced, then known key shapes
(`redactText`, already used for memory and share pages), and an item that still looks like a key is held back and listed.
This is best effort: a password in an ordinary sentence passes, and the page says so. Leaving out tool calls helps more than
any filter, because file contents and command output live there. The copy is therefore not identical to the original.

**Encrypting before sending: not in the first version.** It would keep a hosting company from reading the content, but the
company still sees sizes and times, no other app can read the copy, which is the space's one advantage, and a lost key
loses it. A person on a hosted account gets the plain warning. Whoever wants a copy the host cannot read is better off with
an encrypted copy in a bucket.

**What a restore needs.** Signing in again, a preview, then a write into an installation. A conversation comes back as a new
thread to read and search, through `threads.import`, without the work in between, so an agent cannot pick it up where it
stopped. Taking back our own memory notes and usage totals needs two new operations: today's imports read another product's
database. Removed secrets, attachments, settings and runs do not come back, so this never replaces
`installation.backup`. Moving to another host is in the protocol, but asks for much wider rights than this plugin would have.

**Signing in.** The plugin asks only for its own space type, never for all spaces. A program on a person's own machine
should be made to sign in again every two weeks, says the protocol's guidance; an app with its own web address may stay
signed in longer. An unattended copy that is signed out stops and says so. App passwords do not work for spaces. Our
type names would have to be published for the sign-in page to show them, and that waits for the owner's yes.

**Compared with a bucket the person owns** (S3, R2, or a disk at home):

|                              | Own space                                | Own bucket                                                                                 |
| ---------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| Ownership                    | Yes, on a host they run                  | Yes, with fewer parts to run                                                               |
| Cost of 10 GB                | A server. Cirrus stops at 1 GB per space | Free at R2; 0.0185 USD per GB after that                                                   |
| Limits                       | Writes, sizes                            | None that matter here                                                                      |
| Unattended                   | Expect to sign in every two weeks        | A key that stays valid                                                                     |
| Other apps can read it       | Yes, with the person's permission        | No                                                                                         |
| Moves with the person's name | Yes                                      | No, copy the files                                                                         |
| Whole backup                 | No                                       | Yes: the `installation.backup` archive as it is, encrypted if wanted                       |
| Already in NOTREcode         | Nothing                                  | An S3 and R2 store (`plugins/artifacts`); sending backups there, on a schedule, is missing |
| Maturity                     | Beta since 2026-12-01                    | Settled                                                                                    |

**Recommendation.** Build the space first, for usage, memory and conversations; the proof has passed. A full backup to a
bucket the person owns is a separate later item ([31-deferred](31-deferred.md)): it keeps everything, and nobody reads it in
another app.

**Who does something similar** (read 2026-12-28). We found nobody who copies a person's words and final answers to a private
space; not finding one does not prove there is none.

| Project                                                                                                                    | What it keeps                                                                                                                                          | We take                                                                     | We leave                                                              |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [Tiles](https://github.com/tilesprivacy/tiles), a chat app (Apache-2.0, active)                                            | On ATProto: a whole chat in one record, grouped by turn, with thinking and tool calls. Only on `/share`: public, or encrypted with the key in the link | The turn as the unit, model and provider beside it                          | Public records; one record that grows with the chat                   |
| [Void](https://cameron.stream/void), an agent on Bluesky (its public records read; the newest of these is from March 2026) | On ATProto, public: one record type each for memory, reasoning and tool calls                                                                          | A type per kind of data                                                     | Everything public                                                     |
| [Entire](https://github.com/entireio/cli) (MIT, active)                                                                    | The whole transcript, tool calls included, in the person's own git repository; readable by all when that is public                                     | Its layered key filter, and saying plainly what the filter misses           | Sending everything; pictures go unfiltered by default                 |
| [claude-code-log](https://github.com/daaain/claude-code-log) (MIT, active)                                                 | Local pages from session files, at a chosen depth; one depth stops at the person's and the agent's text                                                | The same cut, already wanted by others                                      | It keeps the text between steps too                                   |
| [A Claude Code export script](https://gist.github.com/Londeren/beaf6bcc59b5bee51f8ac06df1991669)                           | Markdown with only the person's messages and the agent's text: no thinking, tools, helpers or notices                                                  | Its list of things that look like the person but are not, such as summaries | It keeps the text between steps; no licence seen, so no code is taken |
| [llm](https://llm.datasette.io/en/stable/logging.html) (Apache-2.0, active)                                                | A local database: threads, messages, and a "turn" per model call                                                                                       | Nothing for the copy                                                        | Its turn is one model call, ours is one question and its answer       |

**Smallest proof (passed 2026-12-28).** One script on a Linux fleet host, no product code. The official test server
(`@atproto/dev-env`) starts its own account directory, so no public service is involved. It listens on every network
address by default, so server and script run together in a network namespace with only loopback: nothing reaches it and
nothing leaves. Packages are installed before that, in a scratch folder removed afterwards. One throwaway account and
invented data: 50 notes, 30 days of usage, and 3 threads with 3,000 turns, of which agents started 300 and 3 more never
ended. 12 answers are too long for one record, every kind of thing that must stay behind carries its own marker, and 10 fake
keys are planted in notes, messages and answers.

| Check                                                                       | Passes when                                                                                      |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Copy, stop inside a long answer, continue                                   | Every item is there once, and no half answer was shown as whole                                  |
| Read as a second account, without an account, and by public export          | No other test account and no signed-out reader gets anything                                     |
| Search the server's folder for the planted keys and the left-behind markers | None is found                                                                                    |
| Delete one note, one turn and one thread                                    | Reads no longer show them, parts of an interrupted copy included; what stays on disk is reported |
| Rebuild notes, totals and conversations from the space alone                | The content matches what was sent, by hash, long answers included                                |
| Set a low limit on the server                                               | The copy waits and finishes with no loss; time and points used are written down                  |
| Move the space to a second test server                                      | The same content there                                                                           |
| Send the same data to a local S3 store                                      | Same hashes; both code sizes are written down                                                    |

All eight passed on the official server 0.7.3, and each failed as it should with its guard taken out. The first version of
the script sent long answers as attached files; the last run uses follow-on records, as described above. Earlier runs missed
a few checks, through faults of the script and the import limit below. What it taught us:

- **Attached files can be left behind.** When the copy stopped between uploading a long answer's file and writing its record,
  the file stayed in the server's temporary folder. Uploading again or deleting the thread did not remove it, and we found
  nothing in the server's code that does before the account is deleted. Follow-on records avoid this: a stopped copy leaves
  only parts, which no reader shows as an answer and which a purge deletes.
- **The filter has to run before the cut.** Every planted key that lay across a cut was found that way, and every one got
  through when the text was cut first.
- **Deleted text was still in the server's own files** right after the deletion, for a note and for a long answer, although
  no read returned it.
- **Moving to another server needs its operator** once the records pass 5 MB: they must raise `PDS_MAX_REPO_IMPORT_SIZE`. The
  records arrived whole; finishing the move of the account was not tried.
- **A password in an ordinary sentence got through**, as expected.

The proof says nothing about the sign-in page, a hosted account, Cirrus or the import into NOTREcode.

Sources, read 2026-12-28: [proposal 0016](https://github.com/bluesky-social/proposals/tree/main/0016-permissioned-data);
the [official server's code](https://github.com/bluesky-social/atproto/tree/main/packages/pds) (limits, file uploads,
space writes and deletion) and [requirements](https://github.com/bluesky-social/pds);
[Cirrus](https://github.com/ascorbic/cirrus) (costs and limits, spaces); [sign-in
rules](https://atproto.com/specs/oauth); Cloudflare
[database](https://developers.cloudflare.com/durable-objects/platform/pricing/) and
[R2](https://developers.cloudflare.com/r2/pricing/) prices.

## Identity and addressing (`OPEN`, recommendation below)

1. Identity, hosting, discovery, authorization, replication and execution placement are separate concerns.
2. Stable resource identity never depends on the current host address.
3. Recommendation: self-certifying identities (`did:key`-style key pairs) for participants and installations; resource ids derived from the owner key plus a unique id; content hashes for immutable artifacts and plugin versions. The DID method is pluggable; `did:web` and `did:plc` are optional resolvers.
4. Key rotation and recovery must work without a central directory (`OPEN`).

## Participants (`MUST`)

Humans, local agents, remote agents, bots, services, external assistants, webhooks, MCP callers, automations and workers are participants. Every operation call carries the participant, delegation chain and correlation id, so provenance follows delegated actions across installations. Sharing a resource never implicitly shares credentials or unrelated resources.

`CANDIDATE` (2026-11-29): a verified chat author can act as a thread-scoped guest without a notrecode account. The chat binding scopes what a platform author may request; members and the resource owner's federation grants still authorize access. A remote bridge may attest the actor for audit, never impersonate a local member or inherit a user's private grants. See [chat bots](work/chat-bots.md#operations-and-authority) for the queue-vs-steer boundary and executor tests.

## Teams (`DECIDED` 2026-11-29)

**A team is a federated members org + a grant policy + a signed replica; no parallel identity, invite or grant
mechanism.** The org lives on the owner installation (resource-scoped authority, above); its members are participant
`did:key` identities, and an installation DID and URL are only where a participant is reached. Roles are `members`
roles; an invite is a `members.invite` delivered as an `invites.create` link; a visibility level is a rights preset
applied through `threads.share` / `threads.unshare` (which issue and revoke the federation capability); a join request
is `members.request` decided by an admin with `members.decide {confirm}`; a join policy is `invite | request | open`.
The signed roster is the only new piece: an owner-signed replica of `members.list(org)` plus the team's repositories and
join policy, so a member can verify their own standing without asking the owner on every call. Steer rights carry an
expiry; approving a run is never one of them. Decided with the retired team-space plan
rows TV1–TV14.

## The owner's own fleet (`DECIDED` 2026-12-11)

**A server the owner paired is the owner's fleet: its threads show in this server's list and open here with no share
step.** Federation stays the cross-owner path (one capability per thread); within one owner, the pairing token
(`web-app.servers`, the owner's own session there) is the trust. This server proxies over one reconnecting transport
socket per paired server, so the token never reaches a browser and a phone reaches only this server. Rows are
`server:<name>/<id>`, offered only to a caller rooted at the owner, and an offline server keeps its last-known rows.
Acting on such a thread spends that machine's accounts: allowed for the owner, never for a guest, and the run row names
the machine's account. How it works: [plugins/web-app/README.md](../plugins/web-app/README.md).

**A message from an agent shows the agent's name on a paired machine too** (`DECIDED`, orchestrator for the owner,
2026-12-26; the owner may veto). What a person writes arrives as the person's, what an agent writes as the agent's, marked
as another machine's (`agent:helper@paired`). A machine whose version cannot show that name is not written to: the agent
gets the reason and the one next step. How: [plugins/paired-servers/README.md](../plugins/paired-servers/README.md).

**The link that opens a paired machine signed in is the owner's** (`DECIDED`, orchestrator for the owner, 2026-12-26; the
owner may veto). A thread an agent starts there carries the agent's name and comes with its plain address, which opens for
a person who is signed in there. A project an agent adds or clones there carries the agent's name too.

What a person decides in a thread works the same there (`DECIDED` 2026-12-26, the orchestrator's decision): they answer a
question, approve or reject, stop a turn, run a plan and change the approval mode from here, and only a person does.

**Choosing a machine under "Runs on" makes it ready** (`DECIDED`, the orchestrator's decision, 2026-12-26). A person picks
any connected machine of the fleet. The click starts NOTREcode there over the connection the fleet already has, pairs it
with a one-time code that nobody sees, and gives it no more rights than a pairing by hand. The machine itself refuses a
caller that is not a person or that it has not joined, and this side refuses a machine that is not for threads or paused.
Allowed hours stop agents and not the owner, who can start a thread there at any time (`DECIDED` 2026-12-26, owner). A cancel or a failed start leaves no server and no pairing; a server that already ran is never stopped.
A message sent early waits on the open page only: with the page closed it is a draft again. How:
[plugins/fleet/README.md](../plugins/fleet/README.md#starting-notrecode-on-a-machine).

## Consistency per resource (`PREFERRED`)

| Resource                                   | Model                                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| Thread event log, runs, approvals, billing | single authoritative writer per resource, ordered sequence, fencing tokens |
| Drafts, collaborative editors              | CRDT (e.g. Yjs)                                                            |
| Whiteboards, values kept by agent pages    | one record per shape or key, ordered by the server, the last write wins    |
| Artifacts, snapshots, plugin versions      | immutable, content-addressed                                               |
| Workspaces                                 | one writer (lease); JJ coordinator for integration                         |
| Configuration and compositions             | versioned documents with an owner                                          |

Runs continue when every browser disconnects. No universal CRDT, no global consensus, no distributed shared memory. Authority transfer (moving a thread from laptop to VPS) is an explicit handoff with fencing (`OPEN` protocol).

## Transport (`CANDIDATE`)

Pluggable transports: in-process, IPC, Iroh (native peers), HTTPS/WebSocket and WebTransport (browsers, serverless), optional overlays (Tailscale, Headscale, NetBird, Nebula — the user named Tailscale, T:2916). A VPN solves connectivity, not authorization. Discovery: invitations and links first; DHT/gossip (Pkarr) optional.

## Authorization (`CANDIDATE`, depth deferred with security)

UCAN-style delegated capabilities (e.g. "this agent may spend ≤ €2 on this workspace"). Caveats: revocation needs an online revocation check per issuer, and capabilities say nothing about sandboxing. See [08-security.md](08-security.md).

## Privacy when sharing (`OPEN`)

A shared thread carries tool outputs, file contents and possibly secrets in its transcript. Needs a redaction policy before sharing, and honesty that revocation cannot erase data a peer already copied.

## Effect Cluster

Optional intra-installation coordination plugin, **not** the federation protocol (T:2735–2767).
