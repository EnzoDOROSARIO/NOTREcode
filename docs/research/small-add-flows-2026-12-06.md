# Small add-flows: modal dialog or popover (owner round 37, item 7), 2026-12-06

The owner, on Add a machine… (r37-img8): the centred modal with a dimmed backdrop "feels like a confirm"; should it
be a popover, like the composer's MCP servers popover (r37-img9)? Asked to run `ask-rephrased` and `ask-council`,
then build.

## Status: lead decision, confirmed and refined by the council

1. Round 1 (neutral need, no default) went to the NOTREcode lead (session bec16f09, `dshx_comm_send`, correlation
   `r37-small-add-flow-container`) at 11:58; no answer by 12:13.
2. This helper could not start subagents (delegation depth 0), so the council was handed to the web-ux lead, whose 12
   child slots were all busy. The web-ux lead decided instead (below) and will run the three seats (Opus, GPT Sol,
   DeepSeek Flash) with the same prompt when a slot frees, sending any disagreement as a follow-up.
3. The council ran through the CLIs at 12:50 (two seats; the Opus seat did not answer): both agree with the default
   and refine it (below).

## The neutral description sent (round 1)

A developer uses a coding-agent web app from a laptop browser and sometimes a 390 px phone. Below the message box is
a row of small pickers (folder, branch mode, which computer runs the agent). The "which computer" picker's last row
starts a small flow to connect another of their computers: computers already connected with an online dot, computers
detected on their private network to pick in one click, and a field for an address or a one-use pairing link that is
tested automatically, then a name, then one "connect" press that stays the person's decision. Similar small
add-flows: add a tool server, clone a repository, add an account. Today a centred modal with a dimmed backdrop, title,
error banner and Cancel / primary buttons; the person says it feels like a confirmation dialog. Constraints: 44 px
targets, keyboard only, 4–8 px radii, a connect that may take seconds and fail, typed input never lost to an accidental
outside click. Questions: which container (centred modal, anchored popover, in-menu sub-page, side sheet, settings
page), on a phone too; which 2–4 products to copy; the rules of thumb; one idea we would not think of.

## References (this helper's own pass)

| Product                                      | How a small add starts from a picker                                                                          | Source                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| notrecode's own MCP servers popover (r35)    | The composer popover; Add and Edit replace the list in place (Raycast's push), the draft under it never moves | `docs/research/mcp-servers-composer-2026-12-06.md`, council of three, 2026-12-06 |
| VS Code Remote-SSH "Add New SSH Host…"       | The last row of the host quick pick turns the same quick pick into the next input step; Escape leaves         | _(recall)_                                                                       |
| Raycast                                      | Actions push a view in the same window; Escape pops back                                                      | _(recall)_                                                                       |
| Linear "Create new label" in a label menu    | The creation happens in the dropdown itself, anchored where the person looked                                 | _(recall)_                                                                       |
| Slack "Add channel", GitHub "New repository" | Modal or page: for flows with several decisions and consequences, not a one-field add                         | _(recall)_                                                                       |

Rule of thumb they share: a modal centres attention and blocks the page, which suits a decision with consequences;
a short add launched from a control stays where the control is, so the person keeps their place and their draft.

## Decision (web-ux lead, 2026-12-06, council pending)

1. An anchored popover that grows from the "which computer" chip on a desktop, in the MCP servers popover's
   container; a bottom sheet on a phone.
2. No dimmed backdrop on a desktop. A press outside closes it and keeps what was typed: the next open restores the
   draft. Escape closes; Enter tests, then connects; connecting stays a person's press.
3. Errors read inline under the field they are about, with the next step.
4. The other small add-flows that share it use the same container (MCP servers already does).

## Built

1. `apps/web/src/web/views/add-machine-dialog.ts`: the kit's Popover anchored on the Runs on chip, never beside it
   (`fallbackAxisSide: 'none'`, the body scrolls in the room above or below); header with ✕, footer with the one
   action, no Cancel. `Closed.draft` carries what was typed; the page keeps it (`threadView.machineDraft`,
   `views/add-flow-drafts.ts`) and a pairing clears it. Pictures: `apps/web/artifacts/add-machine-{suggestions,checks}-{desktop,phone}.png`.
2. `plugins/workspace-jj/src/ui/clone-dialog.ts`: Clone a repository… in the same container, hanging from the folder
   chip (the Setup page's folder picker there); the repository and a typed folder survive a dismissal
   (`threadView.cloneDraft`). The container's classes live once in `@notrecode/web-plugin/design` (`anchoredPanel`);
   the MCP servers popover still carries its own copy (moving it would retake its scene captures: a follow-up).
   Pictures: `apps/web/artifacts/tabs/{desktop-launcher-new-project,phone-clone-sheet}.png`.
3. The tailscale parse failure the dialog showed (r37-img8) was the CLI wrapper keeping only the last 4 KB of a 15 KB
   status JSON: fixed in `plugins/tailscale/src/cli.ts` with the macOS app's real output as a redacted fixture.

## Council round 1 (neutral prompt), answers as they came

Run by the web-ux lead through the providers' CLIs, read-only, with the round-1 description above.

### GPT Sol: 9/10

> OUGABOUGA
>
> ## SHOWCASE
>
> 1. **Laptop and phone.** Open **Connect a computer** as a subpage with **Back** inside the picker’s anchored popover. Give the form a named, nonmodal dialog role. At 390 px, use a scrollable bottom sheet with **Connect** reachable while the keyboard is open. Use 44 × 44 px targets and 4–8 px radii. Move focus into the form on entry and return it to the picker on Escape. Keep the draft in memory across Back, Escape, and outside clicks. One click on a discovered computer prefills the form. Auto-check pasted addresses and links. Redeem links and start pairing on **Connect**. Announce progress and show the next step beside any error.
>
> 2. **Products to borrow from.**
>    1. **VS Code Remote–SSH.** Copy saved hosts and an add action in one picker. Skip SSH command syntax and config-file prompts.
>    2. **Raycast.** Copy keyboard-friendly navigation from list to form. Skip reliance on shortcut chords.
>    3. **Tailscale.** Copy recognizable machine names and online status. Skip the admin-table layout.
>
> 3. **Container rule.** Use a popover for a short task tied to one control, with progress and retry in place. Use a centered modal when the rest of the app needs to pause for a decision. Use a side sheet when setup needs more room and the composer should stay visible. Use settings for ongoing management.
>
> 4. **Check the folder before the next run.** When the newly paired computer is selected, check whether it can open the composer’s current folder. If the folder is unavailable, offer **Choose folder** beside the picker.
>
> **Confidence 9/10.** Product examples are from recollection.

### DeepSeek Flash: 8/10

> OUGABOUGA. Knowledge only. No commands run.
>
> 1. **Container.** Anchored popover from the picker. It pick parameter, not make decision. Inside: source list → name → Connect, back arrow in popover header, no dim backdrop. Outside click close to picker, typed message stay. Connect slow or fail? Close on press, show progress on picker row itself. Phone 390px: same steps as bottom sheet, near-full height, 44px rows, sticky Connect. Settings page only for managing/removing computers.
> 2. **Products.** Tailscale add-device: copy online dots, one-use pairing/auth link, errors naming next step; skip docs-heavy copy. Linear pickers: copy in-menu sub-page with back chevron, keyboard-first, small radii; skip menu density. VS Code Remote / Codespaces connect: copy progressive status and retry; skip blocking spinner.
> 3. **Rules.** Popover when ≤3 steps, reversible, edits current object, no destructive commit. Modal when new top-level object, focused reading, multi-field validation, or destructive confirm. Sheet/page when >4 fields or >2 steps. Never modal for flow launched from inline picker; never modal over typed input.
> 4. **Idea.** Make connect a background job, not dialog. Press Connect, flow collapse to task chip in picker row, person keep typing, result arrive as toast/inbox item with retry deep-link. Slow failure never trap them mid-flow; pairing link can also become QR for phone→laptop.
>
> Confidence: 8/10 (strong on interaction pattern; weaker on exact product details).

## Decision after the council (web-ux lead, 2026-12-06)

Both seats agree with the anchored popover and refine it; all four refinements adopted:

1. "Connect a computer" is a sub-page of the picker with a Back arrow, in the picker's anchored popover (a non-modal
   dialog), not a second floating surface. Phone: a scrollable bottom sheet whose Connect stays reachable with the
   keyboard open.
2. The draft stays across Back, Escape and a press outside; a discovered computer prefills the form in one click.
3. (Flash) Connect is a background job: the flow collapses into the picker's row, the person keeps typing, and the
   result arrives in place (or in the inbox, with a Retry deep link).
4. (Sol) Once the new computer is picked, check that it can open the composer's current folder; if it cannot, offer
   Choose folder beside the picker.

Rules recorded: a popover for a short task tied to one control (at most three steps, reversible, no destructive
commit); a centred modal only to pause the app for a decision; never a modal over typed input. The same container for
the other small add-flows.

## Built after the council

1. Back: Add a machine… and Clone a repository… carry a ← in their header that returns to the picker they came from
   (Runs on, the folder picker) with the draft kept. The flows stay their own popover anchored on the picker's chip
   rather than a page inside the kit Menu: same place and grammar, without rebuilding the menus as popovers.
2. Background Connect: Add machine hands the pairing to the page (`ThreadViewMessage.ConnectMachine`, `servers.add`);
   the form closes, the Runs on chip reads "Connecting box…" with a pulsing dot, then the machine is picked, or the chip
   reads "Retry box" with a red dot and a press opens the form again with the refusal under the fields and the draft
   in them. Pictures: `apps/web/artifacts/add-machine-refused{-chip,}-{desktop,phone}.png`.
3. Folder check (Sol): a newly paired computer keeps the page's folder when its `projects.browse` answers that folder;
   otherwise the folder clears and a Choose folder button sits beside the folder chip until a folder is chosen
   (reducer-tested; no picture: a browser run would need a second paired server).
4. Not built: the inbox item with a Retry deep link (the result arrives in place, which the decision allows), and a QR
   for the pairing link (Flash's aside).
