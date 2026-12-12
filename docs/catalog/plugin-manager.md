---
readme: plugins/plugin-manager/README.md
screenshots: apps/web/artifacts/plugins-desktop-02-plugins.png, apps/web/artifacts/plugins-desktop-03-info-sheet.png, apps/web/artifacts/packs-desktop-02-preview.png, apps/web/artifacts/plugin-grants-desktop-01-permissions.png, apps/web/artifacts/plugins-phone-02-plugins.png, apps/web/artifacts/packs-phone-02-preview.png
recordings: apps/cli/artifacts/plugins-list.txt, apps/cli/artifacts/packs-preview.txt, apps/cli/artifacts/plugins-install-permissions.txt
---

Install, update, remove, enable, disable and configure plugins and packs, with a lockfile, permission grants and guided onboarding, from every channel.

## Use cases

1. **Install a plugin pack**: `notre packs preview` shows what a pack adds and the grants it needs before `packs install`.
2. **Turn a built-in on or off**: `notre plugins enable backlog`, or the toggle in Settings › Plugins.
3. **Roll back a bad update**: every version is recorded by hash; `plugins.revert` restores the previous one.
