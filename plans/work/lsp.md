> Status (2026-11-27): **Landed**. A (transport), B (edit plan), C (preview, operations and docs): klyxxtzv, oztputwz, olookzko, srmwvnql.

# Plan: lsp — rename and code actions through the language server (VISION §4.4)

Base: `main@origin` c1544295. All paths are relative to the executor workspace root.

## Goal and evidence

`plugins/code-intel` has a JSON-RPC LSP client (`src/lsp/client.ts`) that only does diagnostics and `workspace/symbol`.
There are no definition or references operations, and the README "Open 6" says it has no rename and no code actions.
Add a preview-first rename and code actions. Each one first previews the server's `WorkspaceEdit` as a per-file diff,
then applies it **through `fs.applyPatch`**. Going through that tool means the approval guard, format and diagnostics
finalizers, read receipts, checkpoints and the workspace diff all see the change.

Measured on this checkout (Apple M4, `node_modules/.bin/tsrs`, probe script spawning `tsrs --lsp --stdio`, 0.33 s wall):
1. `capabilities.renameProvider = {prepareProvider:true}`, `codeActionProvider.codeActionKinds = [quickfix,
   source.organizeImports.ts, …]`, `positionEncoding = utf-16`, no `executeCommandProvider`.
2. `textDocument/rename` on `greet` in `a.ts`, with only `a.ts` and `c.ts` opened, returned `{changes:{a.ts,b.ts,c.ts}}`.
   That includes the unopened `b.ts`, so the client must sync the files the server names before trusting its ranges.
3. `textDocument/codeAction` with `only:['source.organizeImports']` (prefix match works) returned
   `[{title:'Organize Imports', kind:'source.organizeImports.ts', edit:{changes:{c.ts:[…]}}}]`.
4. tsrs reported URIs under `/var/folders/...` without resolving symlinks, so no realpath mapping is needed.
5. `typescript-language-server` and `tsgo` are not installed. The real-server test therefore uses `tsrs` and skips when
   `node_modules/.bin/tsrs` is absent.

Approvals: the apply operations invoke `fs.applyPatch` with the caller's invocation. In `ask` mode the nested call
raises `ApprovalRequired`. The agent loop then grants only the **outer** call (`code.rename` + its input), and
`plugins/agent-loop/src/turn.ts:427` re-runs it. So code-intel must claim the approval issuer the way codemode does
(`plugins/codemode/src/program.ts:83-137`):
1. When it catches the nested ask, re-raise it as `ApprovalRequired` on the outer operation.
2. On the re-run, if `approverOf(CurrentApproval, outer call)` names an approver, mint a grant for the exact
   `fs.applyPatch` input.
3. Add `'code-intel'` to `approvalIssuers` in `packages/runtime/src/vocabulary.ts`.

## Design (fixed, do not redesign)

1. Operations:
   1. `code.renamePreview` (query).
   2. `code.rename` (mutation).
   3. `code.actions` (query: lists actions, each with a preview).
   4. `code.applyAction` (mutation).
2. Positions are 1-based `line`/`col`. `col` counts UTF-16 units, so it equals the JS string index + 1.
3. Stale guard, three layers:
   1. The target document and every file the server names are synced (`didOpen`/`didChange`) with the current disk
      text. When the answer names files that were not synced, sync them and re-request **once**. A file still unsynced
      after that is refused.
   2. A `TextDocumentEdit.textDocument.version` that is a number and differs from the version we sent is refused.
   3. `editHash` is the sha256 of the planned changes, including every file's **before** text. The apply operations
      recompute the plan and refuse with `stale` when the hash differs from the one in the input.
4. Resource operations become apply_patch hunks:
   1. create → `*** Add File`.
   2. rename → `*** Update File` + `*** Move to`.
   3. delete → `*** Delete File`. It needs `allowDelete: true` in the apply input: an explicit field with no default,
      passed to `fs.applyPatch`.
   4. Refused with a reason: deleting a directory, renaming onto an existing file, a file renamed and then recreated,
      paths outside the workspace, files over 1 MiB or missing.
5. Exactness: the patch is checked by running tools-core's own `parsePatch` + `applyChunks` locally. If the result is
   not byte-equal to the server's result, regenerate that file as one full-file chunk and check again; if it still
   differs (CRLF, no final newline), refuse the file.
6. Any refusal makes the whole edit unappliable (`editHash: null`). A partial rename would break code.
7. Code actions that cannot be applied are listed with a reason and never executed:
   1. A bare `Command`, or an action with both `edit` and `command` ("runs a server command maocode does not execute").
   2. `disabled.reason`.
   3. No edit after `codeAction/resolve`.
8. Server-initiated `workspace/applyEdit` is answered `{applied:false, failureReason}`.

## Chunks

1. **Chunk A** (executor 1, `lsp-a`): `src/lsp/protocol.ts`, `src/lsp/client.ts`, `test/fixtures/fake-lsp.mjs`,
   `test/lsp.system.test.ts`.
2. **Chunk B** (executor 2, `lsp-b`, parallel with A): new `src/workspace-edit.ts`, new `test/workspace-edit.test.ts`,
   and the `exports` of `plugins/tools-core/package.json`.
3. **Chunk C** (executor 1, after A and B land in one workspace): contracts, `src/refactor.ts`, plugin wiring, harness,
   integration tests, runtime/exposure/agent-loop lists, README.

Create the workspaces with `node tooling/agent-workspace/main.ts lsp-a` (and `lsp-b`). For C, the lead rebases B onto A
(or C starts in `lsp-a` after `jj new` on top of both).

### Chunk A — client transport (no decoding of edits here)

A1. `src/lsp/protocol.ts` `initializeParams`: extend `capabilities`:
1. Under `workspace`, add:
   1. `workspaceEdit: { documentChanges: true, resourceOperations: ['create','rename','delete'], failureHandling: 'abort' }`
   2. `applyEdit: false`
2. Under `textDocument`, add:
   1. `rename: { dynamicRegistration: false, prepareSupport: false }`
   2. `codeAction: { dynamicRegistration: false, isPreferredSupport: true, disabledSupport: true, dataSupport: true,
      resolveSupport: { properties: ['edit'] }, codeActionLiteralSupport: { codeActionKind: { valueSet: ['', 'quickfix',
      'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports',
      'source.fixAll'] } } }`
3. Top level: `general: { positionEncodings: ['utf-16'] }`.

Check: `pnpm exec vitest run plugins/code-intel/test/protocol.test.ts` → pass.

A2. `src/lsp/client.ts`. Add to the `LspClient` interface and to the returned object:
1. `sync: (input: {uri, languageId, text}) => Effect<number, CodeIntelFailure>`. Reuse the `open` map:
   1. If the uri is already open with the same text, return its version.
   2. Otherwise bump the version, store it, and send `didOpen` (first time) or `didChange` (full text, same shape as
      L265-275).
   3. Return the version.
   4. Do not touch `diagnostics`.
2. `versionOf: (uri: string) => number | undefined`: `open.get(uri)?.version`.
3. `rawDiagnostics: (uri: string) => ReadonlyArray<Json>`: a new `raw = new Map<string, ReadonlyArray<Json>>()`. Fill it:
   1. In `publish`, decode `params` with `Schema.decodeUnknownOption(Schema.Struct({ uri: Schema.String, diagnostics:
      Schema.Array(Schema.Json) }))`.
   2. In the pull branch (L284-289), decode `outcome.result` with `Schema.Struct({ items: Schema.Array(Schema.Json) })`.
   3. Keep the full JSON (servers need `data`/`code` for quickfixes).
4. `features: { rename: boolean; codeActions: boolean; resolveCodeActions: boolean }`:
   1. Extend `decodeInitialized` with `renameProvider: optionalKey(Json)` and `codeActionProvider: optionalKey(Json)`.
   2. `rename` = present and not `false`; `codeActions` = present and not `false`.
   3. `resolveCodeActions` = `codeActionProvider` is an object with `resolveProvider === true`. Decode it with
      `Schema.Struct({ resolveProvider: Schema.optionalKey(Schema.Boolean) })`, never a cast.
   4. Build a mutable record set in the `Effect.tap` at L337 and return it.
5. `filesChanged: (changes: ReadonlyArray<{uri: string; type: 1|2|3}>) => Effect<void, CodeIntelFailure>`: notify
   `workspace/didChangeWatchedFiles` with `{ changes }`. For type 3 (deleted), also `open.delete(uri)`.
6. In `answerServerRequest` (L171): for method `'workspace/applyEdit'`, answer `{ applied: false, failureReason: 'maocode
   applies language-server edits only through code.rename and code.applyAction' }`.

A3. `test/fixtures/fake-lsp.mjs`. Keep the `@effect/platform-node` style and add **no `node:` imports** (a test greps
child scripts).
1. Store docs as `{ text, version }`.
2. Process messages sequentially: `let chain = Promise.resolve(); chain = chain.then(() => handle(msg)).catch(() => {})`.
3. Capabilities add `renameProvider: true` and `codeActionProvider: { codeActionKinds: ['quickfix','source.organizeImports',
   'refactor'], resolveProvider: true }`.
4. Env `FAKE_LSP_OPEN_LOG`: append `uri\n` on every didOpen (with `fs.writeFileString(..., {flag:'a'})`).
5. `textDocument/rename`:
   1. Word = `/[A-Za-z_$][\w$]*/` run covering `position.character` in that doc line.
   2. Candidate files: all docs, plus env `FAKE_LSP_EXTRA` (comma-separated root-relative paths) read from disk with
      FileSystem when not in docs.
   3. Edits: every whole-word occurrence → `newName`.
   4. Env `FAKE_LSP_RENAME_MODE`:
      - unset: `{changes:{uri:[TextEdit]}}`
      - `documentChanges`: `[{textDocument:{uri, version: doc?.version ?? null}, edits}]`
      - `stale-version`: like `documentChanges` but version + 5
      - `null`: `null`
6. `textDocument/codeAction`: return this list, filtered by `context.only` (a kind matches when it equals an entry or
   starts with `entry + '.'`; Commands have no kind and are kept only without `only`). `U` = request uri, `R` = rootUri:
   1. If `context.diagnostics` has message `boom here` on line L:
      `{title:'Fix BOOM', kind:'quickfix', isPreferred:true, edit:{changes:{[U]:[{range:L,0..L,4, newText:'BAM!'}]}}}`.
   2. `{title:'Organize imports', kind:'source.organizeImports', data:{uri:U}}`. `codeAction/resolve` returns it plus
      `edit:{changes:{[U]:[{range:0:0..0:0,newText:'// organized\n'}]}}`.
   3. `{title:'Extract to new file', kind:'refactor.extract', edit:{documentChanges:[{kind:'create',uri:R+'/extracted.ts'},
      {textDocument:{uri:R+'/extracted.ts',version:null},edits:[{range:0:0..0:0,newText:'export const extracted = 1\n'}]}]}}`
   4. `{title:'Rename file', kind:'refactor.move', edit:{documentChanges:[{kind:'rename',oldUri:U,newUri:U.replace(/\.ts$/,'.renamed.ts')}]}}`
   5. `{title:'Delete file', kind:'refactor.delete', edit:{documentChanges:[{kind:'delete',uri:U}]}}`
   6. `{title:'Run server command', command:'fake.run'}`
   7. `{title:'Disabled action', kind:'refactor', disabled:{reason:'nothing selected'}}`
   8. `{title:'Edit and command', kind:'refactor', edit:{changes:{}}, command:{title:'after', command:'fake.after'}}`

A4. `test/lsp.system.test.ts`: add tests using `withFakeServer`:
1. `features` = all three true.
2. `sync` returns 1 then 1 (same text) then 2 (changed text), and `versionOf` matches.
3. `request('textDocument/rename')` after `sync` returns `changes` keyed by the uri.
4. `rawDiagnostics(uri)` after `diagnostics()` on `BOOM` text holds an item with `message:'boom here'` and `source:'fake'`.
5. A `workspace/applyEdit` answer cannot be driven from the fake. Skip it and note in the PR body that it is only
   covered by review.

Before/after: the new tests fail to compile before A2 (`client.sync` missing).
Check: `pnpm exec vitest run plugins/code-intel/test/lsp.system.test.ts` → all pass. Rerun alone if a timeout shows under load.

### Chunk B — pure WorkspaceEdit engine (`src/workspace-edit.ts`)

B1. `plugins/tools-core/package.json` `exports`: add `"./patch": "./src/patch.ts"`. Nothing else in tools-core.

B2. Schemas (decode once, at the boundary). `Range` = `{start:{line,character}, end:{…}}` with `Schema.Int`:
1. `TextEdit = Struct({ range: Range, newText: String })`. Annotated edits decode too, because excess keys are ignored.
2. `TextDocumentEdit = Struct({ textDocument: Struct({ uri: String, version: optionalKey(NullOr(Int)) }), edits: Array(TextEdit) })`
3. `CreateFile = Struct({ kind: Literal('create'), uri, options: optionalKey(Struct({ overwrite: optionalKey(Boolean), ignoreIfExists: optionalKey(Boolean) })) })`
4. `RenameFile = Struct({ kind: Literal('rename'), oldUri, newUri, options: (same) })`
5. `DeleteFile = Struct({ kind: Literal('delete'), uri, options: optionalKey(Struct({ recursive, ignoreIfNotExists })) })`
6. `WorkspaceEdit = Struct({ changes: optionalKey(Record(String, Array(TextEdit))), documentChanges:
   optionalKey(Array(Union([CreateFile, RenameFile, DeleteFile, TextDocumentEdit]))) })`
7. `CodeAction = Struct({ title, kind: optionalKey(String), isPreferred: optionalKey(Boolean), disabled:
   optionalKey(Struct({reason: String})), edit: optionalKey(WorkspaceEdit), command: optionalKey(Json), data:
   optionalKey(Json) })`
8. `ActionOrCommand = Union([Struct({ title: String, command: String }), CodeAction])`. Put the Command first: a bare
   Command has a string `command`.

B3. `applyTextEdits(text, edits)` → `{ok:true, text} | {ok:false, reason}`:
1. Compute line start offsets for `\n`, `\r\n` and `\r`.
2. Offset = lineStart + min(character, lineLength). A line past the end clamps to `text.length`.
3. Sort by start offset; a stable sort keeps insertion order for equal starts.
4. Overlap (`next.start < prev.end`) → `{ok:false, reason:'the server sent overlapping edits'}`.
5. Apply from the last edit to the first.

B4. `planWorkspaceEdit({ edit, root, path, read, versions })` → `Effect<{ changes: FileChange[]; refused: Refusal[] }>`.
Types:
1. `read: (absolute) => Effect<{_tag:'File',text}|{_tag:'Missing'}|{_tag:'Directory'}|{_tag:'TooLarge'}>`
2. `versions: (uri) => number|undefined`
3. `FileChange = { path, action: 'add'|'update'|'delete', movedTo: string|null, before: string|null, after: string|null }`
   (paths workspace-relative, `/`-separated)
4. `Refusal = { path: string|null, reason: string }`

Algorithm:
1. Ops come from `documentChanges` when present (in order). Otherwise they are `changes` entries sorted by uri, each
   taken as an unversioned TextDocumentEdit.
2. Uri → absolute path with `decodeURIComponent(new URL(uri).pathname)`. A non-`file:` uri → refusal. Then
   `WorkspacePaths.locate`; `undefined` → refusal `leaves the workspace root`.
3. Virtual entries: `Map<absolute, { content: string|null; origin: string|undefined }>`. Load lazily from `read`:
   1. File → `{content:text, origin:abs}`, and remember `disk.set(abs, text)`.
   2. Missing → `{content:null, origin:undefined}`.
   3. Directory or TooLarge → refusal.
4. TextDocumentEdit:
   1. If `version` is a number, `versions(uri)` is defined, and they differ → refusal `the server answered for version X,
      maocode sent Y`.
   2. `content === null` → refusal `edits a file that does not exist`.
   3. Otherwise `applyTextEdits`; a failure → refusal.
5. CreateFile:
   1. If the file exists: with `overwrite`, set content to `''`; with `ignoreIfExists`, skip; otherwise refuse
      `exists`.
   2. Otherwise set content to `''`.
6. RenameFile:
   1. Missing source → refuse.
   2. Destination exists: with `ignoreIfExists`, skip; otherwise refuse `renaming onto an existing file is not
      supported`.
   3. Otherwise set `dest = {content: src.content, origin: src.origin}` and `src = {content:null, origin:undefined}`.
7. DeleteFile:
   1. Directory → refuse `deleting directories is not supported`.
   2. Missing: with `ignoreIfNotExists`, skip; otherwise refuse.
   3. Otherwise set content to `null`.
8. Final pass:
   1. For each entry with content:
      - origin `undefined` → `add`.
      - origin === key → `update` when `content !== disk.get(origin)`.
      - otherwise → `update`, path=rel(origin), movedTo=rel(key). If the origin key itself holds content, refuse
        `renamed and recreated in one edit`.
   2. Each `disk` path that is not used as an origin and whose entry content is `null` → `delete`.
   3. Sort by path.

B5. Hunks:
1. `lineOps(before, after)`: split both on `\n` and drop one trailing `''`.
2. Strip the common prefix and suffix lines.
3. On the middle, run a classic LCS DP (`Uint32Array((n+1)*(m+1))`) when `n*m <= 2_000_000`; otherwise all `-` then
   all `+`.
4. Emit ops `{marker:' '|'-'|'+', text}`.
5. `hunks(ops, context=3)`: group change runs, merging two runs when ≤ 6 unchanged lines separate them. Each hunk keeps
   up to 3 context lines on each side and records 1-based `oldStart, oldCount, newStart, newCount`. A count of 0 uses
   start-1, as in GNU diff.

B6. Renderers:
1. `unifiedDiff(change, maxLines=200)`:
   1. `--- a/<path>` or `/dev/null`, then `+++ b/<movedTo ?? path>` or `/dev/null`.
   2. `@@ -s,c +s,c @@` hunks.
   3. Past `maxLines`, cut and append `… N more lines`.
   4. Also return `additions`, `deletions`.
2. `patchOf(changes, fullFile: ReadonlySet<string>)`: `*** Begin Patch\n`, then per change:
   1. add → `*** Add File: p` + `+line` for each line of `after`.
   2. delete → `*** Delete File: p`.
   3. update → `*** Update File: p`, `*** Move to: q` when moved, then each hunk as `@@` + marker lines. Files in
      `fullFile` get one chunk: all old lines `-`, then all new lines `+`. Skip chunks when before === after (pure
      move).
   4. Close with `*** End Patch\n`.

B7. `checkExact(changes)` → `{ fullFile: Set<string>; refused: Refusal[] }`. For each add or update change:
1. Run `parsePatch(patchOf([change], none))` and apply its hunk: Add → `hunk.content`; Update →
   `applyChunks(before, chunks).content`.
2. Equal to `after` → ok.
3. Otherwise retry with the path in `fullFile`.
4. Still unequal → refusal: `fs.applyPatch would not reproduce this edit exactly (CRLF line endings or no final newline);
   edit the file with fs.edit instead`.

B8. `editHashOf(changes, digestHex)`:
1. `digestHex(new TextEncoder().encode(JSON.stringify(changes.map(c => [c.path, c.action, c.movedTo, c.before,
   c.after]))))`.
2. `digestHex` is `(data) => digest.digestHex(Digest.sha256, data)` from `effect/crypto`.

B9. `test/workspace-edit.test.ts` (in-process; use `NodeServices.layer` for Path; `read` backed by an in-memory record).
Each test is falsifiable:
1. Multi-line `applyTextEdits` with insert + replace + delete on CRLF text: offsets are right.
2. Overlap → error.
3. `changes` vs `documentChanges` planning:
   1. create + edit → add with content.
   2. rename → update+movedTo.
   3. delete → delete.
   4. rename onto an existing file → refused.
   5. Stale version → refused.
   6. Outside root → refused.
4. Hunks: two distant edits in a 40-line file give **two** hunks with correct headers.
5. Repeated context: before `p\nq\nr\ns\nt\nu\nX\np\nq\nr\ns\nt\nu\n`, after inserts `N\n` after the second `r`.
   `checkExact` puts the file in `fullFile`, and the patch reproduces the after text. Show the "before": with the
   fallback removed, the test fails.
6. CRLF before → refused.
7. `editHashOf` changes when one before text changes.

Check: `pnpm exec vitest run plugins/code-intel/test/workspace-edit.test.ts` → pass.

### Chunk C — operations, approvals, wiring, tests (after A+B)

C1. `src/contracts.ts`:
1. Add `defaults.refactorTimeoutMs = 10_000` and `defaults.diffLines = 200`.
2. Add the schemas:
   1. `EditFile { path, action: Literals(['add','update','delete']), movedTo: NullOr(String), diff: String, additions:
      Int≥0, deletions: Int≥0 }`
   2. `EditRefusal { path: NullOr(String), reason }`
   3. `EditPreview { files: Array(EditFile), refused: Array(EditRefusal), editHash: NullOr(String), deletes: Boolean }`
   4. `class CodeEditFailed extends Schema.TaggedError('CodeEditFailed', { reason: Literals(['no-server','nothing',
      'refused','stale','not-found','deletes','patch-failed']), message: String, hint: String })`
3. Operations. `Target = { path: String, line: Positive, col: Positive }`. Every `timeoutMs` is `optionalKey(Positive)`.
   1. `codeRenamePreview` (query). Input `{...Target, newName: String.check(isMinLength(1)), timeoutMs}`. Output
      `{ preview: EditPreview, servers: Array(String), note: NullOr(String) }`.
   2. `codeRename` (mutation). Input `{...Target, newName, editHash: String, allowDelete: optionalKey(Boolean), timeoutMs}`.
      Output `fsApplyPatch.output`. Error `CodeEditFailed`.
   3. `codeActions` (query). Input `{...Target, endLine?, endCol?, only?: Array(String), limit?: Positive, timeoutMs}`.
      Output `{ actions: Array(Struct({ title, kind: NullOr(String), preferred: Boolean, applicable: Boolean, reason:
      NullOr(String), preview: NullOr(EditPreview) })), servers, note }`.
   4. `codeApplyAction` (mutation). Input = the `codeActions` input minus `limit`, plus `title: String, editHash: String,
      allowDelete?`. Output and error as for `codeRename`.
4. Mutation descriptions must contain "Runs only when the user asked" (audit `consent` regex). Each must also say:
   1. It previews nothing: call the preview first and pass its `editHash`.
   2. It writes through fs.applyPatch, so the approval mode and checkpoints apply.
   3. `allowDelete` is required when the preview says `deletes`.
5. Query descriptions say they change nothing.
6. Append the four operations to `codeIntelOperations`, and export them plus `CodeEditFailed`/`EditPreview` from
   `src/index.ts`.

C2. New `src/refactor.ts` (class `Refactor` with static methods, like `Diagnostics`). Deps: `{ pool, fs, path, settings,
digestHex, approvals: ApprovalIssuerShape | undefined }`.
1. `target(input)`:
   1. Find the root with `WorkspacePaths.rootOf`, then `locate`, then `pool.clientForFile`.
   2. Read the text with `readSmallText` (1 MiB limit).
   3. Get the uri with `uriOf` and the languageId as in `diagnostics.ts:67`.
   4. `client.sync`.
2. `answer(request)`: the request returns a WorkspaceEdit Json. Decode it with `Schema.decodeUnknownOption(WorkspaceEdit)`.
3. `syncTouched(client, edit)` → the list of newly synced uris:
   1. Touched uris = every TextDocumentEdit uri + rename `oldUri` + `changes` keys.
   2. Sync each one inside the root whose `client.versionOf(uri)` is `undefined` and that exists on disk.
4. `preview(edit, client)`:
   1. `planWorkspaceEdit` → `checkExact` → `editHashOf`.
   2. Build `EditPreview` (`editHash` null when anything is refused or there are no changes; `deletes` = any delete).
   3. Also return the `changes` and `fullFile` set for apply.
5. Rename flow:
   1. `target`.
   2. `client.features.rename` false → note or `no-server`.
   3. Request `textDocument/rename` `{textDocument:{uri}, position:{line:line-1, character:col-1}, newName}` with
      `timeoutMs ?? defaults.refactorTimeoutMs`.
   4. `null` or decode failure → note or `nothing`.
   5. `syncTouched`; if it synced anything, re-request once, and refuse any uri still unsynced.
   6. `preview`.
6. Actions flow:
   1. `target`.
   2. `client.diagnostics(...)` with the configured timeout (ignore its result).
   3. Context diagnostics = `client.rawDiagnostics(uri)` items whose decoded range overlaps the request range. The range
      defaults to the caret.
   4. Request `textDocument/codeAction` `{textDocument:{uri}, range, context:{diagnostics, only, triggerKind:1}}`.
   5. Decode each item with `ActionOrCommand`. Cap at `limit ?? 20`.
   6. Per item:
      - Command → not applicable, reason `runs a server command that maocode does not execute`.
      - `disabled` → its reason.
      - No edit and `features.resolveCodeActions` → `codeAction/resolve` with the original JSON item.
      - `command` present alongside the edit → not applicable.
      - Otherwise `syncTouched` + `preview` (re-request is not needed for actions; refuse unsynced uris instead).
7. Apply (shared by `code.rename` and `code.applyAction`):
   1. Recompute through the same flow; for `code.applyAction`, the first action with `title === input.title`, or
      `not-found` (hint: list them with code.actions).
   2. Refusals → `refused`. Hash mismatch → `stale` (hint: run the preview again and review the new diff). Deletes
      without `allowDelete === true` → `deletes`.
   3. `patchInput = deletes ? { patch, allowDelete: true } : { patch }`, decoded with
      `Schema.decodeUnknownEffect(fsApplyPatch.input)`.
   4. `approver = deps.approvals?.approverOf(yield* CurrentApproval, { operationId: <outer op id>, input })`.
   5. When there is an approver, `grant = deps.approvals.issue({ operationId: fsApplyPatch.id, input: patchInput, by:
      approver })`.
   6. `invoke(fsApplyPatch, patchInput)`, piped through `withApproval(grant)` when there is a grant.
   7. `catchTag('ApprovalRequired')` → `new ApprovalRequired({ operationId: <outer op id>, reason: `${outer} writes N
      file(s) through fs.applyPatch: ${e.reason}`, by: e.by, hint: 'Approve this call; it re-checks editHash and applies
      the same edit.' })`.
   8. Map `PatchFailed | FileExists | FileNotFound | NotAFile | FileTooLarge | PathOutsideWorkspace | FsFailure` to
      `patch-failed` (message + hint from the error).
   9. On success, call `client.filesChanged` (add 1, update 2, delete 3; a move is 3 for the old path and 1 for the new
      one). Return the applyPatch output.
8. Spans: wrap each flow in `Effect.withSpan('language-server rename' | 'language-server code-actions', { attributes: {
   language, files: n } })`.

C3. `src/plugin.ts` setup:
1. `const approvals = Option.getOrUndefined(yield* claimApprovalIssuer)` as the **first** statement (the claim closes
   when setup ends).
2. `const digest = Context.get(yield* Layer.build(Digest.layerWebCrypto), Digest.Digest)`. If the build needs
   `SecureRandom`, copy `plugins/artifacts/src/plugin.ts:158`.
3. Add 4 `contribute(op).impl({ name, strength:'default', run })`. The query impls end in `Effect.orDie` like
   `Diagnostics.run`; the mutations keep their typed errors.

C4. `packages/runtime/src/vocabulary.ts:12`:
1. Change the list to `['agent-loop', 'codemode', 'mcp', 'envelopes', 'code-intel']`.
2. Extend the doc comment: "code intel applies an approved rename or code action through fs.applyPatch".

C5. `plugins/mcp/src/harness-exposures.ts`: after `{ _tag: 'Tool', operation: 'code.symbols' }` (L681) add four
`{ _tag: 'Tool', operation: 'code.renamePreview' }`-style entries. This file is shared with other wave-5 tasks: append
only, no reformatting. Then `plugins/agent-loop/src/settings.ts` `optionalDefaultTools`: add the four ids after
`'code.symbols'`.

C6. `test/harness.ts`:
1. Add options `approvals?: ApprovalsOptions` (adds `approvalsPlugin(approvals)`) and `issuers?: ReadonlyArray<string>`.
2. Create `const issuer = makeApprovalIssuer()`, pass `makeKernel(plugins, { approvalIssuer: issuer, approvalIssuers:
   options.issuers ?? ['code-intel'] })`, and return `issuer`.
3. Copy `agentIn` from `plugins/tools-core/test/harness.ts:6`.

C7. `test/refactor.system.test.ts` (fake LSP; each test `it.live(..., 10_000)` with the reason "spawns the fake server").
1. renamePreview: diff shows `-const a = greet` / `+const a = hello`, `editHash` is a 64-hex string, disk unchanged.
2. rename with that hash: disk changed; `result.changes` = `[{path:'src/a.ts',action:'update',movedTo:null}]`; the same
   thread can `fs.edit` the file with no `fs.read` (the receipt came from tools-core).
3. Extra file: `FAKE_LSP_EXTRA=src/b.ts` + `FAKE_LSP_OPEN_LOG`: preview lists both files and the log contains `src/b.ts`.
4. Stale: preview → `fs.read` + `fs.write` change → rename with the old hash → `CodeEditFailed` reason `stale`, file
   keeps the fs.write content.
5. `FAKE_LSP_RENAME_MODE=stale-version` → `refused[0].reason` matches `/version/`, `editHash` null; apply → `refused`.
6. `FAKE_LSP_RENAME_MODE=null` → note set, apply → `nothing`.
7. code.actions on `const a = BOOM\n`, checking each action:
   - `Fix BOOM` applicable, preferred.
   - `Organize imports` applicable (resolved).
   - `Run server command` not applicable, reason `/server command/`.
   - `Disabled action` reason `nothing selected`.
   - `Edit and command` not applicable.
8. applyAction:
   1. `Extract to new file` → `extracted.ts` content.
   2. `Rename file` → `src/a.renamed.ts` exists, `src/a.ts` gone.
   3. `Delete file` without allowDelete → `deletes`; with it → removed.
   4. Unknown title → `not-found`.
9. Approvals (`approvals: {}` = ask, agent invocation):
   1. `code.rename` fails `ApprovalRequired` with `operationId:'code.rename'`, disk unchanged.
   2. Re-invoke under `withApproval(issuer.issue({operationId:'code.rename', input, by:'alice'}))` → disk changed.
   3. Same flow with `issuers: []` → the re-run still fails `ApprovalRequired`. This is the "before" proof of the bridge.
10. A CRLF file → preview `refused` matches `/CRLF/`.
11. A path outside the workspace → note / `no-server`.

C8. `test/tsrs-refactor.system.test.ts`:
1. Copy the discovery from `test/tsrs.system.test.ts`, and use `describe.skipIf(nativeServer === undefined)` with the
   skip reason in the describe name.
2. Files:
   1. `tsconfig.json` `{"compilerOptions":{"strict":true,"noEmit":true,"allowImportingTsExtensions":true,"module":"nodenext"}}`
   2. `a.ts` `export const greet = (n: string) => n\nexport const x = greet("a")\n`
   3. `b.ts` `import { greet } from "./a.ts"\nexport const y = greet("b")\n`
   4. `c.ts` `import { y } from "./b.ts"\nimport { greet, x } from "./a.ts"\nexport const z = greet("c")\n`
3. Rename at `a.ts` 1:14 → `hello`: the preview lists a.ts, b.ts and c.ts; apply → every file contains `hello`, none
   contains `greet`.
4. `code.actions` on `c.ts` 1:1 with `only:['source.organizeImports']` → an applicable action. Apply it → `c.ts` no
   longer imports `y`.
5. Timeouts 20 s / test 60 s, with the reason "real server start".

C9. Docs:
1. `plugins/code-intel/README.md`: operations table rows, a "Rename and code actions" section (design points 3-8 in
   prose), tests list entries; replace Open 6 with the remaining gaps: `prepareRename`, server commands, `didClose`,
   whole-file chunk fallback.
2. `docs/catalog/code-intel.md`: one use-case line.
3. `VISION.md` line 101 → `4. ✓ Rename and code actions through the language server: a diff preview first, then the same
   edit path and approvals as any file change.`
4. `plans/14-gap-audit.md` L262 last cell: drop "no rename/code actions"; L599 → ✓.

## Do not touch

1. The other session's files:
   - `apps/web/src/**`
   - `apps/web/src/dev.ts`
   - `plugins/webmcp/src/driver.ts`
   - `plans/28-goals-queue-todos.md`
   - `.agents/skills/real-model-ui-qa/**`
2. Shared or generated files, which the lead regenerates once after merging wave 5. Do not run their generators:
   - `docs/reference/**`
   - `packages/sdk/src/generated/**`
   - `packages/conformance/**`
   - `.agents/skills/verify-maocode/references/feature-map.md`
   - `apps/cli/artifacts/**`
3. Anything else in `plugins/tools-core` except the `package.json` export line.
4. `plugins/agent-presets` (task `small` edits it).

## Done criteria (run in the executor workspace)

1. `pnpm exec vitest run plugins/code-intel` → all files pass. The tsrs files pass or show as skipped.
2. `pnpm exec vitest run plugins/tools-core packages/runtime plugins/agent-loop/test apps/cli/test/w1.test.ts` → pass.
3. `node --run typecheck` → 0 errors.
4. `node --run lint` → ratchet OK and no new knip findings (the new exports are imported by `src/index.ts` or tests).
5. `node --run fmt` then `node --run fmt:check` → clean.
6. `node --run audit -- plugins/code-intel` → no `op-description` or `consent` findings for the four new operations.
7. `node --run docs:check`: report its output. Expected failures are only the stale generated references for the four
   new operations, which the lead regenerates.

## Traps

1. Use `node --run <script>`, never `pnpm run` (it reinstalls). Arguments go after `--`.
2. The default test timeout is 2 s. Every spawning test sets a timeout with a reason. On a timeout under load, rerun
   the file alone before debugging.
3. Add no `node:` imports anywhere, the fake fixture included (`packages/transport/test/no-node-imports.test.ts`).
   Use FileSystem from `@effect/platform-node`.
4. Call `claimApprovalIssuer` synchronously at the very start of setup, before any fork or `yield*` of a long effect.
   Otherwise the claim is spent or closed.
5. The approval key is `JSON.stringify` of the **decoded** input. Build the nested grant from the decoded `patchInput`,
   and in tests pass outer inputs with keys in schema order.
6. `parsePatch` trims the whole patch and treats an unprefixed empty line as context. Always prefix every chunk line,
   an empty content line included (`+`, `-` or a space).
7. `applyChunks` normalizes CRLF and always ends with `\n`. Only `checkExact` decides what is safe. Never "fix" a file
   by writing the server text directly.
8. The diagnostics finalizer on `fs.applyPatch` re-syncs only `maxFiles` (5) changed files. `filesChanged` covers the rest.
9. The existing `diagnostics()` caches push results for unchanged text. Do not route `sync` through it.
10. Do not commit with jj; the lead commits. Report: changed files, the commands above with their pass/fail lines, and
    anything unverified.
