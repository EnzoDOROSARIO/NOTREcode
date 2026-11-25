# maocode plans

Working source of truth for architecture exploration. Product intent, requirements, accepted directions, constraints and acceptance scenarios — **not** an implementation design. No package layout is committed until the architecture is reviewed.

## Status legend

| Tag         | Meaning                                                                          |
| ----------- | -------------------------------------------------------------------------------- |
| `MUST`      | Non-negotiable product or architectural behavior, stated or ratified by the user |
| `DECIDED`   | Accepted direction; revisit only explicitly                                      |
| `PREFERRED` | Strong preference                                                                |
| `CANDIDATE` | Technology or design to evaluate                                                 |
| `OPEN`      | Unresolved                                                                       |
| `DEFERRED`  | Not a current target; the design must not preclude it                            |
| `REJECTED`  | Approach to avoid                                                                |

An assistant recommendation is not a decision until the user accepts it. Do not silently promote a candidate, or weaken a `MUST` for implementation convenience. When documents conflict, ask the user.

## Documents

1. [00-charter.md](00-charter.md) — vision, north star, users, invariants, non-goals.
2. [01-operations.md](01-operations.md) — universal operations, composition, ordering, scopes, streams, explainability.
3. [02-kernel-plugins.md](02-kernel-plugins.md) — minimal kernel, plugin lifecycle, generation HMR, languages, DSH/Cordis compatibility.
4. [03-harness.md](03-harness.md) — the agent harness product: capability inventory, dshfiles reuse, performance budgets, first milestone.
5. [04-federation-multiplayer.md](04-federation-multiplayer.md) — identity, participants, federation, transport, consistency.
6. [05-execution-durability.md](05-execution-durability.md) — durable runs, workflows, automations, distributed work, fleet.
7. [06-resources.md](06-resources.md) — compute/model capacity sharing and optional economy (plugins).
8. [07-deployment-storage.md](07-deployment-storage.md) — profiles, Alchemy, storage capabilities, runtime.
9. [08-security.md](08-security.md) — deferred; the floor the design must keep possible.
10. [09-decisions.md](09-decisions.md) — decision register, rejected and superseded positions, open questions.
11. [10-acceptance-validation.md](10-acceptance-validation.md) — acceptance scenarios and validation spikes.

## Sources

1. `T:<line>` references point to `full.md`, the full export of the design conversation, kept in version control history at commit `ffcaa5b0` (`jj file show -r ffcaa5b0 full.md`). The same commit holds the earlier `VISION.md` and `SOURCE.md`.
2. [sources/research-hook-composition.md](sources/research-hook-composition.md) — how other harnesses and plugin systems compose hooks.

- [13-cli.md](13-cli.md): CLI design survey and command surface
- [14-gap-audit.md](14-gap-audit.md): Requirements vs code, principle gaps, waves
- [15-inspiration.md](15-inspiration.md): Ideas from other projects: adopt / adapt / reject
- [17-verification-debt.md](17-verification-debt.md): every claim no test proves, with its test, periodic check or manual command
- [23-starwatch.md](23-starwatch.md): `CANDIDATE` saved-links triage plugin (Starboard source, optional model pass, digest first)
- [24-star-scout.md](24-star-scout.md): recently active starred repos worth adopting, porting or reading, scoped to maocode
