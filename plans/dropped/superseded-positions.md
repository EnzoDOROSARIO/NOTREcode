# Dropped: superseded positions

Earlier positions of the design conversation that a later decision replaced. `T:<line>` points into the conversation
export described in [plans/README.md](../README.md#sources).

| Earlier position                                                              | Replaced by                                         | Where                                                   |
| ----------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------- |
| Own docs generator over `marked` (docs/README.md 2026-11-24)                  | Docs site on Astro Starlight                        | user 2026-11-25 → [19-docs-site.md](../19-docs-site.md) |
| Postgres authoritative + S3                                                   | Embedded local storage, no hard Postgres            | T:1148 → user T:1681                                    |
| One centralized logical authority per installation                            | Federated, resource-scoped authority                | T:2159 → user T:2473                                    |
| "Federation eventually, don't implement yet"                                  | Sharing across installations is part of multiplayer | T:2449 → user T:2477                                    |
| Automations as a separate subsystem                                           | Universal operations                                | T:3607 → user T:3953                                    |
| Operations limited to "externally meaningful" behavior                        | Any business-logic function                         | VISION draft → user 2026-11-23                          |
| Alchemy `PREFERRED`, WASM/Lua and security `DECIDED`, resource sharing `MUST` | Statuses corrected                                  | VISION draft → review 2026-11-23                        |
