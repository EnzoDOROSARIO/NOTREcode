# Sessions: the signed-out row leaves the list at once (h3-4)

`SessionsNoDeps` (`apps/web/src/web/views/islands/sessions-component.ts`) applies the id a successful `web.revoke`
answers to the visible list, so Settings › Sessions stops calling the ended browser "This device" before the outer
page's sign-in check runs. Other browsers stay listed, and an older `web.sessions` answer that still lists the ended row
cannot put it back.

## The defect, as it was

| Step        | Before                                                                            | After                                                                                                   |
| ----------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `SignedOut` | `signedOut: true`: the success copy drew, the row it names stayed in the list     | keeps the id, removes that row from `sessions`, and draws the success copy                              |
| `Loaded`    | wrote the answer's `sessions` as they came, so a stale answer resurrected the row | drops the ended id from the answer, keeps every other live row                                          |
| model       | `signedOut: boolean`                                                              | `signedOutId: string \| null`: one source of truth for the status copy, the actions and the list filter |

The success copy is the sole self-session status: the `#sessions-current` note and both sign-out actions are hidden by
the same `signedOutId`, and no row carries `data-session-self="true"` any more. Nothing else moved: the id
`SignOutThisDevice` revokes, the confirmation step, the other rows, access policy and the lifetime settings are
unchanged.

## Red, on the unchanged component

`pnpm exec vitest run apps/web/test/h3-signed-out-row.effect.test.ts`:

```
 × scene: the signed-out row is gone, the other browser stays, and the success copy is the only status
   HtmlScene.expect([data-session="Bq3n0nS6h1m2m4z8Kk0Q"]).toBeAbsent(): 1 elements match
 × story: an older load result that still lists the ended row does not bring it back
   AssertionError: the ended row leaves the list the moment the revoke answers:
     expected [ 'Bq3n0nS6h1m2m4z8Kk0Q', 'Zt7Qq0m2n4p6r8s0u2w4Y' ] to deeply equal [ 'Zt7Qq0m2n4p6r8s0u2w4Y' ]
```

The second branch on its own, with `SignedOut` filtering in place and `Loaded` still writing the answer as it came
(the intermediate state between the two commits):

```
 ✓ scene: the signed-out row is gone, the other browser stays, and the success copy is the only status
 × story: an older load result that still lists the ended row does not bring it back
   AssertionError: a stale answer never resurrects the ended row:
     expected [ 'Bq3n0nS6h1m2m4z8Kk0Q', 'Zt7Qq0m2n4p6r8s0u2w4Y' ] to deeply equal [ 'Zt7Qq0m2n4p6r8s0u2w4Y' ]
```

## Green after the change

```
 ✓ apps/web/test/h3-signed-out-row.effect.test.ts (2 tests)
 ✓ apps/web/test/sessions.effect.test.ts (4 tests)
```

The scene case drives the real interaction: `Loaded` with A (current) and B, click "Sign out this device", click
"Sign out", `SignedOut({ id: A })`, then asserts A's row is absent, `[data-session-self="true"]` is absent, B's row is
still there, the success copy is visible and the sign-out button is gone. The story case sends `SignedOut({ id: A })`
and then a delayed `Loaded` with A and B: A stays absent, B stays listed.

## Phone proof

390 px is the same panel: one column, the rows and the success note wrap inside `settingsPanel`, no fixed width and no
element added or removed at that width. What the phone reader sees is decided by the DOM assertions above, so the proof
is the scene case rather than a second layout path: after the revoke answers, the panel's only status about this device
is `#sessions-signed-out` ("This device is signed out. This page shows the sign-in screen within five seconds, and
`notre web login` mints a fresh link."), with no `data-session-self="true"` row and no sign-out action beneath it.

## Captures

Not committed on this host: its dispatch allows the focused test files and the lint/format checks only, never a build
or a browser, so no capture was taken. The four cells this order owns (`desktop-light.png`, `desktop-dark.png`,
`phone-light.png`, `phone-dark.png`, 1280×800 and 390×844 on one scripted fixture, light and dark) still have to be
captured on the verify host from the scratch instance (`node verification/src/scratch/main.ts`), on a page whose own
session signed in from a login link, after the confirmation's "Sign out" and the `SignedOut` answer. Until then this
directory holds the DOM proof above and no picture.
