# Spawn cache plan

## Evidence and limits

The 2026-11-27 benchmark reports warm thread first-request reuse 23,808/23,973 (99%) versus warm child 20,224/24,242 (83%); simultaneous cold starts both miss. This does not prove the exact diverging bytes. Capture sanitized serialized requests and compare before assuming cause.

## Current code

`plugins/delegation/src/plugin.ts` posts the task as a child message, creates all children and a wake trigger, then starts runs sequentially without a wait between starts. Agent choice and model may differ; random run ID, timestamp, title and depth are stored, but their presence in provider requests is unverified. `plugins/agent-loop/src/context.ts` joins agent systemPrompt first, then instruction documents, memory and mode; resolves tools based on agent, history, mode and active goal. Thus different agents, memory, instructions, mode and tool visibility can break equality. Tool order and provider serialization remain to inspect. Configured tool restrictions are security boundaries: do not broaden a child's authority merely to obtain equality.

## Chunks

1. Capture and diff exact provider system/messages/tool serialization for same-route parent and child; identify timestamps, identities, dynamic instructions, depth and tool ordering. Add failing real-assembly prefix equality test for equivalent permissions, plus negative tests for deliberately different tools and agents.
2. Preserve common invariant system prefix; move genuinely per-child identity and task instructions to a later user/context message without demoting security constraints. Canonicalize tool serialization only where semantics and permissions match. Keep differences for explicitly different authority or model; test injection and role semantics.
3. Add configurable, cancellable stagger for multi-child batches only, default a few seconds. Preserve trigger-before-start, ordered failure cleanup, no delay for singleton, and fairness; fake-clock tests for spacing, cancellation, failed starts and wake races.
4. Run focused regression tests and repeat identical 3-read cold/warm benchmark on the specified route; report cached tokens, latency and cost separately. No benefit is verified until measured.

## Status

Investigation incomplete; no code changed. Need inspect provider serialization, tool resolution, child metadata and workspace instruction/memory scope before estimating implementation or claiming byte equality.
