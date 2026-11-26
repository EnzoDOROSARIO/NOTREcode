# Plugin catalog entries

One file per built-in plugin, `<id>.md`, named after its id in `mao plugins list`. `pnpm run docs:build` joins each one
with what the real `mao` serves for that plugin (the catalog data it collects from the registry, written to
`docs/site/src/generated/catalog.json`: default switch, operations, commands, settings) into the catalog page
`/catalog/<id>/`; `pnpm run docs:check` fails when a built-in has no file here, when a file names no built-in, or when a
key setting, README, screenshot or recording does not exist.

```markdown
---
readme: plugins/goals/README.md
screenshots: apps/web/artifacts/desktop-goal-01-paused.png, apps/web/artifacts/phone-goal-01-paused.png
recordings: apps/cli/artifacts/goals-session.txt
---

One paragraph: what the plugin is for, in the user's words. The catalog front page and the profile builder show it.

## Use cases

1. **A real situation**: what the user does and what happens.

## Key settings

1. `goals.defaultMaxRounds`: what changing it does. The profile builder shows these settings first, with this text.
```

1. `readme` (required): the README the page links to for the full documentation.
2. `screenshots` and `recordings` (optional, comma-separated): repository paths of evidence the feature's tests
   already produce (`MAOCODE_SCREENSHOTS=1` screenshots, `apps/cli/artifacts/*.txt` recordings). Phone screenshots
   (a `phone` in the file name) show side by side; recordings render as terminal blocks.
