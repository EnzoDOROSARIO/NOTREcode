# Settings › Session read states

The Session island (`apps/web/src/web/views/islands/session.ts`) reads the stored session and this browser's own row of
`web.sessions` before it can say anything about the expiry. Three states come out of that one read, and each has one
thing to say:

| State           | Element            | Text                                                                            |
| --------------- | ------------------ | ------------------------------------------------------------------------------- |
| reading         | `#session-reading` | `Reading this browser’s session…` (role `status`)                               |
| read, no id     | `#session-unknown` | the expiry is not known here, so it cannot be extended — plus `notre web login` |
| read, with data | `#session-expiry`  | `Signed in as <who>. …` and the two extend buttons                              |

`#session-note` sits under all three: `Extending keeps this browser signed in from now on. Past the longest session this
server allows (`plugins.builtin.web-app.config.sessionMaxDays`), the extension waits for a person on the server to
approve it, and a session that already ended cannot be extended.`

## Why

`expiresAt: 0` was doing double duty: "not read yet" and "this browser kept no expiry". The first one told a signed-in
person to sign in again for the length of the read. The model now carries `reading`, `init` sets it, `Loaded` clears it.

The note said `— 30 days unless this server set it —`, a number this page never read. It names the setting instead, so
the copy is true on every installation.

## Red to green

`apps/web/test/h3-session-expiry-read.effect.test.ts` (happy-dom, `HtmlScene` over `SessionNoDeps` with no resolve),
against the unchanged tree:

```
HtmlScene.expect([id="session-unknown"]).toBeAbsent(): 1 elements match
HtmlScene.expect([id="session-note"]).toHaveText(...): its text is "… Past `plugins.builtin.web-app.config.sessionMaxDays` — 30 days unless this server set it — …"
```

With the change:

```
apps/web/test/h3-session-expiry-read.effect.test.ts   2 passed
apps/web/test/session.effect.test.ts                  3 passed
apps/web/test/session-idle.effect.test.ts             5 passed
```

No retry path was added on purpose: `LoadSession` cannot fail — every branch of it returns `Loaded`, and `windowOf`
falls back to "no idle window" — so there is no failed read for a "Check again" to answer.

The stored-session path (`Loaded({ id: '', who: '', expiresAt: 0 })` still renders `#session-unknown`) stays covered by
`apps/web/test/session.effect.test.ts`. Ids in this note and in the test are fictional (`mws-session`).
