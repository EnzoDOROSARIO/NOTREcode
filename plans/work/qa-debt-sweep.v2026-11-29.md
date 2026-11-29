# QA debt sweep — ledger counts and the three buys that pay

> Versioned 2026-11-29 from the lead thread's working copy (`plans/qa-debt-sweep.md`), audited against fetched
> `main@origin` `99af8492b750`. Scratch capture paths are dropped; the counts, the caveats and the ranked work stay.

Status: `DECIDED` finding (counts below are the audit's). The three items are `CANDIDATE` work with failing-first
checks already written; none was run here.

## Finding

**238 physical ledger rows: 196 still owed, 33 proved (9 already labelled, 24 additional), 9 obsolete; 3 quarantine
entries.** TR1 and TR2 each appear twice. The ledger, lint caps, verification README and operation registry were
unchanged from `1356c3bdbed939a297cd6b58d0456baa2bfa5399` at audit time; CI now lets main pushes finish, but quarantine
routing is unchanged.

Caveat: focused runs were on that earlier exact pin (clean macOS checkout), not Linux and not the current tip. No full
suite, no provider or cloud spend, no source edits.

## Three confidence buys, ranked

### 1. NF1 — the real batch-fork race

1. **Own:** `plugins/compute-microvm/src/scripts.ts`, `plugins/compute/test/microvm.system.test.ts`.
2. **Failing-first:** `pnpm exec vitest run --project system plugins/compute/test/microvm.system.test.ts -t 'Firecracker fork:'`.
   Pin the ordering on a fake SSH restore: stop copy A at the claim/count boundary, let B finish and clean, then
   release A. Use a fixture FIFO/signal, never a sleep. Intercept the fake host's first `wc -l` after it consumes the
   claim list, release when the sibling reaches `snapshot/load`.
3. **Fix:** record the immutable count before publishing any claim that can enable cleanup, and make final cleanup
   idempotent, including a claim list a sibling already removed. Assert both children ready, parent still serving,
   exactly one snapshot, no remnants.
4. **Trap:** the fake host really enrolls a worker; its gate can skip without a usable process group/loopback. No KVM,
   permission loosening, token logging, timeout increase or ARM snapshot fix in this order.

### 2. Q2/Q3 — restore real gates, remove duplicate routing

1. **Own:** `tooling/quarantine/quarantine.json`, `plans/17-verification-debt.md` (Q2/Q3 rows only). No source or test
   changes unless scoped separately.
2. **Fix:** one owner, one reason, one start day per entry; route the quarantine project in CI's non-gating job only
   and fail the unit suite on an entry without an owner or older than 14 days. Merge the duplicated TR1/TR2 rows into
   one and keep the ledger row next to the entry.
3. **Trap:** never delete an entry to make a suite green; a quarantined test is never silently rerun.

### 3. Q1 — isolate loaded headless boot, keep approval/state isolation

1. **Own:** `apps/cli/test/headless.test.ts` only; hand registry/ledger removal to the lead after order 2. No shared
   harness or production CLI edits here.
2. **Failing-first:** `pnpm exec vitest run --project quarantine apps/cli/test/headless.test.ts --testTimeout=2000` on a
   comparably loaded Linux box reproduces the old budget diagnostic **if still reproducible**. Run without the override
   to test the current budget; if `--maxConcurrency=1` solves it, serialise the `describe.concurrent('mao -p'` block
   instead of raising the timeout.
3. **Trap:** no runner stubs, no shared approval/history state, and the 2 s diagnostic never becomes a gate. Remove the
   entry only alongside its ledger row; never redate on a rerun.

## Landing shape

Each order lands as its own line (`qa-debt-nf1 <test path>`, `qa-debt-headless <test path>`); no landing without a real
fix ("no empty landing"). Gates per order: the one test path named, plus `node --run lint` on the owned files, never the
full suite.
