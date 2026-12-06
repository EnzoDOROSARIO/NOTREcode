# Small add-flows: modal dialog or popover (owner round 37, item 7), 2026-12-06

The owner, on Add a machine… (r37-img8): the centred modal with a dimmed backdrop "feels like a confirm"; should it
be a popover, like the composer's MCP servers popover (r37-img9)? Asked to run `ask-rephrased` and `ask-council`,
then build.

## Status: lead decision, council pending

1. Round 1 (neutral need, no default) went to the maocode lead (session bec16f09, `dshx_comm_send`, correlation
   `r37-small-add-flow-container`) at 11:58; no answer by 12:13.
2. This helper could not start subagents (delegation depth 0), so the council was handed to the web-ux lead, whose 12
   child slots were all busy. The web-ux lead decided instead (below) and will run the three seats (Opus, GPT Sol,
   DeepSeek Flash) with the same prompt when a slot frees, sending any disagreement as a follow-up.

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
| maocode's own MCP servers popover (r35)      | The composer popover; Add and Edit replace the list in place (Raycast's push), the draft under it never moves | `docs/research/mcp-servers-composer-2026-12-06.md`, council of three, 2026-12-06 |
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
   (`threadView.cloneDraft`). The container's classes live once in `@maocode/web-plugin/design` (`anchoredPanel`);
   the MCP servers popover still carries its own copy (moving it would retake its scene captures: a follow-up).
   Pictures: `apps/web/artifacts/tabs/{desktop-launcher-new-project,phone-clone-sheet}.png`.
3. The tailscale parse failure the dialog showed (r37-img8) was the CLI wrapper keeping only the last 4 KB of a 15 KB
   status JSON: fixed in `plugins/tailscale/src/cli.ts` with the macOS app's real output as a redacted fixture.
