---
readme: plugins/cache/README.md
---

A shared result cache on this installation: the passes `tooling/cache` earns for a check or a test file, stored once and
read by every machine on the fleet. Off by default.

## Use cases

1. **A second machine gets the hits**: a pass emi earned for the exact same inputs serves m1, so a land on one host skips
   what the other already proved.
2. **A machine without R2 credentials still shares results**: `notre serve` serves the same `/v8/artifacts` API the R2 Worker
   does, over the tailnet.
3. **The truth stays the writer's**: entries are signed, and a gate accepts only the keys committed to
   `tooling/cache/trusted-keys.json`; the store never decides a verdict.

## Key settings

1. `cache.maxEntries`: how many entries the installation keeps before evicting the oldest.
2. `cache.writeToken`: the `secret:ALIAS` a `PUT` needs; unset refuses every write. A writer's key is its own
   (`notre secrets set CACHE_WRITE_TOKEN`, then `notre config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'`), never this
   installation's owner credential, so a machine that only fills the cache holds no `@ui` or `@admin` authority.
