# Dogfood K29 — a thread with one reference attached plans, reads and fixes

2026-11-30, Linux x86_64, Node v24.22.3, `main` at `8283aba74` plus this change. The claim under test is plans/17 DC6: a
turn plans with `todos.write` and follows the reference attached to its thread. The task is two steps: read a tiny
external API note, then make one scratch fixture obey it.

This is a **scripted** run. It proves the mechanics end to end on the real CLI — the attachment reaches the prompt, the
deferred tool is found, the read lands under the reference path, the edit lands, the plan is recorded — and it says
nothing about a model deciding to do any of it: the turns are the script's. DC6 therefore stays open until an authorized
live run below is recorded. No subscription was signed in and nothing was spent.

## The run

```bash
MAO=apps/cli/src/main.ts
export NOTRECODE_HOME=/tmp/k29h/home NOTRECODE_PROJECT=/tmp/k29h/project NOTRECODE_OPEN=0 NO_COLOR=1
mkdir -p "$NOTRECODE_HOME" "$NOTRECODE_PROJECT/reference"
# The note is `plugins/agent-plan/test/fixtures/reference-task/api-note.md`, copied in; the fixture to fix is
#   export const createOrder = (sku: string, quantity: number) => ({ body: { sku, quantity, retries: 3 } })
node $MAO plugins enable references --json
node $MAO references save api-note "$NOTRECODE_PROJECT/reference" --description "the partner API note" --json
T=$(node $MAO threads new "obey the API note" --json | grep '"id"' | head -1 | sed 's/.*"id": "//;s/".*//')
node $MAO references attach api-note --thread "$T" --json
NOTRECODE_SCRIPTED_MODEL=/tmp/k29h/turns.json \
  node $MAO -p -r "$T" "Follow the attached API note when writing request bodies." --yes --output-format stream-json
```

Thread `d50db1a9-f0ae-45d2-8b56-ac346dcd7a0d`, run `efce9200-a7b2-462b-a598-457306029d90` (`agent.turn`, `completed`).
The same sequence is asserted on a temp home by
[`test/reference-task.system.test.ts`](../test/reference-task.system.test.ts).

## What the run actually did

The prompt before the turn (`notre ops run agent.context '{"threadId":"…"}' --json`): one instruction document,
`notrecode:references/d50db1a9-f0ae-45d2-8b56-ac346dcd7a0d`, whose text is

```text
Attached references: read-only material outside the working directory. Read them through their absolute paths when the task needs them; never edit them.
- api-note: /tmp/k29h/project/reference — the partner API note
```

The note's own text is not in the prompt: the agent has to go and read it. The tool events (`--output-format
stream-json`, the operation journal of the turn, `seq` from the stream):

| seq | event          | detail                                                                                                   |
| --- | -------------- | -------------------------------------------------------------------------------------------------------- |
| 5   | `tools.search` | `{"query":"record the thread's plan todos"}` — every exposed operation is deferred behind `tools.search` |
| 15  | `todos.write`  | `Read the attached API note` in_progress, `Make client.ts obey it` pending                               |
| 25  | `fs.read`      | `reference/api-note.md` — under the attached reference's own path                                        |
| 35  | `fs.read`      | `client.ts` (a write needs a read receipt)                                                               |
| 45  | `fs.edit`      | `client.ts`: `retries: 3` → `retry_count: 3`                                                             |
| 51  | `approval`     | `fs.edit client.ts: - retries: 3 → + retry_count: 3 (approval mode ask)`, approved by `--yes`            |
| 65  | `todos.write`  | both steps completed                                                                                     |
| 86  | `result`       | `state: completed`, 7 steps, 4798 input / 21 output tokens, $0 (scripted provider)                       |

The plan as the thread shows it (`notre todos get --thread "$T" --json`): `"writes": 2`, `"label": "2 of 2 done"`, both
steps `completed`.

The diff:

```diff
-  body: { sku, quantity, retries: 3 },
+  body: { sku, quantity, retry_count: 3 },
```

The reference itself is untouched: `sha256 4a39529c…19bec6d` before and after, equal to the fixture's.

## Failing first

The test asks each claim separately, and each has a mutation that turns it red (both run on this branch, both reverted,
then green):

1. **Attachment removed** (the `references attach` call deleted from the run): `the note is attached to the thread the
   turn runs on: expected [] to deeply equal [ 'api-note' ]`. The scripted read and the edit still happen, so this is the
   assertion that survives the raw text matching.
2. **Same text, another path** (the identical note copied to `notes/api-note.md` and read from there): `the note is read
   under the attached reference’s own path, never from a copy the test wrote elsewhere: expected [ 'notes/api-note.md',
   'client.ts' ] to deeply equal [ Array(2) ]` (the expected pair is `reference/api-note.md`, `client.ts`). The expected
   path is derived from what `references list` reports, never written into the test twice.

## Limits, and the one live step left

1. **Mechanics, not autonomy.** The turns are the test's own decisions, so this closes the "the wiring works" half of DC6
   and none of "a model does that on its own". A scripted run may never stand in for the live one in plans/17.
2. **Opt-in live replay** — the same two steps with a real model, one turn of the account you name, nothing approved
   automatically beyond `--yes` on the fixture edit; run it yourself, and it is the only thing that can close DC6:

   ```bash
   NOTRECODE_SCRIPTED_MODEL= node apps/cli/src/main.ts -p -r "$T" \
     "The attached API note is the partner's v2 contract. Read it, then make client.ts's request body obey it." \
     --model <provider/model> --yes --output-format stream-json
   ```

   What to look for, in the streamed events rather than the answer: a `todos.write` (after a `tools.search`, since tools
   are deferred), an `fs.read` whose `input.path` is under `reference/`, an `fs.edit` of `client.ts`, and the same diff
   above. If the model answers without reading the note, that is the finding — DC6 is not closed by a good-looking
   summary.

3. **The note's directory sits inside the project.** `fs.read` refuses any path outside the workspace root, and a
   reference is not a sandbox grant (`plugins/references/README.md` #5), so a note kept in a sibling directory could not
   be read at all. The plugin still marks it read-only in the prompt, and the turn edited only `client.ts`.
4. **One finding, unowned:** after an approval resumes the run, the `stream-json` printer repeats the `tool_result`
   lines it already streamed (four of them here, `seq` 54–60, same `callId`s). The turn, the plan and the journal are
   unaffected — the printer's own cursor is — so the test counts failures rather than results. Whoever owns the
   headless printer should look at the resume path.
