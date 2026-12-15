# Dogfood J29: notrecode fixes a real `tsrs --lsp` diagnostic

What this records: the seeded defect, the disposable project, the red run and the green one, **what the language server
really answered** (verbatim), one scripted `notre` session on that project, and what a runner needs to reproduce it. This
is [plans/17](../../../plans/17-verification-debt.md) L1: a real `tsrs --lsp` server reports the error, and notrecode's
own tools carry it from report to cleared.

## The seeded defect

[`test/fixtures/agent-diagnostic/issue.ts`](../test/fixtures/agent-diagnostic/issue.ts) is a valid module of this
repository: `titleOf` reads the property literally named `title` instead of the caller's key, so it answers with the
fallback for every other title. Valid here, where `noPropertyAccessFromIndexSignature` is off; the disposable project
turns that flag on, which turns the same line into a `tsrs` error. The alias keeps the fixture compile-clean in the
repository's own typecheck and makes the seed a property of the project the dogfood writes, not of this tree.

## The harness

[`test/agent-diagnostic-dogfood.system.test.ts`](../test/agent-diagnostic-dogfood.system.test.ts) is a scripted agent —
a fixed list of steps and no model — over `testWorkspace` (a real kernel, tools-core and code-intel, a fresh temporary
project). Four steps: `code.diagnostics`, `fs.read`, `fs.edit`, `code.diagnostics`. There is no sleep anywhere: the LSP
client returns only the `publishDiagnostics` for the document version it sent, and the write's own finalizer asks the
same live connection. The server is the checkout's pinned `node_modules/.bin/tsrs`, else the bare name `tsrs` from
`PATH`; a server that never initializes fails the first assertion through `unchecked` rather than skipping.

## Red, with the fix omitted

Mutation: replace the `fs.edit` call with its literal result (`exact: 1, diagnostics: []`) so nothing is written.
`pnpm exec vitest run --project system plugins/code-intel/test/agent-diagnostic-dogfood.system.test.ts`:

```
FAIL … reads the seeded defect, edits exactly one file and sees the diagnostic clear
AssertionError: expected [ Array(1) ] to deeply equal []
+ [ { "col": 99, "file": "issue.ts", "line": 15,
+     "message": "Property 'title' comes from an index signature, so it must be accessed with ['title'].",
+     "severity": "error" } ]
```

The same mutation also fails the one-file diff, since nothing changed on disk. Green run: 1 file, 1 test, 167 ms.

## What the server really served

From the green run (`code.diagnostics { paths: ['issue.ts'] }`, verbatim, one line wrapped):

```json
{
  "diagnostics": [
    {
      "file": "issue.ts",
      "line": 15,
      "col": 99,
      "severity": "error",
      "message": "Property 'title' comes from an index signature, so it must be accessed with ['title']."
    }
  ],
  "checked": ["issue.ts"],
  "unchecked": [],
  "truncated": false
}
```

After `fs.edit` folded `issues.title?.title` into `issues[title]?.title`, the write's finalizer answered on the same
connection (`fs.edit`'s own output) and the recheck agreed:

```json
{ "path": "issue.ts", "exact": 1, "fuzzy": 0, "diagnostics": [] }
{ "diagnostics": [], "checked": [ "issue.ts" ], "unchecked": [], "truncated": false }
```

The whole-project diff names `issue.ts` only; `notes.txt` and `tsconfig.json` are byte-identical.

## The `notre` session

Scripted (`NOTRECODE_SCRIPTED_MODEL`), so this is **mechanics, not model autonomy**: no provider was contacted and no
tokens were spent. The run started with `PATH` as a shell has it, which is the interesting part.

- Scratch: `HOME=/tmp/j29-dogfood/user`, `NOTRECODE_HOME=/tmp/j29-dogfood/home`, project `/tmp/j29-dogfood/project`
  (the fixture plus a `tsconfig.json` with `noPropertyAccessFromIndexSignature`, and `project/node_modules` linked at
  this checkout's so a project-local `tsrs` exists). The live `~/.notrecode` was never opened.
- Brief: "A real tsrs diagnostic is seeded in issue.ts of this project. Use the code-intel tools: read the diagnostics,
  read the file, fix exactly that one file, then recheck that the diagnostic is gone." One run id, kept:
  **`ee92885f-9e6c-400e-a606-e2afc00947ee`**, thread `907afc7c-7bcb-47cd-b49e-1da0f76d5958`, agent `default`, model
  `scripted/default`, `5 steps`, `stopReason: stop`, completed in 849 ms.
- What it did, from `threads show`: `code.diagnostics issue.ts`, `fs.read issue.ts`, `fs.edit` (parked once on
  `approval mode ask`, then approved), `code.diagnostics issue.ts`, final text. The tool results are the four blocks
  above, captured inside the run rather than pasted into it.

### Two runs before it, and why

The same session without a project-local `tsrs` answered `checked: []` and
`unchecked: [{ file: "issue.ts", reason: "could not start the typescript language server (typescript-language-server
--stdio): NotFound … Install it (typescript-language-server, tsgo or tsrs) or point code-intel at it with
servers[].command." }]` — honest, never silently clean, and a dead end worth reporting (below). `fs.edit` then carried
no `diagnostics` field at all, which is the contract: "no diagnostics" never reads as "clean".

## Runner requirements

- Node 24 (`node apps/cli/src/main.ts` boots the CLI from source) and this checkout's `pnpm install`, which puts `tsrs`
  in `node_modules/.bin` (root `package.json` pins `tsrs 7.1.0-beta.tsrs4`).
- The system vitest project (`--project system`): the test starts a real language-server process.
- Linux x86_64, measured here: `1 passed`, `167 ms`; the CLI run above 849 ms. Both are wall-clock notes, not
  assertions.
- No network, no credentials, no model: a scripted replay only.

## Friction found, not fixed here (outside this order's Own)

1. **`tsrs` on `PATH` is not a candidate.** `code.diagnostics` advertises `tsgo --lsp` or `tsrs --lsp`, but
   `src/lsp/servers.ts` looks in the _project's_ `node_modules/.bin` (all three candidates) and then only for the
   literal `typescript-language-server` on `PATH`. A machine with `tsrs` installed globally and no project-local
   `node_modules` gets the NotFound above, naming a binary the user never asked for. Recovery the message does offer:
   configure `servers[].command` — which is what the resolver should have found on `PATH`.
2. **The failure is a tool result, not an error.** `isError: false` with an `unchecked` reason is right for a partial
   answer; for a _single_ file the answer is empty and the model's only signal is prose inside the JSON. A scripted run
   never notices; a model can spend a turn on it.
