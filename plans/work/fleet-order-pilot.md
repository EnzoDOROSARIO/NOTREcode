# Fleet order pilot: one reviewed order through the product operations

Status: `DECIDED` for the bounded lane below; production dispatch beyond it is not ordered. The tool is
[order-handoff.ts](../../tooling/fleet-lead/order-handoff.ts), its proof is
[order-handoff.system.test.ts](../../tooling/fleet-lead/test/order-handoff.system.test.ts).

## The lane

A planner hands over one `plans.previewOrders` packet (the canonical packet plus its digest). For one order, an operator
runs:

```sh
node tooling/fleet-lead/order-handoff.ts <packet-file> <order-key> <workspace> dispatch   # one backlog.start input
mao backlog start --input '<that input>' --json                                           # claim, thread, workspace, run
node tooling/fleet-lead/order-handoff.ts <packet-file> <order-key> <attempt-workspace> review   # ALLOWED or REFUSED
mao integrations enqueue <thread> --json                                                  # only after a matching diff
```

`backlog.start` stays authoritative for the claim, the thread, the workspace, the review gate and the run;
`integrations.enqueue` stays the only landing call. The tool starts no model, opens no account profile, pushes nothing
and runs only read-only JJ argv.

## Binding one worker and one account

A local preview is one start; a fleet order runs as one named account on the worker whose CLI profile holds it. The
operator adds that binding to the same command instead of hand-editing JSON:

```sh
node tooling/fleet-lead/order-handoff.ts <packet-file> <order-key> <workspace> dispatch --worker vibe-linux --account owner-a
```

Both options or neither, each once, in either order; anything else after the four arguments is a usage refusal. With
both, the printed input carries `execution: { workerId, account }` plus the packet order's model when it names one —
`{ workerId, account, model }` — and never a top-level `model` or `host`, because `backlog.start` makes `execution`
exclusive with them. Without them the local preview shape is unchanged: the model beside the start, no `host`. A packet
`hostHint` fills neither half: the hint is a hint, the binding is the operator's approval. The printed input is decoded
through the operation's own `backlog.start` input schema (`plugins/backlog/src/contracts.ts`), not a copy of it, so a
field the operation gains or refuses cannot drift past the preview.

## What the pilot proved

One scratch fleet: a dedicated landing bookmark on the packet's immutable base, one temp bare git origin, one
installation home, one configured external runtime (the repository's scripted Codex fixture, no paid provider and no
tokens), one backlog item and one order. Typed responses captured on 2026-12-02:

| Step | Operation | Recorded |
| --- | --- | --- |
| Plan | `plans.previewOrders` | `count 1`, `base fa5ce2b5d96ceddf65b3923d97238210f2761499`, `digest d16b8da0cbad3eee61f912396e8ad6268e702e2a3f5673099b094a7b88489cd2` (over the canonical packet) |
| Dispatch | the tool | `{"id":"r2yc","agent":"codex","project":"/private/tmp/pilot2","base":"gr9-22-reviewed-order-handoff","instructions":"…","wait":true}` — the bookmark name, never the hash, and no `host` |
| Start | `backlog.start` | item `r2yc` `doing`, thread `b6dc1083-3452-420f-ab4d-87266a8c4341`, run `d5c5b4f0-1b9c-4e41-94bd-93be01e614a5`, workspace `/private/tmp/pilot2-threads/thread-b6dc1083-…` |
| Worker | `runs.get` | state `completed`, `output.ranOn "local"` |
| Hand-back | the tool | `REFUSED pilot 1` / `? tooling/fleet-lead/stray.ts` for an unowned path, then `ALLOWED pilot 1` / `A tooling/fleet-lead/order-handoff.ts` |
| Enqueue | `integrations.enqueue` | entry `06c58d73-33b7-4c19-a04d-d95ecab61e52`, `base gr9-22-reviewed-order-handoff`, `target <root>#gr9-22-reviewed-order-handoff` |
| Land | the queue | status `landed` (attempts 1, own durable run), origin tip `bff3423` with `tooling/fleet-lead/order-handoff.ts`; `main` still at `fa5ce2b` |

The packet named `hostHint: "vibe-linux"` and the attempt recorded `ranOn: "local"`: matching a hint is not proof of
placement, which is why dispatch never forwards the hint as `backlog.start.host`. The run's actual worker is the only
placement evidence, and the system test asserts both.

The queue pump belongs to a long-lived runtime: a one-shot `mao integrations enqueue` records the entry and stops
(by design, a pump forked into a one-shot process would die and leave the target claimed). The pilot ran one `mao serve`
on the scratch home, loopback and an ephemeral port, which picked the entry up. No process outlived the test.

## Refusals the test proves (failing first, then green)

Dispatch refuses, with no input printed and nothing moved: a landing bookmark not on the packet base (stale); a
working copy that is not the base's one empty change; an extra or similarly prefixed path beside the owned file
(`order-handoff.ts.bak` is not `order-handoff.ts`); a packet whose digest does not match its fields; an order key the
packet does not carry. With the binding on, the same digest and landing-base gates still refuse, and so does half a
binding: `--worker` alone, `--account` alone, an option named twice, an empty value, a value that is itself an option,
and any further argument (`--host`, `--model`, a bare word) — each a usage refusal with empty stdout.

Review refuses: a changed path the order does not own, naming both sides of a rename; a deleted unowned file; a merge
working copy; a conflicted commit; a workspace that does not build on the packet base; an inventory past 256 changed
paths (64 owned paths, doubled for renames) instead of judging a truncated one. A clean review prints only
`ALLOWED <key> <n>` and the inventory, and queues nothing: the test asserts the integration list is still empty.

## Limits

1. One order, one local runtime, one host: quota-gated placement (`fleet place --quota-file`), multi-host dispatch and
   concurrent writers were not exercised. The pilot deliberately has one writer on its own landing bookmark.
2. The shared Codex fixture reports one command execution and makes no edit, so the order's owned file was written in
   the attempt workspace before the hand-back (the same stand-in `backlog.start` queue tests use). The inventory and
   the landing are real; the writing tool was not Codex's own.
3. No project checks were declared, so the entry landed with the queue's `no project-checks plugin is loaded` note.
4. The reviewed lane is opt-in and bounded: nothing starts an order or lands a batch on its own.
