> Status (2026-11-27): **Partly landed**. A/B (category routes and Web Push setup/delivery): wkosktnp, uswuwovo, zuzroqkv; real permission prompt proof remains debt.

# notify — notification categories (VISION §6.13) + Web Push (VISION §6.5)

Base: `main@origin` = 4f077d28. Executors: `node tooling/agent-workspace/main.ts notify-a|notify-b|notify-c`.

## 1. Goal and evidence

1. Today every inbox row goes to every delivery tap; only `desktopNotifications.kinds` filters, and nothing picks a sound or
   says "silent" (`plugins/inbox/src/desktop-notifications.ts:68-71`). Categories become data: an ordered list, first
   match wins, each with `channels` (`desktop`, `push`, `inApp`) and `sound` (null = silent).
2. No phone/web push: `notifications.deliver` (`plugins/inbox/src/contracts.ts:189`) has one channel. Add a `web-push`
   plugin (in the inbox package, like `desktop-notifications`) with subscription operations and server-side delivery.
3. Baseline: `pnpm exec vitest run plugins/inbox packages/runtime/test/builtins.test.ts` → 7 files, 27 tests pass (00:00, 6.7 s).
4. Email: DEFERRED (needs SMTP/provider creds + a transport plugin; not trivial). Leave README Open item.

### Library decision: BUILD on `effect/crypto` (port the algorithm from RFC 8291/8292; MIT reference @mmmike/web-push 1.5.0)

Checked 2026-11-26 on the npm registry (tarballs read):
1. `web-push` 4.0.0 — Node-only (`https-proxy-agent`, `http_ece`, `jws`), MPL-2.0: breaks "runs anywhere"/workerd. Reject.
2. `@pushforge/builder` 2.0.5 — emits legacy `Content-Encoding: aesgcm` (not RFC 8291 `aes128gcm`) and throws on non-https. Reject.
3. `@block65/webcrypto-web-push` 2.0.0 and `@mmmike/web-push` 1.5.0 — correct aes128gcm, but both hard-fail on `http:`
   endpoints and post with global `fetch` (no Effect HttpClient, no span, no port-0 stub). mmmike does not export `encryptPayload`.
4. `effect/crypto` (Effect 4.1, already used by `plugins/relay/src/channel.ts:37` `relayCryptoLayer`) has everything:
   `KeyAgreement.ecdhP256`, `Kdf.hkdfSha256`, `Aead.aes128Gcm`, `Signature.ecdsaP256` (P1363 r‖s = JWT ES256),
   `KeyFormat.jwk`. Encryption is ~80 lines, proven by the RFC 8291 §5 / Appendix A vector. HTTP through `effect/http`.
   Sources: [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291.txt), [@mmmike/web-push](https://github.com/MMMikeM/web-push),
   [pushforge](https://github.com/draphy/pushforge), [iOS push = standard VAPID + aes128gcm](https://progressivewebapps.com/background/ios-web-push/).

## 2. Design (contracts)

Schemas (`NotificationChannel`, `SoundName`, `NotificationCategory`, `NotificationRoute`) go in `contracts.ts`; logic
(`defaultCategories`, `effectiveCategories`, `routeFor`) in NEW `plugins/inbox/src/categories.ts`, which imports contracts (no cycle):
```ts
export const notificationChannels = ['desktop', 'push', 'inApp'] as const
export const NotificationChannel = Schema.Literals(notificationChannels)
export const SoundName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9 _-]{1,40}$/))   // macOS sound name or "default"
export const NotificationCategory = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,39}$/)),
  title: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(80)),
  kinds: Schema.NonEmptyArray(AttentionKind),
  sources: Schema.optionalKey(Schema.Array(NotificationSource.fields.kind)),  // matches item.source?.kind; absent = any
  channels: Schema.Array(NotificationChannel),
  sound: Schema.NullOr(SoundName),          // null = silent
})
export const NotificationRoute = Schema.Struct({ category: Schema.String, channels: Schema.Array(NotificationChannel), sound: Schema.NullOr(Schema.String) })
export const defaultCategories: ReadonlyArray<NotificationCategory> = [
  { id: 'approval', title: 'Approvals', kinds: ['needsApproval'], channels: ['desktop','push','inApp'], sound: 'Glass' },
  { id: 'failure',  title: 'Failures',  kinds: ['failed'],        channels: ['desktop','push','inApp'], sound: 'Basso' },
  { id: 'mention',  title: 'Mentions',  kinds: ['mentioned'],     channels: ['desktop','push','inApp'], sound: 'Ping' },
  { id: 'finished', title: 'Finished runs', kinds: ['finished'],  channels: ['desktop','inApp'],        sound: null },
  { id: 'terminal', title: 'Program notifications', kinds: ['notification'], sources: ['process','shell','agent'], channels: ['desktop','inApp'], sound: null },
  { id: 'notification', title: 'Notifications', kinds: ['notification'], channels: ['desktop','push','inApp'], sound: 'default' },
]
/** Config entries first (an entry whose id matches a default replaces it), then the remaining defaults. */
export const effectiveCategories = (configured: ReadonlyArray<NotificationCategory> = []) => [...configured, ...defaultCategories.filter(d => !configured.some(c => c.id === d.id))]
/** First match wins; nothing matches → { category: 'other', channels: ['inApp'], sound: null }. */
export const routeFor = (input: { readonly categories: ReadonlyArray<NotificationCategory>; readonly kind: AttentionKind; readonly source: NotificationSource | null }): NotificationRoute
```
Semantics (write them in the README): the row is ALWAYS recorded (history). `inApp` absent → the row is inserted with
`status: 'read'` (in `inbox.list status:"all"`, not in the badge). `desktop`/`push` absent → that tap skips it.
`sound: null` → desktop shows no sound, push sends `silent: true`. Browsers cannot choose a push sound: push honors
silent vs default only (document it). In-app sound playback: DEFERRED (plugin UI modules have no stream API; needs an
apps/web/src edit — flag to lead).

New operations (inbox contracts, chunk A): `notifications.categories` (query, `{}` → `{ categories }` effective list),
`notifications.route` (query, `{ kind, source? }` → `NotificationRoute`). `notificationsDeliver.input` gains
`route: NotificationRoute` (required; only the inbox calls it).

Web Push operations (`plugins/inbox/src/web-push/contracts.ts`, chunk B), all for the CALLING participant:
1. `push.publicKey` query `{}` → `{ publicKey }` (base64url uncompressed P-256 point = `applicationServerKey`).
2. `push.subscribe` mutation `{ endpoint, keys: { p256dh, auth }, label? }` → `PushSubscriptionView`; upsert by endpoint.
3. `push.list` query `{}` → `{ subscriptions: PushSubscriptionView[] }`. View = `{ id, origin, label, createdAt, lastDeliveredAt, failures }` — never the endpoint (capability URL) nor keys.
4. `push.unsubscribe` mutation `{ id }` → `{ removed: boolean }`.
5. `push.test` mutation `{}` → `{ delivered, gone, failed }`: sends "maocode test" to the caller's subscriptions. "Runs only when the user asked."
Errors: `PushNotConfigured { message, hint }` (secret missing: "export MAOCODE_SECRET_VAPID or map secret:VAPID"),
`PushEndpointNotAllowed { origin, hint }` (hint: add the origin to `inbox.webPush.allowedEndpoints`), `PushStorageFailure`.
Endpoint allowlist (SSRF guard): https + host matching `/(^|\.)(fcm\.googleapis\.com|push\.apple\.com|notify\.windows\.com|push\.services\.mozilla\.com)$/`,
or an origin listed in `allowedEndpoints` (tests list `http://127.0.0.1:<port>`). Checked at subscribe AND send.
Config (`inbox.webPush`): `{ vapidKey: SecretRef (secret holding the private JWK JSON {kty,crv,d,x,y}), subject: /^(mailto:|https:\/\/)/, allowedEndpoints?: string[], ttlSeconds?: 1..86400 (default 86400) }`.
Push payload JSON (≤ 3993 bytes, clip body): `{ title, body, tag: item.id, url: item.url ?? '/', thread, category, silent }`.

## 3. Chunks (parallel: A and B start together; B6 and C wait for A)

| Chunk | Executor | Files |
| ----- | -------- | ----- |
| A categories | flash-1 | NEW `plugins/inbox/src/categories.ts`, `plugins/inbox/test/categories.test.ts`; EDIT `plugins/inbox/src/{contracts.ts,plugin.ts,desktop-notifications.ts,index.ts}`, `plugins/inbox/test/desktop-notifications.system.test.ts`, `plugins/inbox/test/inbox.test.ts` (capture tap only), `packages/runtime/src/builtins.ts` (InboxConfig L196-211 only), `plugins/mcp/src/harness-exposures.ts` (2 entries after L422), `plugins/config/src/registry.ts` (1 line after L192), `plugins/inbox/README.md` |
| B web push | flash-2 | NEW `plugins/inbox/src/web-push/{crypto.ts,endpoints.ts,store.ts,contracts.ts,plugin.ts}`, `plugins/inbox/test/web-push-crypto.test.ts`, `plugins/inbox/test/web-push.test.ts`, `plugins/inbox/test/push-stub.ts`; EDIT `plugins/inbox/package.json` (exports), `plugins/inbox/src/index.ts` (append exports), `packages/runtime/src/builtins.ts` (inbox entry L234-258 + `webPush` field appended at end of InboxConfig), `plugins/mcp/src/harness-exposures.ts` (entries after the `notifications.terminal` Internal line ~L1023) |
| C page + SW | flash-3 (after B lands) | NEW `plugins/inbox/ui/push.js`, `apps/web/test/push.system.test.ts`; EDIT `apps/web/public/sw.js` (append handlers), `plugins/inbox/src/web-push/plugin.ts` (serve ui + settings section), `plugins/inbox/package.json` (+ `@maocode/docklayout`), `pnpm-lock.yaml` |

## 4. Chunk A steps

A1. Failing test first: `plugins/inbox/test/categories.test.ts` (`@effect/vitest`, pure functions, no kernel):
  1. `routeFor` with defaults: `needsApproval` → `{ category:'approval', channels:['desktop','push','inApp'], sound:'Glass' }`;
     `notification` + source `{kind:'process',id:'dev'}` → `terminal`; `notification` + source null → `notification`.
  2. `effectiveCategories([{ id:'finished', …, channels:[], sound:null }])` replaces the default `finished` (length stays 6, first entry is the override).
  3. A config category `{ id:'quiet-shell', kinds:['notification'], sources:['shell'], channels:['inApp'], sound:null }` wins over `terminal` (config entries come first).
  4. No match (configured list where nothing covers `failed`… use `routeFor({categories: [], …})`) → `other`.
  Before: `pnpm exec vitest run plugins/inbox/test/categories.test.ts` → fails (module missing). Create `categories.ts` (§2) → passes.
A2. `contracts.ts`: add the four schemas of §2 after `NotificationSource` (L34). Add `route: NotificationRoute` to `notificationsDeliver.input` (L195). Add ops `notificationsCategories`, `notificationsRoute` (descriptions: reads, "which channels and sound a notification category uses"), append both to `operations` (L200).
A3. `plugin.ts`: `InboxOptions.categories?: ReadonlyArray<NotificationCategory>`; in setup `const categories = effectiveCategories(options.categories)`.
  1. `record` (L171): compute `route = routeFor({ categories, kind: input.kind, source: input.source ?? null })`; `status: route.channels.includes('inApp') ? 'unread' : 'read'`; `deliver(change.item, input.notify, route)`.
  2. `deliver` (L155) takes `route` and passes `{ item, notify, route }`.
  3. `syncRun` (L262 item build): same route/status rule (`source: null`), pass route to `deliver`.
  4. impls: `notificationsCategories` → `Effect.succeed({ categories })`; `notificationsRoute` → `Effect.succeed(routeFor({ categories, kind: input.kind, source: input.source ?? null }))`.
A4. Failing test (in `inbox.test.ts`, extend the existing `deliveryCapture` at L31-43 to also capture `event.input.route`; new `it.live`):
  `makeInboxPlugin({ categories: [{ id:'muted', title:'Muted', kinds:['notification'], channels:[], sound:null }] })`;
  `notify(...)` → captured route `{ category:'muted', channels:[], sound:null }` and `inbox.list` (unread) is empty while
  `inbox.list {status:'all'}` has the row with `status:'read'`. Before A3 it fails on the missing `route`.
A5. `desktop-notifications.ts`: tap skips unless `event.input.route.channels.includes('desktop')` (keep `kinds` filter);
  `desktopNotificationScript(item, sound)` appends ` sound name "${appleScriptText(sound)}"` when `sound !== null`
  (`'default'` → `sound name "default"` is fine on macOS). `deliverDesktopNotification(options)(item, sound = null)`.
  Test (system file, failing first): a second `it.live` delivers with sound `'Glass'` → program ends with `sound name "Glass"`; with `null` → no `sound name`.
  Plan test: `explain(notificationsDeliver)` unchanged.
A6. `packages/runtime/src/builtins.ts` InboxConfig: `categories: Schema.optionalKey(Schema.Array(NotificationCategory))`, with `import { NotificationCategory } from '@maocode/inbox/contracts'` at the top (precedent: `Budget` from `@maocode/budgets/contracts`, builtins.ts:2; contracts only, never `@maocode/inbox` — the plugin stays lazy). Also export `defaultCategories`/`routeFor`/`effectiveCategories` from `src/index.ts`. Pass `categories` into `makeInboxPlugin` in the load (L247-252: add `config.categories === undefined` to the condition and spread it). Manifest L240 capabilities → `['inbox.*', 'notifications.*', 'push.*']`.
A7. `plugins/config/src/registry.ts` after L192: `'inbox.categories': { description: 'Notification categories: which rows go to desktop, push and the in-app badge, and which sound plays (null = silent). First match wins; an entry with a default id replaces it.' },`
A8. `harness-exposures.ts` after L422: `{ _tag: 'Tool', operation: 'notifications.categories', render: { _tag: 'Text', lines: [...] } }` (copy an existing list render, one line per category `{id}\t{channels|join:,}\t{sound}`; verify filters exist: `grep -n "|join:" plugins/mcp/src/harness-exposures.ts | head -3`) and `{ _tag: 'Tool', operation: 'notifications.route' }`.
A9. README: "Categories" section (table of defaults, config example `mao config set inbox.categories '[…]'`, semantics from §2), Tests list, Open (in-app sound deferred).
Checks: `pnpm exec vitest run plugins/inbox packages/runtime/test/builtins.test.ts plugins/mcp/test/render.test.ts` → all pass; `node --run audit -- plugins/inbox` → no new finding.

## 5. Chunk B steps (B1-B5 now; B6 after A is committed — lead rebases B's workspace onto A)

B1. `web-push-crypto.test.ts` FIRST, RFC 8291 §5/Appendix A vector (values verbatim from the RFC):
  auth `BTBZMqHH6r4Tts7J_aSIgg`; ua_public `BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4`;
  as_private `yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw`; as_public `BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8`;
  salt `DGv6ra1nlYgDCS1FRnbzlw`; plaintext "When I grow up, I want to be a watermelon"; expected body (base64url)
  `DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN`.
  The sender key JWK = `{kty:'EC',crv:'P-256',d:as_private,x:b64u(pub[1..33]),y:b64u(pub[33..65])}`. Also: `vapidPublicKey(jwk)` of that JWK === as_public. Header uses rs = 4096.
  Second test: `vapidAuthorization({ jwk, audience:'https://push.example.net', subject:'mailto:a@b.c', expiresAt })` → `vapid t=<jwt>, k=<pub>`; JWT header `{"typ":"JWT","alg":"ES256"}`, claims `{aud,exp,sub}`, signature verifies with `Signature.verify` (ecdsaP256, public key from JWK). Use `TestClock`-free explicit `expiresAt`.
  Before: module missing → fail.
B2. `web-push/crypto.ts`: `base64UrlEncode/Decode`, `vapidPublicKey(jwk)`, `vapidAuthorization`, `encryptPayload({ plaintext: Uint8Array, uaPublic: string, auth: string, salt?: Uint8Array, senderJwk?: JsonWebKey })` returning the aes128gcm body (header salt‖rs(4 B BE)‖idlen(65)‖as_public, then AES-128-GCM(plaintext‖0x02) with CEK/NONCE per RFC 8291 §3.4). Use `KeyAgreement`, `Kdf.hkdfSha256`, `Aead.aes128Gcm`, `Signature.ecdsaP256`, `KeyFormat.jwk`; provide `relayCryptoLayer`-style layers (`KeyAgreement.layerWebCrypto`, `Kdf.layerWebCrypto`, `Aead.layerWebCrypto`, `Signature.layerWebCrypto`, `SecureRandom.layerWebCrypto`) once in the plugin. Read the installed API first: `node_modules/effect/dist/crypto/{KeyAgreement,Kdf,Aead,Signature,KeyFormat}.d.ts` (or `~/.references/effect-4.1.0/packages/effect/src/crypto/`). If an effect/crypto call cannot take an explicit nonce/salt, use `globalThis.crypto.subtle` for that step only (no node imports) and say so in a comment. Validate `p256dh` decodes to 65 bytes starting 0x04 and `auth` to 16 bytes, else `InvalidSubscription`.
B3. `endpoints.ts`: `endpointAllowed({ endpoint, allowed })` per §2; unit cases in `web-push.test.ts`: fcm https ok, `http://fcm…` no, `https://169.254.169.254/` no, listed `http://127.0.0.1:1234` ok.
B4. `store.ts` + migration `001-push-subscriptions` via `migrate({ plugin: 'web-push', migrations })` (pattern: `plugins/inbox/src/store.ts`): table `push_subscriptions(id TEXT PK, participant TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT, auth TEXT, label TEXT NULL, created_at INT, last_delivered_at INT NULL, failures INT DEFAULT 0)`, index on participant. Upsert by endpoint (a re-subscribe from another participant moves it to the caller).
B5. `contracts.ts` (§2 ops, `pushOperations`), `plugin.ts`: `webPushPlugin({ vapidKey, subject, allowedEndpoints?, ttlSeconds?, resolveSecret: (ref) => Effect<string, unknown>, http?: Layer<HttpClient> })`, id `web-push`, setup takes `SqlClient` and `HttpClient` (`options.http ?? FetchHttpClient.layer`, pattern `plugins/compute-hetzner/src/plugin.ts:57`). Send = `HttpClientRequest.post(endpoint)` with headers `Authorization`, `Content-Encoding: aes128gcm`, `Content-Type: application/octet-stream`, `TTL`, `Urgency: high` for approval/failure/mention else `normal`; body bytes; `Effect.timeout('10 seconds')`; one span `push send` (attributes: `origin`, `status` — never the endpoint). 201/2xx → `last_delivered_at`; 404/410 → delete row ("gone"); other → `failures+1` + `Effect.logWarning(..., { hint: 'run push.test; re-enable push on that device in Settings → Notifications' })`. Fan-out `concurrency: 4`. Secret resolved per send (live env). Export from `index.ts` and package.json `"./web-push": "./src/web-push/contracts.ts"`.
  `push-stub.ts` (test helper, pattern `plugins/compute-hetzner/test/hetzner-stub.ts`, `NodeHttpServer.layerTest` = real server on port 0): records requests; `/gone/*` → 410; else verifies `Authorization` JWT (ES256 with the VAPID public key, `aud` = stub origin) and decrypts the body with the test subscription's private key (inverse of B2: parse header, ECDH, HKDF, AES-GCM decrypt, strip 0x02) → stores decoded JSON; answers 201.
  `web-push.test.ts` (failing first, kernel `[threadsPlugin, runsPlugin(), inboxPlugin, webPushPlugin({...stub})]`, keys generated per test with `Signature/KeyAgreement.generateKeyPair`):
  1. `push.publicKey` equals the JWK's point; missing secret → `PushNotConfigured` with hint.
  2. subscribe (as alice) → `push.list` shows `{ origin: stubOrigin, label }` and no `endpoint` key; bob's `push.list` is empty.
  3. subscribe `https://evil.example/x` → `PushEndpointNotAllowed`, nothing stored.
  4. `push.test` → stub decrypts `{ title: 'maocode test', … }`; result `{ delivered: 1, gone: 0, failed: 0 }`.
  5. a `/gone/1` subscription → `push.test` returns `gone: 1` and `push.list` drops it.
B6. (after A) contribute `observe` on `notificationsDeliver`: send only when `notify && route.channels.includes('push') && item.status==='unread' && item.participant.kind==='human'`, to `item.participant.id`'s subscriptions; payload §2 with `silent: route.sound === null`. Test 6: `notifications.send` to alice → stub receives title/body + `category:'notification'`; with `categories:[{ id:'notification', …, channels:['inApp'] }]` → stub receives nothing (await a later `push.test` request as the ordering signal — observe taps are detached; never sleep).
B7. Builtin wiring (`builtins.ts` inbox entry): when `config.webPush` set, add a `definePlugin({ id:'web-push', version:'0.1.0', operations: pushOperations, setup: Effect.gen(function* () { const secrets = yield* Secrets; return yield* webPushPlugin({ ...config.webPush, resolveSecret: ref => Effect.map(secrets.resolve(ref), Redacted.value) }).setup }) })` (pattern `packages/runtime/src/backlog-builtin.ts:26-35`; `Secrets` from `./secrets.ts`, `SecretRef` from `./config.ts`). Builtins test: with `webPush` config the plan contains `web-push/`; without it, not. Registry note: `'inbox.webPush': { description: 'Web Push to browsers and installed phones: vapidKey is a secret:ALIAS holding the private VAPID JWK; subject is mailto: or https:.' }`.
B8. Exposures: `push.publicKey` (Internal? no — Tool), `push.subscribe`, `push.list` (render `{id}\t{origin}\t{label}\t{failures}`), `push.unsubscribe`, `push.test`. README "Web Push" section incl. key generation recipe (WebCrypto `generateKey({name:'ECDSA',namedCurve:'P-256'})` → `exportKey('jwk')` → `export MAOCODE_SECRET_VAPID='<jwk json>'`), iOS needs the PWA added to the Home Screen (16.4+).

## 6. Chunk C steps (after B lands)

C1. `apps/web/public/sw.js` (NOT apps/web/src; flag to lead anyway): append `push` handler (`event.data?.json()`, `self.registration.showNotification(title, { body, tag, silent, data: { url } })` inside `event.waitUntil`) and `notificationclick` (close, focus an open client or `clients.openWindow(data.url ?? '/')`). Bump nothing else.
C2. `plugins/inbox/ui/push.js` (pattern `plugins/webmcp/ui/settings.js`): Settings › Notifications section: status line (unsupported / permission / subscribed), switch "Push notifications on this device". On click handler call `Notification.requestPermission()` SYNCHRONOUSLY inside `h.OnChange` (iOS requires a user gesture; store the promise in a closure), then a Command: `navigator.serviceWorker.ready` → `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: <push.publicKey bytes> })` → `api.invoke('push.subscribe', { endpoint, keys, label: navigator.userAgent.slice(0,80) })`; off → `subscription.unsubscribe()` + `push.unsubscribe`. 44 px rows, tokens only. Register in `web-push/plugin.ts` with `serveUiFolder` + `contributeUi({ plugin:'web-push', entries:[{ _tag:'SlotItem', plugin:'web-push', slot:'settings.sections', id:'web-push.settings', title:'Notifications', source:{ _tag:'Module', path:'ui/push.js' } }] })` (pattern `plugins/webmcp/src/plugin.ts:53-70,125-126`); add `@maocode/docklayout` dep; `pnpm install --offline`.
C3. `apps/web/test/push.system.test.ts` (pattern `apps/web/test/pwa.system.test.ts`, Chromium): grant `notifications`, open Settings, toggle → `push.list` has 1 row (the Chromium FCM endpoint is real; allowlist passes); then CDP `ServiceWorker.deliverPushMessage` with a JSON payload → `registration.getNotifications()` returns the title. Screenshots desktop + phone (390 px) with `MAOCODE_SCREENSHOTS=1`. If Chromium headless cannot subscribe (no GCM sender in headless), record that in `plans/17-verification-debt.md` and keep the CDP push half.

## 7. Do NOT touch

1. Other session: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`.
2. Any `apps/web/src/**` (in-app sound needs it: deferred, flag). `apps/web/test/dev-session.ts` (intqueue).
3. `docs/reference/**`, `docs/src/**` (lead regenerates once), `VISION.md`, `plans/14-gap-audit.md` (lead updates §6.5/§6.13 rows).
4. `builtins.ts` outside the inbox entry/InboxConfig (cli-ops, intqueue, share edit other lines); `registry.ts` outside L192 neighbourhood (cli-ops chunk C).

## 8. Done criteria (lead, after A+B(+C))

1. `pnpm exec vitest run plugins/inbox packages/runtime/test/builtins.test.ts plugins/mcp/test/render.test.ts` → all pass (≥ 27 + new).
2. `node --run typecheck` → 0 errors; `node --run lint` → no ratchet overflow, knip within caps; `node --run fmt:check` → clean.
3. `node --run audit -- plugins/inbox` → no new finding; `node --run lint:cycles` → no cycle (inbox ↔ runtime via `./categories`).
4. `node --run docs:build` then `git`-free diff check: `docs/reference/{operations,config}.md` gain the 7 ops and `inbox.categories`/`inbox.webPush`.
5. Chunk C: `pnpm exec vitest run apps/web/test/push.system.test.ts` → pass, screenshots refreshed.

## 9. Traps

1. `node --run <script>`, not `pnpm run`; arguments after `--` (`node --run audit -- plugins/inbox`).
2. Default test timeout 2 s; crypto + port-0 server under load can exceed it: rerun the file alone before raising; if raised, `{ timeout: 10_000 }` with a reason comment.
3. Observe taps are detached: wait on a queue/stub request (Deferred), never `sleep`.
4. No `node:*` imports; `NodeHttpServer.layerTest` (from `@effect/platform-node`) is the allowed stub server.
5. Never log/return the endpoint or keys; `Redacted` for the VAPID JWK; spans carry `origin` only.
6. `notificationsDeliver.input.route` is required: every test or plugin that invokes `notifications.deliver` directly must pass it (`grep -rn "notificationsDeliver" plugins packages`).
7. AES-GCM via WebCrypto appends the 16-byte tag; the RFC vector catches a wrong rs/idlen/padding byte (0x02 last record).
8. JWT ES256 needs P1363 (64-byte r‖s) — WebCrypto's native ECDSA output; do not DER-encode.

## 10. Open for lead / user

1. A paired phone invokes as its own device did (`plugins/relay/src/host.ts:276`), so `push.subscribe` from a phone gets only
   rows addressed to that did, not the desktop human's. Recommended next: an optional `participant` on `push.subscribe`
   allowed for the installation owner (`@admin`) — not in this plan (security decision).
2. In-app sound/toast: needs a stream-capable UI module API or an apps/web/src edit — deferred.
3. Email channel: deferred (SMTP/provider transport + secret), stays in README Open.
