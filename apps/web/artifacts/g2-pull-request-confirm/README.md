# Pull request confirmation: captures

The last step before a pull request goes public (`plugins/workspace-jj/src/ui/pull-request.ts`). Review used to be a
title line drawn beside the still-editable form, and Confirm read that form at press time, so the confirmation showed
less than it published and a keystroke after reading it changed what went out. Review now takes a snapshot — the trimmed
title, the body byte for byte, the thread — the form is gone while it shows, and Confirm invokes that snapshot once. Back
returns to the draft untouched.

Proven by `apps/web/test/pull-request-confirm-body.effect.test.ts` (four scenes: the preview, the single invocation, Back
and a second review, and a refusal that hands the draft back). These four cells are the same panel on the real dev app.

One fixture on one scratch instance, four cells: desktop light, phone light, desktop dark, phone dark.

| File                | Viewport | Scheme | Theme     | Actions                                                                         | Settled on                    |
| ------------------- | -------- | ------ | --------- | ------------------------------------------------------------------------------- | ----------------------------- |
| `desktop-light.png` | 1280×800 | light  | `default` | palette `Open Pull request` → `Open pull request` → fill → Continue             | `[data-pull-request-confirm]` |
| `phone-light.png`   | 390×844  | light  | `default` | the same, touch emulation                                                       | `[data-pull-request-confirm]` |
| `desktop-dark.png`  | 1280×800 | dark   | `default` | the same, after `notre config set web.theme '{"mode":"dark","name":"default"}'` | `[data-pull-request-confirm]` |
| `phone-dark.png`    | 390×844  | dark   | `default` | the same                                                                        | `[data-pull-request-confirm]` |

`confirmed-body.txt` is the confirmation's own body text, read with `innerText` in the same instance: its blank line and
line breaks survive, which is what the effect test pins on the view value with `Locator.textOf`.

The draft that was reviewed, identical in all four cells:

```
Title: Publish the confirmation body
Body:
The last step before publishing shows what it publishes.

- the title, trimmed
- the body, byte for byte
- nothing left to edit
```

## Fixture

A scratch installation (`--home` a temp dir, scripted model, no provider key), a scratch JJ project with `origin`
`https://github.com/example/project` (a name that exists nowhere) and `workspace-jj.autoWorkspace` on, so the thread's
workspace is a real JJ workspace branched from `main`. Publishing is then turned on without a credential:

1. `notre config set secret-stores.writeTo file`, then `notre secrets set GITHUB` from stdin with a dummy value — the token
   is a fixture, never a real one, and stays in that scratch home;
2. `notre config set workspace-jj.pullRequests '{"secret":"secret:GITHUB","apiBase":"http://127.0.0.1:57188"}'`, so the
   GitHub half of the forge seam sends its list call to a local stub that answers `[]` (no pull request on the branch).

No network call, no live installation, no repository URL or body that exists anywhere is captured. Only the panel's own
read succeeds; nothing is published (the capture stops before `Open pull request`).

## What this fixture could not do through `shot` alone

1. `shot` clicks but cannot type, so the draft (`#pull-request-title`, `#pull-request-body`) was filled and the review
   clicked by a one-off Playwright script against the same instance; the PNGs come from that script
   (`page.screenshot({ fullPage: true, animations: 'disabled' })`).
2. The dev entry writes its own `config.json` on every start, so the fixture's settings are written after `READY` and
   reach the app as its next plugin generation (the CLI's own note: a running web app re-reads the config). The four
   cells are therefore one `up`…`down`, one process, one home; only `web.theme` changes between the light and dark pair.
3. A phone capture is Chromium emulation at 390×844: a real device's keyboard and touch hit testing are untested here.
4. The 44 px touch targets of the two buttons are what `phoneTargets` (the panel's own class) sets; this capture shows
   them at their rendered height and does not measure them.
