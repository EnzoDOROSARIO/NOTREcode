# Sign-in requests: reading, refused and empty are three answers

Settings › Sign-in requests (`apps/web/src/web/views/islands/access-component.ts`) reads `web.accessRequests` on mount
and every two seconds. Its Model held `{ requests, busy, notice, error }`, and the view drew "Nobody is waiting to sign
in." whenever `requests` was empty — which is also what the list holds before the first read lands and after a read is
refused. So the panel claimed nobody was waiting while it was still reading, and again next to the failure alert. A
`Loaded` answer also reset `busy`, so a poll landing during a decision turned the pressed row's Approve and Deny back
on.

The Model now carries the read it is on, `read: 'reading' | 'read' | 'failed'`. `init` starts at `reading`; `Loaded`
sets `read: 'read'` and leaves `busy` alone; a list failure arrives as its own `ListFailed` message instead of sharing
`Failed` with the decisions, keeps `busy` and the rows of a list already read (only a list never read becomes
`failed`), and its message names the two-second retry and `mao web requests` as the terminal equivalent. The view:
`reading` draws "Reading sign-in requests…" in a `data-access-reading` status line, `failed` draws nothing under the
alert, and only a read, empty list says nobody waits.

The island module also split its un-provided component out, following `SkillsNoDeps`/`Skills`
(`skills-component.ts`): `AccessRequestsNoDeps` is the component, `AccessRequests` the one the island loads with
`Load`, `Approve` and `Deny` provided. `effect-ui/island-loaders.ts` still imports `AccessRequests` and
`AccessRequestsEvents`; nothing else changed there.

## Proof

`apps/web/test/h3-sign-in-requests-read.effect.test.ts` — three cases, no mocks, `// @vitest-environment happy-dom`:

1. a read in flight (`Load` left pending) says it is reading, draws no "Nobody is waiting to sign in." and no alert,
   and settles into the empty claim only once `Load` answers with an empty list;
2. a refused first read (`ListFailed`) shows `role="alert"` and no empty claim and no reading line;
3. a poll during a decision: one listed row, its Approve pressed and left pending, then the subscription's `Loaded`
   lands — the approve button still has its `disabled` attribute.

Red on the previous revision, all three assertion failures on unchanged code: the empty claim matched while reading
and next to the alert, and the approve button had no `disabled` attribute after the poll because `Loaded` reset `busy`.

## Captures

None. The h3 precedent (`apps/web/artifacts/h3-*/`) records Markdown only, and the three states above are pinned by the
effect test, which needs no browser: the reading line, the alert-only refusal and the busy row are the rendered facts,
not a claim a screenshot could add.
