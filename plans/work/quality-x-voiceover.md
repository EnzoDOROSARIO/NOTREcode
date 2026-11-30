# QA report — web, macOS Safari engine (quality-x-voiceover)

Date 2026-11-30, 06:05–07:45 UTC. Build under test: this worktree at `59da5df8`
(`node verification/src/scratch/main.ts up`, the real `apps/web/src/dev.ts` kernel + Vite). Three scratch instances in
turn, all deleted: `maocode-verify-IsVUrI` (default scripted replies, web `127.0.0.1:58310`), `maocode-verify-FTSnjE`,
`maocode-verify-B2KB6Q` (the last two with `--turns`, web `:60574`). No model account, no tokens spent.

Isolation: every run carried its own `MAOCODE_HOME` inside its scratch directory and `HOME` inside that home, so no
signed-in CLI was adopted; `~/.maocode` was never read or written and the live server on `:7340` was never contacted. Each
instance ended with `main.ts down` (`✓ stopped and removed …; 0 processes name it`).

**Scope: report only.** No product file was changed; the deliverable is this report. Everything below is reproducible
with the commands in §Reproducing.

## How the announcements were obtained

A screen reader was not audible in this session: there is no GUI session to run VoiceOver in and no way to record what
it speaks. Every announcement in this report is the **accessibility tree of the running page**, read with Playwright's
WebKit build (Safari's own engine, so the same tree VoiceOver is handed) through `ariaSnapshot()` — role, accessible
name, state, and the computed `aria-live`/`role` attributes of every announcer. Quoted lines are verbatim from that tree,
trimmed with `…`; a line an engine prints as `- button "hello voiceover 1m"` is what VoiceOver reads as "hello voiceover
1m, button". Where a finding can only be decided by ear (interruption, politeness, reading order inside a live region)
the row says **manual** and is not counted as measured.

The seam is `apps/web/DESIGN.md`: line 32 ("Keyboard first, phone always"), line 45 (the `h1` "stays for screen readers
either way") and line 196 (the Dialog's `open, leaving, focus trapped and returned` state), plus WCAG 2.2 AA
(1.3.1 Info and Relationships, 2.4.3 Focus Order, 4.1.2 Name Role Value, 4.1.3 Status Messages).

## Blockers

| #   | Step | What the accessibility tree gives VoiceOver (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------------------------------------- | ------------------- | -------- | ------ |
| 1 | `⌘K`, then `Tab` once, twice, then `Escape` | `- dialog "Commands": - textbox "Search commands and threads" - listbox "Commands": - paragraph: Actions - option "New thread" [selected] …`; the dialog's attributes are `role=dialog aria-label=Commands aria-modal=null`. `tab1 → body [] ""`; `tab2 → div#wb-tab-p2 [tab] "Threads"` | the palette is modal: Tab cycles inside it, and a screen reader never leaves it until Escape. Today the first Tab drops the caret on `body`, the second lands on a sidebar tab **behind** the overlay — a keyboard-only person is now typing into the app they cannot see, and the virtual cursor may read the whole page behind an open dialog | **blocker** (the palette cannot be walked) | **open** — `apps/web/src/web/shell/palette-frame.ts:47-60` (hand-rolled `role=dialog`: no `aria-modal`, no trap; `@effect/ui-kit`'s Dialog, which DESIGN.md:196 names for exactly this, is used by Settings but not here) |
| 2 | open a thread with one turn, `Ctrl+Opt+Right` through the conversation | `- log "Conversation": - text: hello voiceover - button "Share as draft" - paragraph: Model scripted/default - paragraph: "Scratch reply 1: the scripted model answered without spending a token." - button "Share as draft" - text: 0s` | each turn announces **who** spoke, and the rotor/next-item key lands on a turn: "You: hello voiceover" then "scripted/default: Scratch reply 1: …". Today the human's words, the model's words, the tool row, the footer and the buttons are one undifferentiated run of siblings inside the log — a screen-reader user cannot tell who said what, and two turns merge (`text: 0s one more please`) | **blocker** (the conversation, the app's whole content, cannot be read as a conversation) | **open** — `apps/web/src/web/timeline.ts:155-160` draws an author only when it is *not* the local human / default model (`named` is false for both in a single-user session), and `apps/web/src/web/views/timeline-component.ts:362-392` wraps each turn in a plain `div` with a `group` **class**, not `role=group` or a labelled item |

## Major

| #   | Step | What the accessibility tree gives VoiceOver (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------------------------------------- | ------------------- | -------- | ------ |
| 3 | a turn asks for a tool call (`demo_write`), wait for the card | `- group "Allow this tool call?": - paragraph: Allow this tool call? - paragraph: default — demo.write appends to the demo journal; approve this call to let the turn continue. - button "Reject" - button "Approve"`; focus stays in `textarea#message-draft`; the only live region that changes is `span#run-state [aria-live=polite] "Needs approval"`. After `Approve`: focus is `BODY` and the log reads `- button "Done Demo write voiceover session"` | the decision announces itself — the question and both answers — and takes focus, because it blocks the turn. Today a person hears "Needs approval" and has to hunt for the card; approving drops the caret at the document root, so the next Tab restarts at the top of the page | high | **open** — `apps/web/src/web/views/run-control-component.ts:102-140` (`role=group` labelled by its own title, no `aria-live`, no focus move, and the group's name repeats its first paragraph) |
| 4 | `Settings`, then `Escape` | dialog opens on `button#settings-expand "Expand"` (the dialog's own name is announced only as context); 30 Tabs stay inside and Tab from the last control wraps to `Expand` (trap holds); `Escape` → focus `body [] "ThreadsUsageTracesNotifications…"` | a dialog opens with its name spoken ("Settings, dialog") and Escape returns the caret to the `Settings` button that opened it (DESIGN.md:196: *focus trapped and returned*) | high | **open** — `apps/web/src/web/shell/settings-dialog.ts` (opens on the first control, returns focus to nothing) |
| 5 | open one thread, then two | `- tab "hello voiceover Close hello voiceover" [selected]: - text: hello voiceover - button "Close hello voiceover"` and `- tabpanel "hello voiceover Close hello voiceover"` (the panel borrows the tab's name through `aria-labelledby`) | "hello voiceover, tab, selected" and "hello voiceover, tab panel"; the close action is its own control | high | **open** — `packages/docklayout/src/ui/view.ts:617-662` puts a `button aria-label="Close …"` **inside** `role=tab`, so every tab and panel name ends in "Close <title>" |
| 6 | the thread list, one row per state | `- button "hello voiceover 1 unread now"`, `- button "write a note A turn is running now"`, `- button "No project 1" [expanded]`, `- button "voiceover check 3m"` | the parts are separated and the sentence never runs into the title: "hello voiceover, 1 unread, now" / "write a note, a turn is running now". Today a title that ends in a number is indistinguishable from its unread count, and the screen-reader-only sentence is glued onto the visible text | high | **open** — `apps/web/src/web/views/thread-list-component.ts:1440,1468` (the two `aria-live` sr-only spans) and the row's own name, built from raw child text |
| 7 | open a thread, type `@` in the composer | `- listbox "Mentions": - paragraph: No match - alert: "files: OperationDenied: fs.mentions is not exposed by this server — Add fs.mentions to server.expose with \`mao config set server.expose '[\"@default\",\"fs.mentions\"]'\`, or call it in-process."`; with `@agent:` it reads `- listbox "Mentions": - paragraph: Agents - option "default The default coding agent." [selected]` | the menu is a list of options; a source that failed is one quiet sentence, not an interrupting alert repeated on every keystroke, and never an operation id plus a config command (golden rule 11) | high | **open** — `apps/web/src/web/views/mention-composer.ts:150-200` (a `<p>` group label and a `role=alert` `<p>` as **children of the listbox**, no `role=group`/`option`), `apps/web/src/web/views/mention-rows.ts:104-120` (`listed` pastes `describeError` into the note verbatim). The denial itself comes from the fixture: `up` starts the dev entry with no `--project`, so `workspaces.list` and `fs.mentions` are never registered and the transport reports an unknown operation exactly like an unexposed one |
| 8 | fresh page, the new-thread panel | `- tabpanel "New thread Close New thread": - heading [level=1] - button "scripted/default" …` | a level-1 heading with a name ("New thread"), because it is the only `h1` on the page and DESIGN.md:45 keeps it for screen readers | high | **open** — `apps/web/src/web/shell/thread/thread-panel-part.ts:323-326` renders the `h1` with `threadView.threadId === '' ? '' : title`; the rotor's heading list is empty on the page a fresh install lands on |

## Minor

| #   | Step | What the accessibility tree gives VoiceOver (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------------------------------------- | ------------------- | -------- | ------ |
| 9 | `Ctrl+Opt+U` → Landmarks on any page | `- main:` holds everything; inside it `- region "Panels":`, `- region "Threads sidebar":`, `- region "<title> group":`, `- log "Conversation"`. No `banner`, no `navigation`, no `search`, and the `header` element inside `main#thread-view` maps to no landmark at all | two search fields (`Search threads`, `Search settings`) and a thread list are reachable by landmark; a screen-reader user jumps to "main" and is then 40 controls deep | medium | **open** — `apps/web/src/web/shell/shell-view.ts` (the shell is one `<main>`) and `packages/docklayout/src/ui/view.ts:1021` (the thread list is a `section aria-label="… sidebar"`, a `region`) |
| 10 | stop the transport while the page is open (manual) | `span#connection [data-status=connected]`, `title="Connection connected"`, contents `- text: connected` — no `role=status`, no `aria-live` (read from the DOM) | a lost or restored connection announces itself once ("Disconnected"), because every action then fails | medium | **open** — `apps/web/src/web/shell/chrome.ts:282-287` (`role=status` on that span is the whole fix) |
| 11 | send a message, watch what changes | `span#run-state [aria-live=polite]` goes `"Needs approval"` → `"completed"`, **and** the log gains `- paragraph: Saved. - button "Share as draft" - text: 1 other tool call` | a finished turn is announced once. Today two polite regions speak the same event: "completed", then the added subtree read as one run ("Saved. Share as draft, 1 other tool call") | medium | **open** — `apps/web/src/web/shell/thread/thread-panel-part.ts:355-364` (the run-state announcer) plus the `log` at `timeline-component.ts:414`; the second is the one to keep, the first should only announce transitions a person can act on (`manual`: whether VoiceOver actually interrupts itself here needs an ear) |
| 12 | `⌘K`, read the rows | `- option "Invite people to this thread"` next to `- option "Open Invite people to this thread"`; `- option "Ask in a side chat"` next to `- option "Open Side chat"`, `- option "Open Thread"`, `- option "Open Threads"`; and `- paragraph: Actions` inside `- listbox "Commands"` | one name per action: two rows a person cannot tell apart force letter-by-letter reading, and a `paragraph` inside a listbox is a listbox with a non-option child | medium | **open** — `apps/web/src/web/shell/palette-frame.ts` + the plugin `palette.actions` rows; the `Actions` paragraph is `apps/web/src/web/views/palette-component.ts:347` |
| 13 | the tool row of an approved call | `- button "Done Demo write voiceover session"`, and before the decision `- button "Not run Demo write voiceover session"` | "Demo write, done: voiceover session" — the outcome after the name it qualifies, not glued in front of it | low | **open** — `apps/web/src/web/views/timeline-component.ts` (`toolView`, the head's name from outcome + tool + args) |
| 14 | the onboarding card on a fresh home | `- button "✓ 9 done"` | the tick is decoration: "9 done" | low | **open** — the setup card's progress button (`apps/web/src/web/views/onboarding-component.ts`) |

Ranking note: if the list has to shrink, #14 and #13 go first, then #12; #9–#11 are the ones a real VoiceOver pass would
confirm or downgrade fastest.

## Checked and NOT a problem

- **The Settings dialog is a real dialog.** `role=dialog aria-modal=true aria-labelledby=<settings-title>`, heading
  "Settings" `[level=2]`, 30 Tabs stayed inside and Tab from its last control wrapped to its first: the trap holds, so
  #4 is only about where focus *starts* and where it *goes* on Escape. I expected the same defect as the palette and it
  is not there — the palette is the one hand-rolled overlay.
- **The conversation is a live region with a name.** `div#messages role=log aria-label="Conversation"` (implicit polite,
  additions only) — appending a turn is announced without page focus, which is why #2 and #11 are about *structure* and
  *duplication*, not silence.
- **The composer is named.** `textbox "Message"` with `/placeholder: Start a new thread` (new) or `Reply` (thread), and
  `button "Send" [disabled]` until there is text: the placeholder never stands in for the name.
- **Every switch and combobox is named and stated**: `switch "config.enabled": "On"`, `checkbox "Modified"`,
  `combobox "Sort threads"`, `spinbutton "ai-accounts.releaseTrustTimeoutMs"`, `option "watch" [selected]`.
- **The thread list is a real list**: `list "Threads"` → `listitem` → `button "…"` + `button "Thread actions for …"`, so
  the count and the item boundaries are there; #6 is only about the name inside the row.
- **The panel strip keeps its selected/unselected state**: `aria-selected`, `aria-controls`, `tabindex=0/-1` on the
  selected tab, and arrow keys/Enter/Delete are handled (read from `view.ts:638-651`); #5 is naming, not behaviour.
- **The two plugin panels I opened are honest about a missing prerequisite**: `Open Approval mode` answers with
  `- paragraph: "Open a thread first: its approval mode says whether a tool change asks before it runs."` — a sentence,
  not a dead end.
- **The rail, the separator and the phone switcher are labelled**: `tablist "Left sidebar"`, `separator "Resize the left
  sidebar"` with `aria-valuenow`, `tablist "Open panels"` on the phone.

## What worked (do not regress)

- The palette opens on `⌘K` with the caret already in `textbox "Search commands and threads"`, lists 33 rows, and
  Escape closes it and returns the caret to `textarea#message-draft`.
- `⌘K` → `Open Processes` / `Open Workspaces` / `Open Approval mode` each open a real tab (`tab "… Close …"`, tabpanel
  with the panel's own content); nothing is drawn behind an overlay.
- The approval card appears within 500 ms of the turn asking, with the tool name, the args (`voiceover session`) and the
  guard's own reason; `Approve` resumes the same run and the log gains the answer (`Saved.`) — the kernel's
  `ApprovalRequired`, not a UI-invented state.
- The setup card on a fresh home is a `region "Set up maocode"` with a `heading [level=2]`, its count ("9 of 15 done")
  and one collapsible step at a time.
- Settings lists 472 settings in one tabpanel with per-setting headings (`heading "runtime" [level=3]`) — long, but
  navigable by heading.

## Limits

- **No audible VoiceOver.** Every quoted announcement is the WebKit accessibility tree, not a recording (see the method
  section). Rows #10 and #11 are marked `manual` where only an ear decides.
- **One host, one browser**: this Mac, Playwright's WebKit 2388 at 1280×800. Not tested: real Safari with VoiceOver
  speech settings (verbosity, punctuation, "speak hints"), the phone layout at 390 px, and VoiceOver's rotor categories
  beyond landmarks/headings.
- **The fixture has no `--project`**: `up` starts `apps/web/src/dev.ts --port 0 --home …`, so the workspaces capability
  and the file tools are not registered. That is why #7's file source and the `Open Workspaces` panel read
  `OperationDenied: … is not exposed by this server`. The *message* is the finding; the denial itself is a harness
  artefact, and a second session with `--project` should re-drive the file rows.
- **Scripted turns only.** No real model, so streaming, partial answers, long turns and "does the log announce a
  streaming tail" are uncovered.
- **A tool-call turn must name `demo_write`, not `demo.write`.** Written as `demo.write` the turn fails with
  `ModelError: scripted/default produced output that does not match the request`; the operation id reaches the model
  as underscored. Not a product bug, but it cost this session three restarts and belongs in the skill's `--turns`
  recipe.

## The one thing I could not settle

Whether the missing author labels (#2) are a deliberate minimalist choice that a sighted reader also wants ("single-user
thread, of course it is you or the model"). The check that would decide it: render a thread with three human
participants (the members/co-editing fixture `apps/web/test/members-viewer.system.test.ts` uses) and read the tree — if
`author` appears only for the others, the local human and the default model are the two speakers a screen reader never
hears named, and the fix is one always-present visually-hidden label rather than a redesign.

## Follow-up orders (failing-first, disjoint)

1. **The palette becomes a dialog.** `Own: apps/web/src/web/shell/palette-frame.ts, apps/web/test/palette-focus.system.test.ts`.
   Assert: after opening, three Tabs keep `document.activeElement` inside `#palette`; `#palette` has `aria-modal="true"`;
   Escape returns focus to the element that had it before `⌘K`. Red now on the first two.
2. **The conversation names its speakers.** `Own: apps/web/src/web/timeline.ts, apps/web/src/web/views/timeline-component.ts, apps/web/test/timeline-authors.effect.test.ts`.
   Assert: the log's snapshot holds a `group`/`listitem` per turn named `/^You\b/` for the human and `/scripted\/default/`
   for the model; the turn footer's "0s" never sits in the same text node as a message.
3. **The board's names.** `Own: packages/docklayout/src/ui/view.ts, apps/web/test/board-names.effect.test.ts`. Assert the
   tab's accessible name is exactly the title (the close button stays a sibling), the tabpanel's name is the title, and
   the splitter keeps its `aria-valuenow`.
4. **Status and decisions announce themselves once.** `Own: apps/web/src/web/shell/chrome.ts, apps/web/src/web/views/run-control-component.ts, apps/web/test/a11y-status.effect.test.ts`.
   Assert `#connection` is `role=status`; the approval card is a live region holding the question and both buttons and
   takes focus when it appears; approving returns focus to the composer instead of `body`.
5. **The shell has landmarks and the new page has a heading.** `Own: apps/web/src/web/shell/shell-view.ts, apps/web/src/web/shell/thread/thread-panel-part.ts, apps/web/test/a11y-landmarks.effect.test.ts`.
   Assert `navigation` around the thread list, `search` on the two search fields, and the new-thread panel's `h1` named
   "New thread" (`getByRole('heading', { level: 1, name: 'New thread' })`). The Settings return-to-trigger (#4) rides
   with `settings-dialog.ts`, which is part of order 4's spirit but a different file: split it off if it grows.

## Reproducing

```sh
node verification/src/scratch/main.ts up --evidence /tmp/x30-evidence      # prints the web URL
export APP_URL=http://127.0.0.1:<port>
# the tree of any region, in Safari's engine:
#   webkit.launch(); page.goto(APP_URL); wait for '#connection[data-status="connected"]'
#   page.locator('body').ariaSnapshot()      (or '#palette' / '[role="dialog"]' / '[role="log"]')
node verification/src/scratch/main.ts down --dir <the dir up printed>
```

The approval card needs a tool-call turn: `cat > /tmp/turns.json` with
`[{"match":"write a note","text":["Writing."],"toolCalls":[{"name":"demo_write","params":{"text":"voiceover session"}}]},{"match":"write a note","text":["Saved."]}]`
then `up --turns /tmp/turns.json` and send a message containing "write a note".
