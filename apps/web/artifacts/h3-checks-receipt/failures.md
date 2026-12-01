# Checks: Ask to fix belongs to one receipt (Q57)

`ChecksCardNoDeps` (`plugins/project-checks/src/ui/results-card.ts`) keys the one ask a person makes about a failure by
the receipt it is a question about. Before this change the key was the check and the failure index alone, so the card
could not tell one run's failure from another's.

## The defect, as it was

| Step          | Before                                | After                                                                         |
| ------------- | ------------------------------------- | ----------------------------------------------------------------------------- |
| key           | `test:0`                              | `rc-1:test:0`                                                                 |
| `failureView` | `result` + `failure` + `index`        | also `receiptId`, which `checkView` passes from `receipt.id`                  |
| `FixAsked`    | `` `${checkId}:${index}` ``           | `` `${$.model.receipt?.id ?? ''}:${checkId}:${index}` ``                      |
| `Loaded`      | kept `asking` as it was               | `asking: $.model.receipt?.id === receipt.id ? $.model.asking : null`          |
| `Fixed`       | always `asking: null, error: ''`      | adds the key to `asked`; clears `asking`/`error` only for the key being asked |
| `FixFailed`   | always `asking: null, error: message` | settles only the key being asked; a foreign key changes nothing               |

So after a Run again produced `rc-2`, its `test:0` failure drew `Sent`, disabled, inherited from `rc-1` — and a late
`rc-1` settlement cleared `rc-2`'s `asking`. Nothing a person can press changed: no auto-start, no change to `Run
again`, and what Ask to fix posts is the same text (`ChecksCardCopy.fixText`).

## Red, on the unchanged card

`node_modules/.bin/vitest run plugins/project-checks/test/h3-checks-receipt-identity.effect.test.ts`:

```
 × scene: receipt B's failure is askable after A's was sent, and A's late settlement leaves B alone
   HtmlScene.expectExact: expected checks-card/AskToFix({"key":"rc-1:test:0",…});
   pending: checks-card/AskToFix({"key":"test:0",…}) [running]
 × scene: within one receipt a sent failure stays Sent
   HtmlScene.expectExact: expected checks-card/AskToFix({"key":"rc-1:test:0",…});
   pending: checks-card/AskToFix({"key":"test:0",…}) [running]
```

## Green after the change

```
 ✓ plugins/project-checks/test/h3-checks-receipt-identity.effect.test.ts (2 tests)
 ✓ plugins/project-checks/test/ui.effect.test.ts (12 tests)
```

The first scene is the whole path: click `[data-failure-action="ask"]` on `rc-1`, keep that post in flight
(`keepPending`), click `Run again` → `Run the checks` and answer `RerunChecks` with a receipt `rc-2`, and the button
reads `Ask to fix`, enabled — while `rc-1` is the receipt that was asked about. The old receipt's `Fixed` then lands:
the button still reads `Ask to fix`, enabled, and pressing it asks about `rc-2:test:0` with `rc-2`'s own text. The
second scene keeps the single-receipt state: one press reads `Asking…`, its `Fixed` reads `Sent`, disabled.

## Phone proof

390 px changes nothing here: the card's columns wrap (`apps/web/DESIGN.md`, Phone 2) and the Ask to fix button is the
same 44 px control in both widths. The proof is the DOM state above, because the state is the model's, not the layout's.

## Captures

Not committed on this host: its dispatch allows the focused test files and the lint/format checks only, never a browser
run. `apps/web/test/checks-card.system.test.ts` still draws the card at 1280 and 390 px over one scripted fixture and
does not reference the ask key; the two frames this order would add (a rerun's fresh failures, and `Sent` within one
receipt) need the verify host's scratch instance (`node verification/src/scratch/main.ts`).
