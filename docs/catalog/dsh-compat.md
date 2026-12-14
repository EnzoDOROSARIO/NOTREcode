---
readme: plugins/dsh-compat/README.md
recordings: plugins/dsh-compat/artifacts/dsh-inspect.txt, plugins/dsh-compat/artifacts/dsh-import.txt, plugins/dsh-compat/artifacts/dsh-sync.txt
---

Load existing DSH/Cordis plugins unmodified, each isolated in its own process, their tools exposed as NOTREcode operations; map DSH profiles. Off by default.

## Use cases

1. **Bring your DSH plugins along**: `notre dsh import` runs a DSH plugin isolated; its tools appear on every channel.
2. **Check compatibility first**: `notre dsh inspect` says what would work and what is unsupported.
3. **Move a DSH profile over**: `notre dsh profile` maps a DSH profile's plugins to their NOTREcode equivalents and names the ones with none.

## Key settings

1. `dsh-compat.pluginsRoot`: where `@dshfiles/<name>` packages live (default `~/dev/dshfiles/plugins/@dshfiles`), so `notre dsh profile` can map a DSH profile to native equivalents.
