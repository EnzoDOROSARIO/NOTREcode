# @maocode/artifacts

Content-addressed files and images: message attachments, tool screenshots and anything else work produces or consumes. Bytes live behind a pluggable `ArtifactStore`; metadata lives in this plugin's SQLite tables. The plugin also turns `messages.send` attachments into `AttachmentRef` parts and resolves `artifact:` references in `models.invoke` requests, so images reach vision models and text files are inlined with bounds. Closes gap rows H22 and DP10 ([plans/14-gap-audit.md](../../plans/14-gap-audit.md)).

## What it provides

| Entry                          | Exports                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `@maocode/artifacts`           | `artifactsPlugin(options?)`, `ArtifactStore` (service), `filesystemArtifactStore({ root })`, `sqliteArtifactStore`, `sniffMediaType` |
| `@maocode/artifacts/contracts` | Operations, `Artifact`, `ReadHandle`, errors, `artifactUri`, `artifactIdOf`                                                          |
| `@maocode/artifacts/options`   | `ArtifactsOptions` (the config Schema the runtime built-in decodes)                                                                  |

| Operation          | Kind     | Exposed                                 | Notes                                                                                                                                                                                                            |
| ------------------ | -------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artifacts.put`    | mutation | tool, MCP, `mao`, palette               | exactly one of `path` (read on the server, relative to the project), `url` (fetched by the server), `base64` (or a `data:` URL), `text`; `name?`, `mediaType?`, `thread?`, `pinned?`, `ttlSeconds?` → `Artifact` |
| `artifacts.get`    | query    | tool, MCP, `mao`, palette, `@default`   | metadata + a short-lived read handle; bytes only with `include: 'text' \| 'base64'` (`maxChars` clips text)                                                                                                      |
| `artifacts.list`   | query    | tool, MCP, `mao`, palette, `@default`   | keyset pages newest first, `thread?`, `limit` 1–200, `cursor`; `totalBytes`                                                                                                                                      |
| `artifacts.remove` | mutation | tool (destructive), MCP, `mao`, palette | `confirm: true` required, no default                                                                                                                                                                             |
| `artifacts.prune`  | mutation | tool, MCP, `mao`, palette               | `confirm: true`; deletes unpinned artifacts past `expiresAt`; also runs at plugin start                                                                                                                                         |
| `artifacts.open`   | query    | internal                                | redeems a read handle; what `GET /artifacts/<id>?token=` calls (`packages/runtime/src/artifacts-mount.ts`)                                                                                                       |

Contributions to other plugins' operations (each one only when that operation is loaded, `contributeEach`):

1. `messages.send` `prepare` (`store-attachments`): each `attachments[]` entry goes through `artifacts.put` (pinned, tagged with the thread, so guards on `artifacts.put` apply) and becomes an `AttachmentRef { uri: 'artifact:sha256:…', mediaType, name, size }` part. A rejected file fails the send with `MessageAttachmentFailed` and the store's hint; nothing is posted.
2. `models.invoke` `prepare` (`resolve-attachments`): user `Ref` attachments with an `artifact:` URI become `File` parts (images and PDFs, the most recent `maxImagesPerRequest`), inlined `<file>` text (text types, clipped at `maxInlineTextChars`), or a one-line description with what to do (other types, removed artifacts, older images). An image a tool result points at (any object with an `artifact:` `uri` and an image `mediaType`, up to three levels deep, so the output of `artifacts.put` counts) is attached in a user turn right after that tool message: the model sees the screenshot its tool stored.

Channels: `mao artifacts put|get|list|remove|prune` are generated from the exposures (table and text renders declared there); `mao chat --attach <file>` and `@image.png` in the REPL and `-p` send images as attachments ([apps/cli](../../apps/cli/README.md)); the web composer takes paste, drop and the attach button and the timeline shows thumbnails ([apps/web](../../apps/web/README.md)); the TUI draws a file chip.

## Configuration

`plugins.builtin.artifacts.config` (on by default; the plugin spends nothing on its own: one migration and an expiry sweep at start):

| Field                 | Default    | Meaning                                                                                                   |
| --------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| `store`               | filesystem | `filesystem` under `<home>/artifacts`, or `sqlite` (blobs in the same database)                           |
| `maxBytes`            | 20 MiB     | largest single artifact; checked before reading a path, from the base64 length, and while streaming a URL |
| `maxTotalBytes`       | 2 GiB      | all artifacts together; a put past it fails with `store-full` and a hint to prune                         |
| `retentionDays`       | 30         | unpinned artifacts expire after this; message attachments are pinned                                      |
| `handleTtlSeconds`    | 300        | read handle lifetime                                                                                      |
| `maxInlineTextChars`  | 50 000     | text attachment characters inlined into a prompt                                                          |
| `maxImagesPerRequest` | 8          | images sent per model request (newest first); older ones are described                                    |
| `allowPrivateUrls`    | false      | let `url` sources reach loopback, link-local, private and unique-local addresses                          |
| `fetchTimeoutSeconds` | 15         | download deadline for a `url` source                                                                      |

## Design

1. **Content addressing.** The id is `sha256:<hex>` of the bytes (`effect/crypto` `Digest`, WebCrypto), the URI `artifact:sha256:<hex>`. Storing the same bytes again returns the first artifact: it may become pinned or live longer, never shorter, and the blob is rewritten (idempotent) in case it was lost outside maocode. Bytes are written before the catalog row, so a crash leaves at worst an orphan blob, never a row without bytes.
2. **Pluggable bytes.** `ArtifactStore` is a `Context.Service` with `write/read/remove` by key. The plugin uses a provided `ArtifactStore` when its setup has one (an R2 or S3 layer through `withSetupServices`), else the configured backend: the filesystem store fans out by the first two hex digits and renames a temporary file into place; the SQLite store keeps `artifact_blobs (key, bytes)`, the backend for a Durable Object or any host without a writable disk.
3. **Media types are sniffed.** A known signature (PNG, JPEG, GIF, WebP, PDF, ZIP, gzip) wins over anything declared; a declared image or PDF type without its signature is not trusted (it is text or octet-stream), so a renamed executable never reaches a model as an image. Then the declared type, then the name's extension, then text vs `application/octet-stream`.
4. **Read handles, not bytes.** `artifacts.get` returns `<expiresAt>.<HMAC-SHA256(id|expiresAt)>` signed with a per-database key stored in `artifact_handle_key`, so any process on the same database redeems it and nothing needs revoking. MCP and agent callers get metadata unless they ask for `include`. The HTTP route serves only image, PDF and plain-text types inline; everything else downloads as `application/octet-stream` with `nosniff` and a restrictive CSP, so a stored HTML or SVG never runs on the server's origin.
5. **URL fetching is bounded.** http(s) only; private hosts refused unless allowed; `content-length` checked first, then the body is read as a stream that fails past `maxBytes`; a deadline bounds the whole download.
6. **Retention.** Message attachments are pinned (a thread keeps its files); unpinned artifacts (tool output) expire after `retentionDays` or `ttlSeconds`. `artifacts.prune` and plugin start delete what expired; `artifacts.remove` deletes anything, with `confirm: true`.
7. **Model attachments stay references until the call.** The agent loop sends `Ref` attachments (`@maocode/agent-loop` history); this plugin resolves them in a `prepare` on `models.invoke`, and the models plugin turns `File` parts into Effect AI file parts for vision models or a description with a hint for the others (`models.list` marks `vision`). Decided in [plans/09-decisions.md](../../plans/09-decisions.md).

## Migrations

| Id                      | Plugin            | What it does                                         |
| ----------------------- | ----------------- | ---------------------------------------------------- |
| `001-artifacts-catalog` | `artifacts`       | `artifacts` table and indexes, `artifact_handle_key` |
| `001-artifact-blobs`    | `artifacts-blobs` | `artifact_blobs` (only when `store: 'sqlite'`)       |

## Tests

`pnpm exec vitest run plugins/artifacts` (20 in-process tests): digest dedupe and the file on disk, the SQLite store, handles (wrong artifact, tampered, expired with `TestClock`), removal opt-in, `maxBytes` (text, base64), `maxTotalBytes`, exactly-one-source, retention and prune with `TestClock`, path and URL sources against a loopback HTTP stub (private host refused, oversize body, non-http), sniffing; `messages.send` attachments (pinned, thread-tagged, references only, attachments-only messages, failure without posting, the hint without the plugin); model attachments through the scripted provider's prompt (vision file part, non-vision description, text inlining and descriptions, tool-result screenshot, image budget) and over HTTP for Anthropic (`image` base64 block) and an OpenAI-compatible server (`image_url` data URL). `packages/runtime/test/artifacts-route.system.test.ts` serves a handle over the server profile (200, 403, 400, HTML downloaded). CLI: `apps/cli/test/attachments.test.ts` (recorded output in `apps/cli/artifacts/chat-attach*.txt`, `artifacts-list.txt`, `print-mention-image.txt`). Web: `apps/web/test/attachments.system.test.ts` (screenshots `apps/web/artifacts/{desktop,phone}-attachments-*.png`). TUI: `apps/tui/test/__screens__/attachment-chip-80x16.txt`.

## Open

1. URL fetching follows redirects (fetch's default), and the private-host check reads the hostname, not the resolved address: a public name resolving to, or redirecting to, a private address passes. Pin the resolved address or refuse redirects before allowing agent-driven fetches on a LAN host.
2. No S3/R2 layer ships yet; the `ArtifactStore` interface is what one implements (put/get/delete by key).
3. Tool-produced images show in the web timeline only through the tool row's JSON; a thumbnail for tool results is not drawn yet.
4. Thumbnails in the web app are fetched as base64 through `artifacts.get` (works over the relay too); the HTTP route is used by links, not by the page.
5. `path` sources read any file the server process can read: the operation is a write that runs only when the user asked, and agents already have file tools, but an MCP client with `artifacts.put` exposed can read server files. Narrow it with an `admit` guard if MCP clients are untrusted.
6. Orphan blobs (a crash between the blob write and the catalog insert) are not swept.
