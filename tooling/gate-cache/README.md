# @notrecode/gate-cache

Do not redo a gate's work when nothing it reads changed. A gate declares the globs its answer depends on; this module
hashes the content of every file they select, and skips the run when the hash matches the key of its last green run.

## Use it

```ts
const outcome =
  yield *
  runCached({
    cache: { gate: 'regen docs/reference', root, globs: cacheInputsOf(entry), noCache: options.noCache },
    run: checkTheGenerator(),
  })
if (outcome.cached) yield * Console.log('docs/reference: skipped, its inputs and generated files are unchanged')
```

1. `runCached` skips the whole run: for a gate whose expensive step is a child process (`regen --check`, `typecheck`).
2. `value` skips one computation and returns the stored value: for a gate whose expensive step is one subprocess
   but whose cheap steps must still run (`map --check` reads the registry through three CLI boots, then resolves its own
   evidence paths every time). It is keyed as `runRecorded` is.
3. `runRecorded` is `runCached` keyed on what the last green run really read: for a gate whose check boots the CLI, where
   a glob wide enough to be safe matches almost every change (`regen --check`). See below.
4. `fingerprint` on its own, when the caller wants the key and not the cache.
5. A tool that asks several gates in a row passes them one `reads: GateCache.reads()`: the folders and files one gate read
   are not read again by the next, and every key stays the one the gate takes alone. Only for a run that writes no input.

## A key of recorded reads

`runRecorded` starts the check with [`record-reads.ts`](record-reads.ts) preloaded into its Node process and every Node
child of it. Each process writes down the files it read, the modules it loaded, the folders it listed and the paths it
asked for, there or not. The next run hashes exactly those: content, folder names, and whether each path exists. So an
added file in a listed folder, a deleted link target and a new manifest all rerun the check, and an edit of a file nobody
opened does not. `always` adds what decides the answer unread: the lockfile, the workspace manifests, the tool itself.

A record is used only when it is whole. A worker thread, a child that is not Node, `fs.glob` or an unknown native addon
is something nobody watched: the run says so in one line and is keyed on its declared globs. So is a process that died
without its record. A run is not stored when a file it read was written after it started.

## The rules

1. **A changed input always reruns the gate.** The key is a content hash of each selected file's path and bytes, never a
   timestamp, so a rewrite with the same bytes is a hit and one changed byte is a miss.
2. **Only a green run is recorded.** A red gate reruns every time until it is green; a skipped run never reports success
   it did not see.
3. **A gate's own outputs are inputs.** A generated file is hashed along with the sources that produce it, so a hand
   edit to one reruns its generator instead of being trusted.
4. **Globs are coarse on purpose.** One that matches too much only reruns the gate; one that matches too little is a
   wrong verdict. `node_modules` and `.git` are never walked.
5. **An input that cannot be read fails the gate** (`GateCacheFailure`) instead of being counted as unchanged.
6. **Nothing is committed.** The cache lives in `node_modules/.cache/notrecode-gates`; `NOTRECODE_GATE_CACHE_DIR` points it
   elsewhere (the tests use a temporary directory) and `--no-cache` forces the run.

## Measured

Before/after per gate, on this Mac: [verification/bench/gates/README.md](../../verification/bench/gates/README.md).
