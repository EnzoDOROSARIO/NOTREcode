# Acceptance scenarios and validation

Behavioral architecture tests, not a schedule. Each eventually gets an automated or repeatable demonstration. The first milestone ([03-harness.md](03-harness.md#first-milestone-decided-2026-11-23)) is a subset.

## Scenarios

| #   | Scenario                                                                                                                                                                               | Proves   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | **Minimal local**: CLI with embedded persistence, no services, within the startup and RSS budgets                                                                                      | P10      |
| 2   | **Universal reads**: a plugin replaces/enriches `threads.list` (a live subscription); UI and CLI receive it unchanged; local cost stays one lookup                                     | P01      |
| 3   | **Universal writes**: `threads.create` gains agent selection and JJ workspace creation; failure and compensation visible and correct                                                   | P01, P04 |
| 4   | **Explain**: from traces, explain why an operation chose an implementation, guard verdict, provider, worker or fallback, and what it consumed                                          | P12      |
| 5   | **Plugin parity**: third-party code replaces a first-party implementation through public contracts, kernel untouched                                                                   | P02      |
| 6   | **Composition conflict**: two plugins `replace` the same operation at the same scope and strength → resolution error naming both; the previous generation stays active                 | P01, P09 |
| 7   | **Plugin HMR**: replace a plugin during an active run; nothing corrupts; the pinned durable run keeps its behavior                                                                     | P09      |
| 8   | **Durable workflow**: a triggered workflow waits for approval, survives restart, resumes without repeating committed side effects                                                      | P04      |
| 9   | **Independent federation**: two separately operated installations share one thread and one agent without merging databases                                                             | P03      |
| 10  | **Portable identity**: move a resource from local to hosted without changing its identity or breaking references                                                                       | P03      |
| 11  | **Participants**: a human, a local agent, a remote agent and a webhook/MCP caller each act with traceable provenance                                                                   | P05      |
| 12  | **Distributed tests**: edit on A, sharded tests on B/C with synchronized snapshots; the planner picks local when remote is slower                                                      | P06      |
| 13  | **Dynamic worker**: an ephemeral worker joins, runs tasks and disappears; leases and recovery keep outcomes correct                                                                    | P06, P04 |
| 14  | **Deployment**: the same contracts in a local profile, a VPS profile and a Cloudflare DO profile, deployed with Alchemy                                                                | P10      |
| 15  | **Compatibility**: import or run representative dshfiles sessions, tools and plugins directly, through adapters, or via the migration skill                                            | P11      |
| 16  | **Compute pool** (plugin): a member contributes idle CPU; another consumes it under quotas and owner preemption                                                                        | P07      |
| 17  | **Model capacity pool** (plugin): team API capacity allocated with concurrency limits and recurring budgets, credentials never exposed                                                 | P07      |
| 18  | **Task swarm** (plugin): several participants contribute capacity, compute and review to one task; contributions are recorded                                                          | P07      |
| 19  | **Security** (deferred): an untrusted plugin cannot bypass its sandbox or reach unrelated credentials by changing configuration                                                        | P08      |
| 20  | **PR steward** (automation): `WHEN` a PR check fails or a review comment arrives, an agent fixes it and pushes, until green; loop protection stops a fix that re-triggers itself (G12) | P01, P04 |
| 21  | **External runtime**: the same thread runs on the native loop and on Claude Code / Codex through `agent.run`, with the same run control and workspace isolation (G15)                  | P02      |

## Validation spikes, in order

1. **Operation kernel**: phases, bands, topo ordering, replace strength, explain, plan cache. Benchmark a plan with no contributions against a direct Effect service call. Scenarios 2, 5, 6.
2. **Live subscription decoration**: snapshot + delta mappers on `threads.list` with multicast. Scenario 2.
3. **Generation HMR with in-flight runs**: make-before-break swap, durable plan pinning. Scenario 7.
4. **Durable local journal**: kill -9 mid-run, resume without duplicate side effects. Scenario 8.
5. **Two-installation thread share** over one transport, with self-certifying identities. Scenarios 9, 10.
6. **Remote tool execution and snapshot sync**: measure when remote beats local. Scenarios 12, 13.
7. **Cloudflare profile** through Alchemy. Scenario 14.
