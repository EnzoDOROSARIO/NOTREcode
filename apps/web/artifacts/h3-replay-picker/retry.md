# The replay picker retries: evidence

Until this change, one unreadable file ended the replay page. `pickFile` (`apps/web/src/web/replay/page.ts`) rejected when
`File.text()` failed, and `mountReplayPage` answered any rejection from it with `fail`: the picker was replaced by the static
"This replay cannot be opened" page, which has no input, so the person had to reload and start over — and the `change`
listener stayed on the input it had left behind.

Now the two failures are apart. A file the browser refuses to hand over is the picker's own, retryable: the input keeps its
place, an `#replay-file-error` paragraph (`role="alert"`) says `${file.name} could not be read. Choose another .notrereplay
file.`, the same paragraph is reused instead of duplicated on a second failure, `input.value` is cleared so the next pick is
the next file, and focus returns to it. The archive's own failures — a served `?replay=<url>` that did not answer, a
`.notrereplay` that does not decode — still draw the static page, unchanged. The listener is now the named `onChange`, and the
`AbortSignal` `Effect.tryPromise` passes to its thunk removes it: closing the page no longer leaves an input listening.

Proven by `apps/web/test/h3-replay-picker-retry.system.test.ts` on the real app (scripted model, no tokens, phone viewport
390×844 with touch), one dev process and Chromium:

1. `File.prototype.text` is replaced for exactly one call and rejects, as a locked or revoked file does.
2. The first `setInputFiles(fixtures/replay/thread-turn.notrereplay)` leaves `#replay-file` visible and focused, with
   `#replay-file-error` reading the sentence above — no `#replay-error` page, no page error logged.
3. The same file picked again — the browser's own `text` this time — opens the player: `#replay-banner` is drawn and the
   position stands on the recording's first waypoint, `1/3 · UpdatedDraft`.

Red before the fix, green after:

```
# on 0264f20d1, unchanged code
FAIL apps/web/test/h3-replay-picker-retry.system.test.ts > web: replay picker retry
     > an unreadable file keeps the picker, and the next file opens the player
TimeoutError: locator.waitFor: Timeout 5000ms exceeded.
  - waiting for locator('#replay-file-error') to be visible
```

No screenshot: the change is a transient error state and a retry, and the picked-file surface it returns to is already
pictured in `apps/web/artifacts/replay-*.png` (`replay.system.test.ts`). `apps/web/test/replay.system.test.ts` and
`apps/web/test/replay-phone.system.test.ts` stay green, so the served-URL and decode error pages are untouched.
