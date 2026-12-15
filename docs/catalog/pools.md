---
readme: plugins/pools/README.md
recordings: plugins/pools/artifacts/pools-session.txt
---

Compute and model capacity pools across installations: members offer capacity, leases bound its use, signed receipts feed a given/taken ledger with a reciprocity guard. Off by default.

## Use cases

1. **Share a GPU box with friends**: offer it to a pool; others lease bounded time and the ledger keeps it fair.
2. **Borrow model quota**: run a call on a teammate's account through a lease instead of sharing the key.
3. **Try before publishing**: a pool can move later the way a thread does, and a withdrawn offer stops new leases while running ones finish.

## Key settings

1. `pools.boundedOperations`: the operations a lease bounds (default `models.invoke` and `fleet.run`).
2. `pools.rates`: the normalization units — `token` (1) and `slotSecond` (1000) — that turn tokens and slot time into one bill.
3. `pools.maxLeaseMs`: the longest lease a member can ask for (default 1 h).
4. `pools.grantTtlMs`: how long a pool invitation stays valid (default 30 days).
