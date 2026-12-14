---
readme: plugins/plugin-manager/README.md
screenshots: plugins/plugin-manager/artifacts/plugins-desktop-02-plugins.png, apps/web/artifacts/plugins-desktop-03-info-sheet.png, plugins/plugin-manager/artifacts/packs-desktop-02-preview.png, plugins/plugin-manager/artifacts/plugin-grants-desktop-01-permissions.png, plugins/plugin-manager/artifacts/plugins-phone-02-plugins.png, plugins/plugin-manager/artifacts/packs-phone-02-preview.png
recordings: plugins/plugin-manager/artifacts/plugins-list.txt, plugins/plugin-manager/artifacts/packs-preview.txt, apps/cli/artifacts/plugins-install-permissions.txt
---

Install, update, remove, enable, disable and configure plugins and packs, with a lockfile, permission grants and guided onboarding, from every channel.

## Use cases

1. **Install a plugin pack**: `notre packs preview` shows what a pack adds and the grants it needs before `packs install`.
2. **Turn a built-in on or off**: `notre plugins enable backlog`, or the toggle in Settings › Plugins.
3. **Roll back a bad update**: every version is recorded by hash; `plugins.revert` restores the previous one.
