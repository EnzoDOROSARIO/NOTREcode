# Past sessions: a detail read belongs to the request that asked for it

Work order HH2 (batch H3). Own: `apps/web/src/web/views/islands/past-sessions-component.ts`,
`apps/web/test/past-session-detail-race.effect.test.ts`, this folder.

## The race

`sessions.show` runs as the Effect UI Command `ShowSession` with `mode: 'switch'`, which interrupts an earlier run
only when a new run of the same group replaces it. Three paths issue no replacement:

1. **Close.** A row pressed again, or a Back whose URL names no `session`, clears the open id and issues no read. The
   read already in flight is never cut, and its page landed in the Model as if the reader had stayed: `session` and
   `messages` were stored under a closed panel.
2. **Back and then open another session.** Same hole with the old page arriving after the Model named a different
   session: `detailView` draws whatever `messages` holds for the row that is open, so a page read for A could be drawn
   under B.
3. **Load more, twice.** The press had no record that a page was already on its way, so a second press asked for the
   same offset again; `switch` cut the first read (interrupted work) rather than the second press doing nothing.

Failures had the same shape: a failed read from a session the reader had left wrote the panel's `error`, so the section
showed a failure for a transcript nobody was reading.

## The fix

The Model now records the page offset Load more reserved (`more`), and every answer is matched to the request that
owns it:

- `Loaded` applies only when `session.id === model.open`, and only when it answers the outstanding request: no first
  page while one is already stored (`model.session !== null`), no next page without a reserved offset
  (`model.more === null` → drop).
- `ClickedMore` reserves the offset it asks for and issues nothing while a page is outstanding.
- Closing (`opened(model, '')`) drops the reservation and clears `busy`, so nothing is left waiting.
- A new `DetailFailed({ id, message })` carries the session the read named; the reducer shows it only while that
  session is open (`Failed` stays the search's and the import's message).

The URL contract is unchanged: the typed `session` parameter still names the open session, and no transcript content
enters the URL.

## Evidence

Red, on unchanged code (`pnpm exec vitest run apps/web/test/past-session-detail-race.effect.test.ts`):

```
FAIL … a page for a session Back has closed stays out of the section
  assert.isNull(s.model.session)   → received the claude:abc summary
FAIL … two Load more presses before the page lands ask for one page and append it once
  assert.lengthOf(s.interrupted, 0) → 1   (the second press interrupted a read that had to run)
Tests  2 failed (2)
```

Green, after the reducer change (same command, same file):

```
✓ |unit| apps/web/test/past-session-detail-race.effect.test.ts (3 tests)
✓ |unit| apps/web/test/past-sessions.effect.test.ts (4 tests)        (seam: the existing scenes, unchanged)
✓ |unit| apps/web/test/url-state-views.test.ts (17 tests)            (the Back and reload story)
✓ |unit| apps/web/test/url-state-surfaces.test.ts (12 tests)
✓ |unit| apps/web/test/islands-registry.test.ts (7 tests)
```

Also run on the assigned host: `node --run typecheck` (affected: `@notrecode/web`), `node --run lint` (0 errors, every
warning rule within its cap, no new finding), `node --run fmt:check` (4301 files formatted).

## 390 px proof: pending, not faked

The four PNGs this order names (`desktop-light.png`, `desktop-dark.png`, `phone-light.png`, `phone-dark.png`) are not
written here: the assigned host runs no browser and no scratch instance, and the pictures are evidence, so they are
left out rather than copied from the pre-fix captures. What to capture, on a host that can:

- `NOTRECODE_SCREENSHOTS=1 pnpm exec vitest run apps/web/test/islands.system.test.ts --project system` refreshes the
  section's existing evidence (`plugins/sessions/artifacts/past-sessions-02-hits-desktop.png`, both viewports) from the scripted archive.
- The phone pass asserts the 44 px targets already (`pastSessionsActions` in that test: the search, the row, Import,
  Load more); the detail block and its two buttons are the parts this change touches, so check them at 390 × 844 in
  both schemes.

A scene matrix cell (1280/390 × light/dark) needs a past-sessions sandbox scene, which this order's Own does not
include.
