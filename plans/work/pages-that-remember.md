---
work: plan
id: rempages
workstream: rcjhw814
short: Pages
audience: internal
---

# Pages that remember: what Pi Roam has that we should have

## In one minute

Pi Roam lets several people use the same thing at once: a drawing board, a document, or a small page an agent made. The
question was whether we have that, and whether we should.

**Mostly we have it.** Shared threads, roles, who is here, prompts and documents written together, code reviews with
comments, terminals, secrets, backups and links to a local server are all here, some switched off until you want them.

**One thing is missing and worth having.** When an agent answers with a small page, a checklist for example, the page
forgets. Tick three boxes, reload, and they are gone. Your phone does not show them and the agent never learns of them.

**So we build that first:** ticks stay, on every device, and the agent can read them. Nothing to learn, no new word, no
button. It helps one person alone, and two people in a shared thread see the same page live for free.

**Next:** cards use the same memory, then the agent hears that you changed something.

**Later, only if pages are really opened again:** faces on a page show who has it open, and the whiteboard stops saying
"changed elsewhere".

**What we do not build:** live cursors, following somebody's view, "places" and "things", and pages that send messages in
your name. The author of the post is not sold on shared canvases either, and finds Pi Roam has too many new concepts.

Order: (the owner, 2026-12-27 18:49, ask 6aazpwzb): "do we have somth similar? shouldnt we? lets see everything that they
have that we dont that we should & then megacook it".

## Work lines

- [ ] Find what Pi Roam has that we lack, decide what to take, and build it. Closes when slice 1 is on main and slices 2 to 5 are built or refused (ask 6aazpwzb) ^pagekeep
- [ ] Step 0: ten pages by agents, before any code. Shows whether agents keep names and keys stable when they change a page. Waits for the orchestrator to read this plan (from pagekeep) ^pgtest0a
- [ ] Slice 1: a page keeps what people set, on every device, and the agent can read it. Starts when step 0 passes (from pagekeep) ^pgkeep1a
- [ ] Slice 2: NOTREui cards use the same store and their own table goes. Part of the decision for slice 1, so it follows at once, before anything else is added (from pagekeep) ^pgcards2
- [ ] Slice 3: the agent hears about changes, can change values, and learns of a page's script errors; a page can offer a message. Starts when slice 2 is on main (from pagekeep) ^pghear3b
- [ ] Slice 4: faces on a page, and guests. Waits for the check after a month of slice 1 (from pagekeep) ^pgface4d
- [ ] Slice 5: the whiteboard is saved per shape and followed live. Waits for the same check, or for somebody who draws with others (from pagekeep) ^pgdraw5e
- [ ] A plugin says beside its own operation which right on the thread it needs, so the list has one home per plugin; starts with slice 4 (from pagekeep) ^pgrght6f

## The comparison

Pi Roam at revision `295ba95` (MIT), read and never run, against our main at `8837f48d`. "Yes" under Ours means a user can
do it today; "off" means the plugin ships switched off.

### Shared live

| What a user can do in Pi Roam | Ours | Proof | Should we |
| --- | --- | --- | --- |
| Use a page an agent wrote, and it keeps its values (`pi.state`) | No | `packages/web-plugin/src/sandboxed-page.ts`: the frame reports its height only | **Yes, slice 1.** Helps one person alone |
| The agent reads and changes those values | No | same | **Yes, slices 1 and 3** |
| Use a card the agent declares, and it keeps its values | Partly | `plugins/notreui/src/store.ts`: kept, but not live, and the agent cannot read them | **Yes, slice 2** |
| A page's script error reaches the agent | No | same frame | **Yes, slice 3.** The agent repairs its own page |
| A page sends a message to the agent as that person (`pi.send`) | No | same frame | **No.** It may offer the text; the person sends it (golden rule 12) |
| A page saves a file after a question (`pi.download`) | No | same frame | Later. The agent can hand over a file with `artifacts.deliver` |
| See who has a page open | Partly | `plugins/presence/src/here.ts`: people in a thread, on a fixed list of places | **Yes, slice 4** |
| Draw on a board together, with cursors and strokes as they happen | Partly, off | [`plugins/whiteboard`](../../plugins/whiteboard/README.md): saved, not live | Per shape and live, slice 5. Cursors and strokes: **no** |
| Follow somebody's view on a board | No | same | **No.** Only useful in a meeting, where a shared screen does it |
| The agent draws on the board and reads it | Yes, off | `whiteboard.draw`, `whiteboard.read` | Nothing to do |
| Send part of a board to the agent with a note | Partly, off | the agent reads the whole board | Later, with slice 5 |
| Write a document together, live | Yes, off | [`plugins/spaces`](../../plugins/spaces/README.md) | Nothing to do |
| Write a prompt together, live | Yes | [`plugins/drafts`](../../plugins/drafts/README.md) | Ours goes further |
| Comment on a passage and send it to the agent | Yes | [`plugins/annotations`](../../plugins/annotations/README.md) | Nothing to do |

### People and access

| What a user can do in Pi Roam | Ours | Proof | Should we |
| --- | --- | --- | --- |
| Invite people, give them roles | Yes | [`plugins/members`](../../plugins/members/README.md), [`plugins/invites`](../../plugins/invites/README.md) | Nothing to do |
| Keep a place private | Yes, per thread | `threads.share`, `threads.access` | Nothing to do; no "places" |
| Choose per board who looks, draws or clears | Partly | the thread's rights apply | **No.** One set of rights per thread is easier to explain |
| Reach the machine from anywhere through a relay | Yes | [`plugins/tunnel`](../../plugins/tunnel/README.md); [`plugins/relay`](../../plugins/relay/README.md) and `carrier-iroh`, both off | Nothing to do |
| Open a port of the machine to others | Yes, off | [`plugins/portals`](../../plugins/portals/README.md) | Nothing to do |
| Mention a person | Yes | [`plugins/comments`](../../plugins/comments/README.md): `@name` reaches their inbox | Nothing to do |

### Agents and work

| What a user can do in Pi Roam | Ours | Proof | Should we |
| --- | --- | --- | --- |
| Start subagents, let agents write to each other | Yes | [`plugins/delegation`](../../plugins/delegation/README.md), [`plugins/agent-mail`](../../plugins/agent-mail/README.md) | Nothing to do |
| Search all sessions by their text | Yes, off | [`plugins/sessions`](../../plugins/sessions/README.md) | Nothing to do |
| Review changes with comments for the agent | Yes | [`plugins/reviews`](../../plugins/reviews/README.md) | Nothing to do |
| Keep a terminal across a restart | Yes | [`plugins/terminal`](../../plugins/terminal/README.md) | Nothing to do |
| Use MCP servers | Yes | [`plugins/mcp`](../../plugins/mcp/README.md) | Nothing to do |
| Work on a machine over SSH | Yes, off | [`plugins/compute-ssh`](../../plugins/compute-ssh/README.md) | Nothing to do |
| Keep prompts for reuse | Yes, off | [`plugins/prompt-stash`](../../plugins/prompt-stash/README.md) | Nothing to do |
| Switch tools and skills on or off per place | Partly | per agent preset: [`plugins/agent-presets`](../../plugins/agent-presets/README.md) | Later. Nobody asked; a preset covers it |
| Classify text with a chosen model | Partly | [`plugins/decide`](../../plugins/decide/README.md) answers yes or no | Nothing to do |
| Make images with a chosen model | Unknown | no operation found by name; not searched further | Not part of this question |

### Running and extending it

| What a user can do in Pi Roam | Ours | Proof | Should we |
| --- | --- | --- | --- |
| Back up and restore | Yes | [`plugins/backup`](../../plugins/backup/README.md) | Nothing to do |
| Back up on a schedule | Partly | a trigger that calls `installation.backup`; nothing sets it up | Later. One switch in Settings would do |
| Keep secrets out of files | Yes | `plugins/secret-stores`; password managers through [`plugins/secret-vaults`](../../plugins/secret-vaults/README.md), off | Nothing to do |
| Create, check, install and switch a plugin | Yes | [`plugins/plugin-manager`](../../plugins/plugin-manager/README.md) | Nothing to do |
| Test a plugin with a ready kit, page included | Partly | [`packages/conformance`](../../packages/conformance/README.md) checks a plugin; its page needs our own test packages | Later, with the design for plugins that ship as source |
| Arrange panels in a grid | Yes | [`plugins/docklayout`](../../plugins/docklayout/README.md) | Nothing to do |
| See the thread's title in the browser tab | Yes | `apps/web/src/web/shell/shell-view.ts` | Nothing to do |
| Use it in another language | No | no translation found | Later, and only when a user asks |
| Rules an administrator sets for a machine | Partly, off | [`plugins/policies`](../../plugins/policies/README.md): a person's rules refuse calls; no machine-wide file | Later, when a company asks |

The first reading was that no plugin panel could share live state. That is not so: a panel of ours is live as soon as it
follows a `subscription` operation that names its right on the thread (`pgrght6f`). Only pages and cards an agent writes are cut off.

## Slice 1 in detail

**What a user can do.** Tick a box on a page an agent made; it is still ticked after a reload and on the phone. Ask "what is
left?" and the agent knows.

**What an agent writes.** `<meta name="notre-page" content="trip-checklist">`, then
`notre.state.on(values => draw(values))` and `notre.state.set('done/passport', true)`. `on` is called once with the saved
values and again after every change, also one from another device, so a page has one way to draw. A `set` before that first
call is refused, or a page's defaults would overwrite what was saved. One key per item, never a list. A page without the
tag draws as it does today.

**How it works.** A new plugin, `page-state`, with three operations:

| Operation | Kind | Right on the thread | Who |
| --- | --- | --- | --- |
| `pageState.get` | query | read | agents, CLI, MCP |
| `pageState.watch` | subscription | read | the card; every value on each connection, then changes |
| `pageState.set` | mutation | queue | the card only; keys and values |

1. **The server decides which page it is.** A `finalize` step on `artifacts.put` reads the tag from the stored bytes and notes
   `(thread, page) → newest artifact` before the call answers, so the card never asks too early (an observer runs beside the
   call and could be late). The thread is the one the call runs in, or the one the put names when it runs in none. A
   counter orders the versions, because storing the same bytes again keeps the first date. A failure here is logged and never fails the put; the
   card then says it is not saved. The card sends its thread (from the slot, never from the artifact) and its artifact.
   A name inside a frame message is ignored.
2. **Only the newest version writes.** An older one shows the values and says "A newer version of this page is below".
   If another agent stored a page under the same name, that is the newer version too: nothing can tell the two apart, so
   the paragraph for agents asks for a name that says what the page is about.
3. **One row per value**, `(thread, surface, key) → value, revision, updated_at`. The surface is `page:<name>`; slice 2 adds
   `card:<key>`. The server orders the writes; between two sent at once, the later one wins. A held-back write is compared first, as below. Not Yjs: a value is replaced whole, and CRDTs
   are kept for drafts and pages written together ([multiplayer](multiplayer.md)).
   **An old page never undoes a newer tick:** a write sent at once always wins. One held back while the connection was gone
   says so and names the revision it saw; it gives way when somebody else changed the key since, and the card shows the
   newer value and says so. Each write has an id, so sending it twice counts once and a page's own earlier write never beats
   its later one. Only the last held value of a key is sent. Writing the value that is already there does nothing.
4. **What is written belongs to the page, not to a person.** A script can write without a press, so no name is kept and the
   agent is told "written by the page", which is never an answer or an approval. A vote that counts per person needs keys the server owns; it is not in this slice.
5. **The bridge** goes into the page's own document beside its height reporter, because `document.open` drops anything the
   frame held before. Values travel by message, never by loading the page again. Full screen is a second frame, so waiting
   writes are sent before the switch.
6. **Never a silent loss.** With the plugin off, no connection, no right to write, or no scripts, the card says "Changes on
   this page are not saved".
7. **Limits:** key 200 characters, value 16 kB, 1,000 keys and 256 kB per page. Values go when the thread is purged, by the
   way `plugins/drafts/src/kept-purge.ts` does it. A page has no values in a fork, or when it
   was stored while the plugin was off: its card says they are not saved until the agent shows the page again.
8. **Only the card in the thread** has the bridge. File previews, Deliverables and question previews do not. No guests (the
   operations do not declare the `guest` exposure) and no other installation.

**Why not NOTREui's own table.** It saves a whole card at once, refuses a late write, holds locks and answers, and strips
secrets. Starting there would mix four changes in one. That is the written reason golden rule 15 asks for, and it ends with
slice 2, which moves the cards and deletes the old table.

**Size:** medium. About 600 lines of code and 500 of tests, most of it one plugin; the rest is `sandboxed-page.ts`,
`render-card.ts`, the rights lists in `members`, the paragraph for agents (`artifacts.put` and
`plugins/agent-loop/src/settings.ts`) and the lists every new plugin joins. An estimate, not a measurement. Four executor
briefs: store and operations; identity and purge; bridge and card; registration and the paragraph.

**Tests, each red first:**

1. A value set through one connection reaches a second, and is there after the store is opened again.
2. Two connections set different keys at once: both stay. Same key: the later one, on both. A phone ticks while the laptop
   is offline with an older value of that key: the tick stays when the laptop is back. Tick, lose the
   answer, untick: it ends unticked.
3. A new version with the same name keeps the values; the older version's write is refused. The same
   when another agent stored the newer one.
4. The same bytes stored in two threads keep two sets of values.
5. A frame message that names another page or thread changes nothing there; a put that names another thread than its own
   binds nothing there.
6. Somebody who may only read gets the values and a refused write; the card says it is not saved.
7. A purged thread leaves no value, also when the purge stops half way.
8. A page without the tag opens no subscription. With the plugin off, the page draws as today.
9. In two browsers at once, desktop and phone: a tick in one shows in the other; tick, reload, still ticked; tick, full screen, still ticked; a page that tries to
   navigate away with its values is stopped.

**Step 0, before the code.** Give ten agents the paragraph and a small task each, then ask for a change ("add two items,
reword one"). The pages are read, not run: the tag, the `on` and `set` calls and their keys. Pass: at least nine of ten keep the page name and every key of an unchanged item. Below that, change the
paragraph and try once more. If it fails again, stop: no store can repair ticks that land on the wrong item.

**When to stop.** A month after slice 1: if almost no page with values was opened again on another day or device, or read by
an agent, slices 4 and 5 are refused.

## The later slices

| Slice | A user can | Size | Main tests |
| --- | --- | --- | --- |
| 2 | Fill in a card on the laptop and see it on the phone at once, without "changed elsewhere" | Medium | Two cards, two fields, no refusal; locked and answered cards refuse; a secret is still never stored |
| 3 | Write "what is left?" and the agent already knows three values changed; press a button on a page that puts a text in the composer; see the agent repair a page whose script failed | Small to medium | The line cards already add to the next message (`plugins/notreui/src/unsent.ts`) also names pages, and never starts a turn; an offered text is never sent; an error reaches the agent once; the agent's write shows live |
| 4 | See who has the page open; let a guest use it with the right they were given | Medium, with a rights review | An invisible person never shows; a guest reads and writes only in the threads shared with them |
| 5 | Draw at the same time as somebody else and lose nothing | Medium | Two people add shapes at once: both stay; the shape in your hand is not replaced |

Slice 5 uses Excalidraw's own `reconcileElements` (MIT). Nothing is ported from Pi Roam: no code of theirs is used.

## Refused, and why

| Refused | Why |
| --- | --- |
| Live cursors and strokes in progress | Needs two people at the same moment; saving per shape gives the lasting part |
| Following somebody's view on a page or board | Same, and a shared screen does it |
| A page that sends in a person's name | Sending belongs to a person (golden rule 12), and the host cannot prove a press |
| "Places", "things" or any other new word | The post's main complaint, and golden rule 20 |
| Rights per page or board | The thread's rights are enough |
| One Yjs document per page | Merges long text; here a value is replaced whole, and an agent would have to read a CRDT |
| The whiteboard on by default, a marketplace for pages | Nobody asked |

## How it was decided

The `megacook` chain on 2026-12-27; the sources are in [the research note](../../research/pages-that-remember-2026-12-27.md).

1. The need was described without our name or design to Claude Opus and DeepSeek Flash. Both put saved values the agent can
   read first, and cursors last.
2. Seven references were read. The closest are Webxdc, Pi Roam and MCP Apps.
3. Both then reviewed our first design against the code and gave it 6 and 5 out of 10. What they found, each checked on main:

| Finding | Raised by | What became of it |
| --- | --- | --- |
| A page's name is only a claim, and old versions keep writing | both | The server ties the name to the stored page; only the newest version writes |
| A script can write in the viewer's name | both | No name is kept; no vote per person in slice 1 |
| Going on from a revision misses removed values | both | Every value is sent on each connection; no remove in slice 1 |
| A second store beside NOTREui's | both | Opus: a neutral store, cards after it. Flash: extend NOTREui's. Taken: Opus's, with the cards moved right after slice 1 |
| An old page can undo a newer tick | Flash | A write names the revision it saw |
| Identical bytes in two threads share one artifact row | Opus | The thread comes from the timeline, never from the artifact |
| Slice 1 was too large | Opus | Remove, the agent's writes and names are out |
| Will agents keep their keys stable? | Opus | Step 0, before any code |
| Guests with a read right could read the values | Flash | Not so: an operation has to declare the `guest` exposure |

The same two then read the changed plan and gave it 7 and 8 out of 10; each said its own points, once closed, would add one
or more. All were checked on main and are in the text above:

| Finding | Raised by | What became of it |
| --- | --- | --- |
| An observer runs beside the call, so the card could ask before the page is known | both | A `finalize` step, before the call answers |
| Reading values once does not draw a later change | Opus | One listener, `on`, called with the saved values and after every change |
| A held-back press could be dropped without a word | both | The card shows the newer value and says so |
| A put can leave its thread out | Flash | The thread the call runs in is used |
| Another agent can reuse a page's name | Flash | Accepted and written down in rule 2, with a test |

There was no fourth round, so the final text has no score of its own.
