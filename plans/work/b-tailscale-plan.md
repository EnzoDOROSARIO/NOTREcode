# Tailscale plugin, slice 1 (r19 item 2, `DECIDED`)

Planner output, 2026-12-05, on `main@origin` (`be228c22`). Decision source: [r19-research.md](r19-research.md#decisions-maocode-lead-2026-12-05)
row 2 and §7; Taildrop design reused from [share-drop.md §D2](share-drop.md). Slice 2 (`mao fleet add --tailnet`), Funnel,
ACLs and inbound `file get --loop` are out of scope.

## Constraints every slice keeps

1. New plugin `plugins/tailscale` (`@maocode/tailscale`), built-in entry `enabledByDefault: false`. No other plugin
   imports it; drop and web-app expose generic seams it contributes to (golden rules 1, 16; share-drop owner rule: no
   core feature needs Tailscale).
2. One CLI runner `src/cli.ts` over `effect/process` `ChildProcess` (no `node:*`), `stdin: 'ignore'` except Taildrop,
   bounded output (4 000 chars), timeout per call (`tailscale.timeoutSeconds`, default 10; Taildrop 300). One span per
   call: `tailscale <subcommand>` with exit code and counts, never argv values or hostnames.
3. Binary from `tailscale.binary` (default `tailscale`). A `PlatformError` `NotFound` → `TailscaleUnavailable
   { reason: 'not-installed', hint }`. Hints (ported from dshfiles `public-access/src/tunnel.ts` `tailscaleHint`, same
   owner, provenance comment):
   1. not-installed: "Tailscale is not installed here. Install it (https://tailscale.com/download, Nix: pkgs.tailscale)
      or point `mao config set tailscale.binary <path>` at it; `mao plugins disable tailscale` turns this off."
   2. `BackendState` `NeedsLogin` / `Stopped`: "Tailscale is not connected. Run `tailscale up`, then retry."
   3. permission denied / `--operator`: "Run `sudo tailscale set --operator=$USER` once, then retry."
   4. HTTPS off / approval link (`https://login.tailscale.com/…` in output, raced as dshfiles does): "Open <link> to let
      this machine serve HTTPS, then retry." / "Enable HTTPS certificates in the Tailscale admin console (DNS page)."
4. The plugin never runs `tailscale funnel`, `tailscale set`, `up`, `down` or any ACL call. A test asserts the recorded
   argv of every test never contains `funnel`.
5. Tests: `@effect/vitest`, real plugin through a test kernel, a fake binary written by `test/fake-tailscale.ts`
   (`/bin/sh` script in `fs.makeTempDirectoryScoped`, pattern of `plugins/ai-accounts/test/harness-install.test.ts`):
   it appends argv (and stdin size) to a log file and prints a fixture per subcommand; `tailscale.binary` points at it,
   PATH untouched. Fixtures are synthetic (`box-a.tail0000.ts.net`, `100.64.0.x`) with the real 1.102.4 shape: never
   commit the owner's tailnet names or IPs. Opt-in real run guarded by `MAOCODE_TEST_TAILSCALE=1`, read-only ops only.
6. Rule 8 pinned lists in the slice that adds the entry: `packages/runtime/distribution.json`,
   `packages/runtime/test/builtins.test.ts`, `runtime.test.ts`, `apps/cli/test/w1.test.ts`, TUI screen-plugins
   snapshot, `node --run regen` (builtin-entries.gen.ts), exposure groups in `packages/runtime/src/exposure.ts`
   (reads in `@default`, `serve.start/stop` and Taildrop not in `@guest`).

## Slices in landing order

### T1 — plugin skeleton, `tailscale.machines`, not-installed hint

1. Files: `plugins/tailscale/{package.json,README.md,features.json}`, `src/{contracts,options,cli,status,plugin,builtin,index}.ts`,
   `test/{fake-tailscale.ts,fixtures/status.json,machines.test.ts}`, pinned lists (constraint 6).
2. Failing first: `machines.test.ts` › "lists online tailnet machines first, self excluded, from `tailscale status
   --json`" and "a missing binary answers TailscaleUnavailable not-installed with the install hint".
3. `tailscale.machines` (query, read-only, exposed `cli: { positional: [] }`): runs `status --json`, decodes once with a
   Schema of the fields used (`BackendState`, `Self`, `Peer` record: `HostName`, `DNSName`, `OS`, `TailscaleIPs`,
   `Online`, `LastSeen`; `CurrentTailnet.MagicDNSSuffix`), unknown fields ignored. Output
   `{ tailnet: string|null, self: Machine, machines: Machine[] }`, `Machine = { name (first DNS label), dnsName (no
   trailing dot), os, address (first 100.x IPv4), online, lastSeen: Millis|null }`, sorted online first then name.
   `BackendState !== 'Running'` → `TailscaleUnavailable` with hint 3.2. Error is a `Schema.TaggedError` with `hint`.
4. `installation.doctor` finding via `contributeEach` (keep-awake pattern, `plugins/keep-awake/src/plugin.ts:122`):
   `tailscale` ok / unavailable + hint. Only while the plugin is enabled.
5. Proof: `mao tailscale machines` recorded output (fake binary, scratch home) under `plugins/tailscale/evidence/`.

### T2 — `tailscale.serve.status`, `.start`, `.stop` for `mao serve` only

1. Files: `plugins/tailscale/src/serve.ts`, contracts/plugin additions, `test/{fixtures/serve-status.json,serve.test.ts}`.
2. Failing first: `serve.test.ts` › "start refuses an HTTPS port that already proxies another target and changes
   nothing" (fixture: `:443` → `http://127.0.0.1:3443`, the shape on the owner's Mac today), then "start runs `serve
   --bg --yes --https=<p> http://127.0.0.1:<server.port>` and answers the ts.net URL", "stop removes only our entry",
   "no call in this file ran `funnel`".
3. Behaviour:
   1. Port of this server: `resolveSetting('server.port')` per call (webmcp pattern, `plugins/webmcp/src/plugin.ts:117`).
   2. `serve.status` (query): `serve status --json` → `{ entries: [{ httpsPort, url, target, mine }], funnelOn: bool }`;
      `mine` = handler `/` proxies `http://127.0.0.1:<server.port>`. `funnelOn` is read-only information.
   3. `serve.start` (mutation, "Runs only when the user asked."): input `httpsPort?` (1..65535, default setting
      `tailscale.serveHttpsPort`, default 443). Already ours → idempotent success. Taken by another target →
      `ServePortInUse` hint "`:443` already serves http://127.0.0.1:3443; retry with `--https-port 8444`". No replace
      flag: other entries are never touched. Output `{ url: 'https://<self dnsName>[:port]' }`.
   4. `serve.stop` (mutation): input `httpsPort?`; ours → `serve --https=<p> off`, `{ stopped: true }`; absent →
      `{ stopped: false }`; someone else's → `ServeNotOurs` with the command to remove it by hand.
   5. Lifetime: a started entry persists in tailscaled like `mao servers add` persists; it is the user's, shown by
      `serve.status` and by the doctor finding (stale when `mine` points to a port nothing serves). See FEEDBACK 1.
4. Web: no new view. Palette rows come from the exposure; the "Turn on HTTPS on your tailnet" palette label is set in
   the exposure entry. The served-origin allowlist already accepts `*.ts.net` (serve-web.md): add a test only if the
   scratch run shows otherwise.

### T3 — Tailnet machines in Add a machine… (generic suggestion seam)

1. Files: `plugins/web-app/src/contracts.ts` (+`servers.suggest`), `plugins/web-app/src/plugin.ts` (empty default impl),
   `plugins/web-app/test/servers-suggest.test.ts`, `plugins/tailscale/src/suggest.ts` + `test/suggest.test.ts`,
   `apps/web/src/web/views/add-machine-dialog.ts`, `apps/web/test/add-machine-dialog.effect.test.ts`,
   `apps/web/src/web/ui-control/commands.ts` (+ snapshot row), exposure group.
2. Failing first: `servers-suggest.test.ts` › "with no contributor, `servers.suggest` answers no machines and no notes";
   `suggest.test.ts` › "tailscale appends online macOS/Linux/Windows peers as `http://<dnsName>:7340`, phones left out,
   and a missing binary becomes one note, not a failure"; dialog test › "pressing a tailnet row fills address and
   name and tests the connection".
3. `servers.suggest` (query, read-only): output `{ machines: [{ name, url, source, online, os: string|null }], notes:
   [{ source, message }] }`. Tailscale contributes `around` (wrapped in `whenLoaded`, after `next`): appends its
   machines with `source: 'tailscale'`, port from `tailscale.maoPort` (default 7340); a `TailscaleUnavailable`
   becomes a note carrying its hint. No `/health` probe per peer: Test connection does that on pick.
4. Dialog: under Address, a list headed "On your tailnet" (only when `machines` is non-empty): rows = name, OS, online
   dot, offline rows dimmed after online ones; Enter/press sends `PickedSuggestion { url, name }` → fills both and
   runs the existing `Test` command. A note renders as one `inlineError`-styled line with its hint. Typed page command
   `page.composer.machine.pick { url }` (rule 12). Rows 32 px desktop / 44 px phone (`phoneTargets`), 4–6 px radii,
   quiet border, keyboard-only with Tab + Enter. Borrowed: VS Code Tailscale extension machine explorer (name, OS,
   online state), t3code Add environment (fills host on pick), Raycast list row density.
5. Screenshots desktop 1280 + phone 390 (`MAOCODE_SCREENSHOTS=1`, one local file), kept in `apps/web/test/__screenshots__`.

### T4 — drop `channel` target kind (generic, drop side only)

1. Files: `plugins/drop/src/{contracts,targets,plugin}.ts`, `plugins/drop/test/channel.test.ts`, drop README.
2. Failing first: `channel.test.ts` › "a channel send with no plugin delivering it fails `invalid` with the
   enable-a-plugin hint and stores nothing", "a contributed `drop.channel.deliver` impl gets the text and the row is
   `delivered`", "a secret or an agent caller to a channel is refused".
3. `Target` gains `{ kind: 'channel', channel: /^[a-z][a-z0-9-]{0,31}$/, address: ≤200 }`; `targetKinds` adds
   `channel`. New internal op `drop.channel.deliver` (mutation, `matchKey: input => input.channel`, input `{ channel,
   address, payload: text | file }`, output `{}`, error `DropFailure`; backlog's per-kind pattern,
   `plugins/backlog/src/contracts.ts:628`). `drop.send` for a channel: owner human only (agents `agent-refused`),
   never `secret`, `maxBytes` checked, then deliver, then one outbox row `delivered` (`to: channel:<channel>:<address>`)
   and the audit event. No impl → `invalid`, hint "No enabled plugin delivers `<channel>`: `mao plugins list`".
   Nothing in drop names Tailscale.

### T5 — Taildrop as a drop channel

1. Files: `plugins/tailscale/src/taildrop.ts`, plugin wiring, `test/{fixtures/file-targets.txt,taildrop.test.ts}`.
2. Failing first: `taildrop.test.ts` › "drop.targets lists `tailscale file cp --targets` hosts as channel `taildrop`",
   "a file send pipes the bytes on stdin with `--name`", "a text send becomes `note-<id>.txt`", "a non-zero exit fails
   `storage` with the stderr tail (≤ 400 chars)".
3. `around` on `drop.targets` (`whenLoaded`): appends `{ target: { kind: 'channel', channel: 'taildrop', address:
   host }, label: '<host> · Taildrop', online, secretCapable: false, hint }` from `file cp --targets` (tab-separated
   `ip\tname[\t…]`, parsed defensively); an unavailable binary adds nothing. `impl` on `drop.channel.deliver`
   `match: { keys: ['taildrop'] }`: `file cp --name <safeFileName> - <host>:` with bytes on stdin (drop's
   `file-name.ts` sanitizer), timeout 300 s, span `taildrop send` (size bucket only).
4. The Drop panel and `mao drop send` pick it up through `drop.targets`; no UI change. Screenshot of the panel's target
   list with a Taildrop row, desktop + phone, if T4/T5 change what it renders.

## Landing checks per slice

Single test file locally; the slice's batch through `remote-test.sh`; then the gates of the rules brief (typecheck,
fmt, lint:changed, lint:unused, lint:cycles, regen --check, map --check, features:check, bundle-size for T3).
`features.json` entries per slice with their proof rows; `docs/catalog/tailscale.md` via regen.

## Open for the lead (non-blocking; defaults above apply)

1. Serve entry lifetime: persist (default above) or remove ours when `mao serve` stops (dshfiles' finalizer)?
2. `tailscale.serveHttpsPort` default 443: the owner's Mac already uses 443/8443/9443/10443 for DSH, so start will
   refuse there until a port is passed. Default 8444 instead?
