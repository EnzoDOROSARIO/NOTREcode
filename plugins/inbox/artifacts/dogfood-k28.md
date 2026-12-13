# Dogfood K28 — a mention that lands on the wrong participant

What this records: the mention collision, the red run on unchanged source, the fix, one notrecode agent session on a
synthetic collaboration project, and what that session did and did not prove.

## The bug

`plugins/inbox/src/mentions.ts` resolved a token with one pass over the candidate list:

```ts
const candidate = options.candidates.find(entry => entry.id === token || (entry.name ?? entry.id).toLowerCase() === lower)
```

An id and a display name were the same test. So a participant whose display name spells another participant's id
receives the mention whenever that row comes first: `@alice` reached `{ id: 'alice-human', name: 'alice' }` and never
`{ id: 'alice' }`, and only candidate order decided which of them got it. A mention a participant can lose to a
namesake is a mention that silently disappears from their inbox.

## Synthetic project (no real directory contents)

`/tmp/k28-dogfood/project`, built for this order only:

```json
[
  { "id": "alice-human", "kind": "human", "name": "alice" },
  { "id": "alice", "kind": "agent" },
  { "id": "bob", "kind": "human", "name": "Bob" }
]
```

with `mentions.ts` (the unfixed resolver, import swapped for a local `ParticipantKind` so it runs without the workspace)
and `probe.ts`, which prints what three texts resolve to.

```
node probe.ts
@alice -> [ 'alice-human' ]
@bob and @alice -> [ 'bob', 'alice-human' ]
@Bob -> [ 'bob' ]
```

The first line is the red case; the third is the fallback the fix must keep.

## Red, on unchanged source (`main@origin` + the new test only)

`pnpm exec vitest run plugins/inbox/test/mentions.test.ts` — 1 failed, 3 passed:

```
× an exact id wins over an earlier display-name collision, and over a later one
  AssertionError: expected [ 'alice-human' ] to deeply equal [ 'alice' ]
```

The second new case, `@alice` reaching exactly one of two candidates that claim the display name `alice`, is green
before and after: it pins the fallback that a careless fix ("prefer the _last_ display-name match", or "return every
match") would break.

## Green

`fix` builds two tables in one pass, in candidate order, and asks them in order: exact id first, then the
case-insensitive display name. First entry wins in each, so:

- `@alice` reaches `{ id: 'alice' }` whether the namesake row is before or after it;
- `@Bob` still reaches `{ id: 'bob', name: 'Bob' }`, and `@alice` with no exact id reaches the first name collision;
- distinct mentions keep their order and the same participant twice is one entry, as before.

```
pnpm exec vitest run plugins/inbox/test/mentions.test.ts
 ✓ unit  plugins/inbox/test/mentions.test.ts (6 tests)
```

`plugins/inbox/src/plugin.ts:486` is the only caller and takes the same candidates, minus the author — routing,
channel groups and permissions are untouched.

## The agent session

Scripted, on a sealed scratch home: `NOTRECODE_SCRIPTED_MODEL` replays the turns and no provider is contacted, so this is
**mechanics, not model autonomy**. HOME and `NOTRECODE_HOME` were `/tmp/k28-dogfood/{user,home}`; the live `~/.notrecode`
was never opened.

- run `84ecb08b-7fed-4e8b-ac7f-7b7ea5976b9d` · thread `55b98a6c-c5a8-49a1-a8a8-36d7dc99e903` · agent `default` ·
  model `scripted/default` · completed in 583 ms.
- Brief: "Investigate the mention routing in this collaboration project: a participant's display name spells another
  participant's id and the wrong row receives the mention. Use the files here (participants.json, mentions.ts,
  probe.ts) and report the mechanism and the fix."
- What the run did, from `runs timeline`: `step:1:model`, then three committed calls — `fs.read participants.json`,
  `fs.read mentions.ts`, `shell.run node probe.ts` — an `approval` answered in 13 ms, `step:2:model`, close.
- What the tools actually produced, from `threads show`: `fs.read` returned the five participants with line numbers;
  `shell.run` returned `@alice -> [ 'alice-human' ]` on stdout, exit 0. **The red case was captured inside the run**, not
  pasted into it.
- Its answer named the exact mechanism (`find` testing id-or-name in one pass, first row winning) and the split fix,
  including keeping the `@Bob` fallback.

### What the executor checked, separately

The resolver change is the executor's, not the session's: `plugins/inbox/src/mentions.ts` was edited here, the four
symmetric cases are the executor's, and the red/green runs above were run here. The session's diagnosis matches it, and
the session's claims about `mentions.ts` were checked against the file it read.

### Friction worth reading (recorded, not fixed here — outside this order's Own)

1. **A model writes the contribution name, not the tool name.** The first attempt scripted `read` and `run`, which the
   agent loop offers as `fs_read` and `shell_run`; the run failed with `scripted/default produced output that does not
   match the request — Retry the turn: model output varies; if it keeps failing, the request schema and the model
   disagree.` Nothing in that sentence names the unknown tool or lists the offered ones. Cost: one whole turn, plus a
   `runs show` to find out why.
2. **`runs approve` on a parked `shell.run` printed `approved waitingApproval`.** The approval did apply (the journal has
   `signal approve applied`), and the run advanced — into the next scripted step, which asked again because the script
   starts over in a new process. So the state was honest, but the line reads as if the approval did nothing; `runs
   resume` then printed `resumed waitingApproval` for the same reason. One process (`-p … --yes`) completed the turn in
   583 ms.
3. **Nothing tells a headless caller that a script index is per process.** Scripted turns are a test-fixture shape, but
   the failure mode (`step 2` replaying `step 1`'s calls, and parking on the same approval) looks like a product loop
   until you know it.
