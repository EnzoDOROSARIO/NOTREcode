# Fleet priorities after the 2026-12-01 queue

Status: `DECIDED` by the owner, 2026-12-01. The order the next planning batches follow once the current queue (F1–F21,
P11–P69) has landed. Rule of thumb from the owner: anything that makes the rest of the work faster or cheaper goes first.

## Order

1. **Faster work first.** VISION 16.39 (a change's test set is computed: Vitest `recordDependencies`, `checks.select` on
   every channel) and VISION 11.23 (remote build and test caching).
2. **Every AI account the owner uses in DSH (dshfiles) is set up in maocode too**, so any model can drive a maocode
   thread. Accounts go through each provider's official CLI (golden rule 7).
3. **A real web day.** A quality session on the web UI with one real model account on a real repository: several turns,
   an approval, a review and a landing. Every run so far used the scripted or free model.
4. **See the fleet from anywhere, and build maocode with maocode.** VISION 7.18 (one place showing what runs on every
   machine and installation I can reach, visible from any fleet machine) and VISION 15.6 (maocode is developed through
   maocode; the 2026-12-01 dogfood showed the executor half still fails on a real worker).
5. **Proof that stays checked.** VISION 16.12 (every UI feature has a screenshot, checked automatically) and VISION
   16.11 (one vocabulary, design tokens only, checked automatically).
6. Then VISION 10.25 / 10.26 (the machine a thread runs on; a processes view), 3.17 / 3.18 (best-of-N; an isolated
   browser per worker), 9.9 / 9.12 (CPU, disk and concurrency budgets; a default effort per model route), 12.10 (move an
   installation from local to cloud), 5.20 (the change graph view).

## Core before UI (owner, 2026-12-01 evening)

The UI should become a thin view over operations, so core, host and server work comes first. After the items above, in
this order, before more UI work:

1. VISION 2.23 profile composition beyond one `extends`; 11.6 and 11.13 every operation on a shared thread works
   remotely, with live updates; 9.6, 9.13 and 9.14 remote accounts, quota through each CLI, Vibe without API credit;
   3.2 one thread on Claude Code or Codex through their official CLIs; 11.19 workers provisioned on demand; 12.11
   rolling upgrades.
2. VISION 12.3 a real Cloudflare Workers / Durable Objects deployment: worth trying before UI work, deferred if it does
   not work quickly.
3. An audit of Effect requirements (the `R` channel), Layers and type holes across the repository, turned into orders.
4. Deferred until then (UI): every UI region a slot (VISION 1.30), a typed dialog API (10.56), plugin mention providers
   (10.57), a typed SDK for Module plugins and typed panel parameters.
5. Low: plugins in other languages and DSH plugin compatibility (VISION 1.17, 1.20, 1.22).

## Never started without the owner asking

Jira and Notion sources, Postgres and hosted storage, replicas and failover, UCAN permission chains, end-to-end
encryption on shared servers, OpenCode plugin compatibility, the Promise-based plugin API.
