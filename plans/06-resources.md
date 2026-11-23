# Resource sharing

Status (user, 2026-11-23): "stuff like that should be plugins imo but yeah ideally I want them." Everything here is a **plugin** (`PREFERRED`). The core requirement is only that contracts do not preclude it: every operation call carries participant, scope and correlation id, plus a slot for budget/lease context.

## What the user wants (T:2916–2924)

1. **Compute pools** like darkbloom.dev and cocore (ATProto), but for any compute, such as running tests. A team shares machines, perhaps through Tailscale or an open-source alternative.
2. **Model capacity pools**: DeepSeek API keys or Claude subscriptions in a team pool. Give an account fully or a percentage. A semaphore so one person uses one account at a time, which makes consumption easier to track. Allocate everything or an amount, to everyone or to one user, once or recurring (per week).
3. **Reciprocal exchange** (plugin side project, inspired by AVAX staking): trade CPU/RAM time for tokens or the reverse — good machine but too few tokens, or too many tokens but not enough compute.
4. **Seeders and leechers** for tokens, compute and tasks: ask for help on a GitHub/Linear ticket with compute or tokens, contribute back to earn the right to ask again.

## Model

Resource types keep their own semantics; a token, a CPU-second and a code review are not the same thing. Shared contract vocabulary (assistant proposal T:3475–3491, `CANDIDATE`): Participant, Resource, Capability, Task, Execution, Lease, Artifact, Event, Receipt.

Policies: full or partial contribution, per-user/team grants, fixed or percentage budgets, one-off or recurring allowances, concurrency limits and semaphores (the user's suggestion), fair share, priorities, idle-only availability, owner preemption.

## Model capacity specifics

1. Credentials stay with the owner or a gateway; consumers never see them.
2. Measured API usage is distinct from estimated or opaque subscription quotas.
3. Pooling consumer subscriptions may violate provider terms. Surface the risk to the user; the platform must not hide it.

## Economy (`PREFERRED` plugin, never core)

Contribution receipts, credits, barter, sponsorship and markets are optional plugins. No mandatory blockchain, token, currency or global ledger. Open problems: verifying contributed compute, Sybil resistance, reputation. Task outputs are not as verifiable as hashed file chunks.
