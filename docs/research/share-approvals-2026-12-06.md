# Share, the approval card and who approves in a shared thread (2026-12-06)

Owner round 38, items 1–3: the Share dialog "really sucks", the approval card is ugly (and has more issues than the long
temp path), and a shared thread needs permission modes. Process: `replicate-best` and `ask-rephrased` (round 1 neutral,
round 2 with the default), then `ask-council` on the final Share design. This agent could not start subagents (depth
limit), so both rounds and the council request went to the NOTREcode lead (`session-bec16f09…`, correlation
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

| Element                      | Best at it            | notrecode before                | Verdict                                                                                                              |
| ---------------------------- | --------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Invite where you share       | Docs, Figma, Notion   | a separate Invite panel         | **Copy**: name + role + Invite on the sheet's first row; the minted link appears inline with Copy (Loom).            |
| Role changed in place        | Docs                  | read-only role text             | **Copy**: a role select per row; "Remove access" is its last option (Docs).                                          |
| Link state                   | Docs "General access" | mixed into "Guests and links"   | **Adapt**: one "Anyone with the link" row: role · joined of max · expires in; Create link / Revoke.                  |
| Who approves others' changes | none of them          | nothing                         | **Build** (D48): a select in the sheet, three choices in plain words.                                                |
| Action-first approval title  | Claude Code           | "Allow **Fs write**?"           | **Copy**: verb + target ("Write notes.txt", "Run `pnpm test`").                                                      |
| Diff / command preview       | Claude Code, Codex    | `path notes.txt · content plan` | **Copy**: `+`/`-` lines for writes and edits, `$ command` for shell, folded after 8 lines.                           |
| Where, short                 | VS Code breadcrumbs   | 90-character temp path          | **Adapt**: `…/notrecode-multiplayer-composer-mhNLut/outside`: the last two segments, full path in the title tooltip. |
| Risk at a glance             | Cursor allowlist      | nothing                         | **Adapt**: one quiet tag: "Outside the project", "Runs a command", "Network" — none for an in-project edit.          |
| Remember                     | Claude Code, Codex    | nothing                         | **Copy** (D49): "Allow for this thread" next to "Allow once".                                                        |
| Keys                         | Claude Code, Cursor   | none                            | **Copy**: ⌘/Ctrl+Enter allows once, Esc-free (Esc closes other things): the buttons carry the keys in their titles.  |
| Reject with a reason         | Claude Code, Codex    | reject only                     | **Skip for now**: the composer is right below; recorded in plans/31-deferred.md.                                     |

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
something the title doesn't (a guard's own words, the D48 sentence); actions right-aligned: Reject · Allow for this
thread · **Allow once** (⌘⏎).

## 6. Round 1 answers

None arrived from the NOTREcode lead (`session-bec16f09…`, idle) during the session: round 1 (`r38-share-approval-r1`,
12:12) and round 2 with the default plus a council request (`r38-share-approval-r2`, 12:33) both sit in its inbox. This is
recorded as missing, not as agreement (golden rule 19). The web-ux lead steered the Share layout mid-session (§7).

## 7. The web-ux lead's steer (12:48), and what changed

"How do I quickly invite someone or share a thread?" took the Invite panel, a modal with Role / Can approve / Target /
Name, a second modal with the link and QR, and a card list with Revoke. The steer, taken as written: Share → one sheet;
Copy link on top with a role and an anyone / invited toggle; Invite by name below; people and links with role changes and
Remove inline; QR behind a small button; invite in one or two clicks; fold the Invite panel in; a two-browser test of
the two-click invite and join. Changed from §5: the link row moved to the top and gained the who-it-lets-in choice and
Copy link (which mints and copies in one click); the minted link copies itself; the QR button sits beside the minted
link; live links joined the people list; the Invite panel, its PanelKind, its island and its two scene tests were removed.

## 8. Decisions

Recorded as D48 (who approves), D49 (allow for this thread), D50 (the approval card) and D41 (Share) in
[plans/work/multiplayer.md](../../plans/work/multiplayer.md); deferrals (reject with a reason, per-person policy, a command
prefix allow-list) in [plans/31-deferred.md](../../plans/31-deferred.md).

## 9. Side by side

| Reference                  | notrecode before (r38-img1, r38-img2)                        | notrecode now                                                                                             |
| -------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Docs / Figma share         | owner, "Guests and links", red Remove, Invite people → panel | `apps/web/artifacts/scene-invites-populated-1280-dark.png`, `scene-invites-phone-390-dark.png`            |
| Claude Code / Codex prompt | "Allow **Fs write**?", temp path, key-values                 | `apps/web/artifacts/multiplayer-approval-desktop-03-bound.png`, `multiplayer-approval-phone-01-asked.png` |
| (none: D48 is ours)        | —                                                            | `apps/web/artifacts/share-permissions/desktop-02-asked.png`, `phone-02-waiting.png`                       |

Gaps left on purpose: the sheet's title does not name the thread (Docs' "Share 'Retries'"; `threads.access` carries no
title); a guest's page that joined after the call was asked has no preview (its call row arrives without the approval's
call id), it reads "Write a file" with the answers; a link code cannot be shown again once the sheet closes.

## 10. Council

Not convened: this agent could not start subagents, and the council request to the NOTREcode lead got no answer in the
session. The Share design should get one before it is called final; the request (`r38-share-approval-r2`) has the whole
default.

## 11. Round 40: presence and follow (2026-12-06, afternoon)

The owner on the "2 watching" pill and the "Following Bea · Stop" toast (r40-img3, r40-img4): good idea, ugly and
impractical. Round 1 went to the NOTREcode lead (`r40-presence-follow-r1`, neutral: see who is here and where, follow one,
stop and know you stopped); no answer came in the session, recorded as missing. References, checked today:

| Element              | Best at it                                                                                                                                                                                                                                             | notrecode before               | Verdict                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------- |
| Who is here          | Figma, Zed title bar, Google Docs: an avatar stack in each person's colour                                                                                                                                                                             | "2 watching" pill + initials   | **Copy**: avatars only, colours from profiles, list behind a chevron      |
| Start following      | Zed ("click on their avatar", [docs](https://zed.dev/docs/collaboration/channels)), Google Docs (avatar → their cursor)                                                                                                                                | a row in a popover list        | **Copy**: a press on the avatar; the list's rows too                      |
| Show that you follow | tldraw (coloured border round the canvas, [docs](https://tldraw.dev/sdk-features/user-following)), Figma ("Stop following" at the top of the canvas, [help](https://help.figma.com/hc/en-us/articles/360040322673-Follow-along-with-observation-mode)) | a corner toast                 | **Copy**: a 2 px frame in their colour, a name tab with × on its top edge |
| Stop                 | tldraw, Figma: any own input; Zed: press the avatar again                                                                                                                                                                                              | own input, then a Resume toast | **Copy** all three plus Escape; **skip** Resume (the frame going says it) |

Decision D42 in [plans/work/multiplayer.md](../../plans/work/multiplayer.md).

## 12. Council, round 40 (Opus seat only)

The web-ux lead ran the council through the CLIs on Share and presence as built (`mrpvkltt`); only the Opus seat answered
(confidence 7/10), the Sol and Flash routes failed, so this is one opinion, not a council verdict. Verbatim:

> OUGABOUGA. Design good bones. Some parts tangled. Squares wrong for people.
>
> ## SHOWCASE
>
> **A. What's right**
>
> 1. ✓ One Share entry point with inline role change and Remove. Same as Figma, Google Docs and Notion.
> 2. ✓ Click an avatar to follow, coloured frame, any own input stops it. Same as Figma and Zed.
> 3. ✓ 44 px avatar stack on phone. Good tap size.
> 4. ✓ Sharer keeps full access. Nobody can lock out the owner.
>
> **B. What's wrong**
>
> 1. ⚠ "Copy link" mixes three things: copying, role, and who can open it. Google Docs splits this. A "General access" row sets Restricted or Anyone, plus a role. Copy link only copies.
> 2. ⚠ The roles don't say what matters. With AI agents, the risky power is prompting agents and approving their tool runs. "Member" hides that.
> 3. ⚠ Approval policy per share, "by role", is too complex for a popover. Move it to conversation settings with a default: approval required for everyone except the owner.
> 4. ⚠ Squares go against the convention. Figma, Docs, Notion and Linear use circles for people. Squares usually mean an org or a bot.
> 5. ⚠ "Follow" in a chat is unclear. The frame must sync something real: scroll position, open tab, diff, terminal.
>
> **C. Top 5 changes**
>
> 1. Split the popover into General access (Restricted / Anyone with link, plus role), the people list, and a separate Copy button.
> 2. Name roles by what they allow: View / Comment / Prompt agents / Owner. Mark people who need approval with an inline badge.
> 3. Use circles for people and squares for agents. Show agents in presence too, with a status (running, waiting for approval).
> 4. Add link controls: expiry, reset link, access requests, a who-has-access list. Removing a link also kills sessions opened through it.
> 5. Follow feedback: tell people "Bea is following you", add a Figma-style "Spotlight me" that asks everyone to follow, and show "Bea is writing a prompt" to avoid two people prompting the agent at once.
>
> **D. Circles vs squares**
>
> 1. Circles for people, squares (6 px corners) for agents. The shape tells human from AI at 24 px. Colour alone fails for colour-blind users, so add initials.
>
> **E. Idea you'd miss**
>
> 1. **Follow an agent.** Click the agent's square and watch its live work: files it opens, diffs, terminal. Zed does this. In an agent app it is likely the main use of follow, more than following humans.
>
> Confidence: 7/10. The comparisons come from memory of each product's UI. Exact details may have changed by now.
>
> ## FEEDBACK NEEDED
>
> 1. Can guests who joined by link prompt agents, or only invited people?

What was applied, as new revisions on top of `mrpvkltt`: Share split as Docs (General access, people, a plain Copy link;
D44); roles named by what they allow (View, Comment, Prompt agents, Owner) with a "Needs approval" mark (D44); the policy
moved to the thread's settings with the default "everyone but the owner" (D39); circles for people, 6 px squares for
agents with their status (D45); following an agent's live work and "Bea is following you" (D46). Deferred: link expiry,
reset link, access requests, Spotlight and "is writing a prompt" (plans/31-deferred.md). The seat's question ("can guests
who joined by link prompt agents?") is answered by the link's role: only a link given Prompt agents can.
