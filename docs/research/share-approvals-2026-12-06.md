# Share, the approval card and who approves in a shared thread (2026-12-06)

Owner round 38, items 1–3: the Share dialog "really sucks", the approval card is ugly (and has more issues than the long
temp path), and a shared thread needs permission modes. Process: `replicate-best` and `ask-rephrased` (round 1 neutral,
round 2 with the default), then `ask-council` on the final Share design. This agent could not start subagents (depth
limit), so both rounds and the council request went to the maocode lead (`session-bec16f09…`, correlation
`r38-share-approval-r1` / `-r2`), as the brief allows.

## 1. What was wrong (private notes, never sent)

| Surface       | What it showed (r38-img1, r38-img2)                                                                                                  | What goes wrong for the person                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Share         | "People with access" (owner), "Guests and links" (Lee · Commenter · Remove), one "Invite people" button that opens another panel.    | No way to change a role in place; inviting is a second panel; no link state (live, joined count, expiry); every row's only action is a red Remove.                  |
| Approval card | "Allow **Fs write**?", `default · /var/folders/_p/mx79…/outside`, `notes.txt`, `path notes.txt · content plan`, the policy sentence. | The tool's internal name, a 90-character temp path, raw argument key-values, a sentence repeating the policy; no idea what will change or how risky; no "remember". |
| Permissions   | Approvals came only from the agent's or thread's approval mode, whoever started the turn.                                            | A guest who may steer makes the sharer's agent edit files and run commands with no approval at all.                                                                 |

## 2. The neutral descriptions (round 1, sent as written)

- **A. Sharing a conversation with a coding agent**: a developer runs a long-lived agent conversation on their own
  machine and brings people in to watch and comment, to approve risky actions, or to steer. Invite by link or by name;
  levels view / comment / send / approve; links expire and can be revoked. Pain: can't tell who has access and what each
  may do, can't change a level in place, can't see whether a link is live, inviting takes several steps elsewhere.
- **B. Approving one agent action**: decide in seconds between approve once, approve and remember for this conversation,
  or reject. Data: tool, arguments (path, content or diff, command line, cwd), project folder, the policy that asked, a
  rough risk class. Pain: internal tool name, long absolute temp path, raw key-values, a sentence repeating the policy,
  no preview of what changes, no "remember".
- **C. Who must approve in a shared conversation**: everyone / nobody / by role, per conversation or per invite, with a
  sensible default; the sharer runs the machine.

Questions asked for each: 2–4 products with the best UX and why; what to copy and what to skip; the usual step-by-step
way to make it good; one idea we would not think of.

## 3. References studied

Marked _(recall)_ where the anatomy comes from memory of the product rather than a page fetched today (golden rule 19).

### Share

| Product       | Anatomy                                                                                                                                                                                                                                                                                           | Source                                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Docs   | Title "Share '<doc>'"; one "Add people, groups" field on top; "People with access" rows: avatar, name (you), email, role dropdown (Viewer / Commenter / Editor, divider, Transfer ownership, Remove access); "General access": Restricted ↔ Anyone with the link + role; footer Copy link · Done. | [Sharing basics](https://support.google.com/a/users/answer/9305685), [Stop or limit sharing](https://support.google.com/docs/answer/2494893)                                 |
| Figma         | Invite field + role ("can view" / "can edit") + Invite on one row; people list with role menus; a link row ("Anyone with the link can view") with Copy link; opening the link joins when link access allows.                                                                                      | [Accept invitations](https://help.figma.com/hc/en-us/articles/1500008023902-Accept-invitations), [Plan invite link](https://help.figma.com/hc/en-us/articles/42200195268119) |
| Notion        | Share popover: invite field with Invite button, people with role menus, "General access" row, Copy link at the bottom; Publish is a separate tab.                                                                                                                                                 | [How to share a Notion page](https://arclet.io/guides/notion/share-a-page)                                                                                                   |
| Linear / Loom | _(recall)_ Linear has no per-issue sharing (workspace members); Loom's share: a link row with access level and Copy, people below. Taken: the link row reads as one sentence with its state.                                                                                                      | _(recall)_                                                                                                                                                                   |

### Approval

| Product     | Anatomy                                                                                                                                                                                                                                                                                          | Source                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Claude Code | Prompt leads with the action and target ("Edit file notes.txt" / "Bash command" + the command), the diff or command in a box, then numbered choices: 1 Yes · 2 Yes, and don't ask again (for this command prefix / all edits this session) · 3 No, and tell Claude what to do differently (esc). | [Configure permissions](https://code.claude.com/docs/en/permissions) |
| Codex CLI   | Command or patch shown first; choices Yes (y) · Yes, always for this session (a) · No, provide feedback (n). Users expect "always for this session" to cover equivalent calls.                                                                                                                   | [openai/codex#4212](https://github.com/openai/codex/issues/4212)     |
| Cursor      | Run modes: ask, allowlist, auto-run; the inline card shows the command with Reject / Run (⌘⏎) and "Add to allowlist".                                                                                                                                                                            | [Run modes](https://cursor.com/docs/agent/security/run-modes)        |
| DSH         | _(recall)_ approval card in the timeline: tool title, the target in mono, a diff for edits, Approve / Reject, keyboard-first.                                                                                                                                                                    | live GUI, _(recall)_                                                 |

## 4. Element table

| Element                      | Best at it            | maocode before                  | Verdict                                                                                                             |
| ---------------------------- | --------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Invite where you share       | Docs, Figma, Notion   | a separate Invite panel         | **Copy**: name + role + Invite on the sheet's first row; the minted link appears inline with Copy (Loom).           |
| Role changed in place        | Docs                  | read-only role text             | **Copy**: a role select per row; "Remove access" is its last option (Docs).                                         |
| Link state                   | Docs "General access" | mixed into "Guests and links"   | **Adapt**: one "Anyone with the link" row: role · joined of max · expires in; Create link / Revoke.                 |
| Who approves others' changes | none of them          | nothing                         | **Build** (D38): a select in the sheet, three choices in plain words.                                               |
| Action-first approval title  | Claude Code           | "Allow **Fs write**?"           | **Copy**: verb + target ("Write notes.txt", "Run `pnpm test`").                                                     |
| Diff / command preview       | Claude Code, Codex    | `path notes.txt · content plan` | **Copy**: `+`/`-` lines for writes and edits, `$ command` for shell, folded after 8 lines.                          |
| Where, short                 | VS Code breadcrumbs   | 90-character temp path          | **Adapt**: `…/maocode-multiplayer-composer-mhNLut/outside`: the last two segments, full path in the title tooltip.  |
| Risk at a glance             | Cursor allowlist      | nothing                         | **Adapt**: one quiet tag: "Outside the project", "Runs a command", "Network" — none for an in-project edit.         |
| Remember                     | Claude Code, Codex    | nothing                         | **Copy** (D39): "Allow for this thread" next to "Allow once".                                                       |
| Keys                         | Claude Code, Cursor   | none                            | **Copy**: ⌘/Ctrl+Enter allows once, Esc-free (Esc closes other things): the buttons carry the keys in their titles. |
| Reject with a reason         | Claude Code, Codex    | reject only                     | **Skip for now**: the composer is right below; recorded in plans/31-deferred.md.                                    |

## 5. Default design (round 2, sent)

**Share sheet** (480 px dialog, bottom sheet on a phone; 4–6 px radii, quiet borders, no cards in it):

1. Title row: "Share" and ×.
2. Invite row: Name field · role select (Viewer, Commenter, Member, Can approve) · Invite. The minted link shows under it
   as a read-only mono field with Copy, until the sheet closes (the server never stores the code, so it can't be shown
   later).
3. People: owner first ("Owner", no control), then each person and each one-person invitation: initial tile, name, one
   muted line ("Guest · joined 2 h ago", "Invited · not joined · expires in 23 h"), a role select with "Remove access"
   last.
4. Link: "Anyone with the link" · role · "3 of 10 joined · expires in 18 h" · Revoke; with none, "Only people invited" and
   Create link (its role select beside it).
5. Others' agent changes: one select — "Ask an approver for everyone else" / "Ask unless they can approve" (default) /
   "Never ask".

**Approval card**: title "Write `notes.txt`" (verb from the tool, target in mono) with a quiet risk tag on the right;
under it "in …/composer-mhNLut/outside · Builder"; the preview block (`+ plan`); the reason line only when it adds
something the title doesn't (a guard's own words, the D38 sentence); actions right-aligned: Reject · Allow for this
thread · **Allow once** (⌘⏎).

## 6. Round 1 answers

Pending at the time of writing: the lead had not answered by the time the first revisions landed; recorded here when it
does.

## 7. Decisions

Recorded as D38 and D39 in [plans/work/multiplayer.md](../../plans/work/multiplayer.md); the Share layout and approval
card follow §5 unless round 2 or the council changes them (see §8).

## 8. Round 2 and council

Pending.
