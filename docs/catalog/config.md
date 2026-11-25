---
readme: plugins/config/README.md
screenshots: apps/web/artifacts/config-desktop-01-general.png, apps/web/artifacts/config-desktop-02-modified.png, apps/web/artifacts/config-desktop-03-import-preview.png, apps/web/artifacts/config-phone-02-modified.png, apps/web/artifacts/config-phone-03-import-preview.png
recordings: apps/cli/artifacts/config-session.txt
---

Settings as operations: every setting with its schema, default and scopes; what differs from defaults; validated writes; and a versioned, shareable export without secrets.

## Use cases

1. **See what you changed**: `mao config diff` lists every non-default with where it comes from.
2. **Share your setup**: `mao config export --share` prints a `mao1.` string; `mao config import` previews and applies it (the profile builder makes one too).

## Key settings

1. `config.shareMaxBytes`: the largest export that also gets a pasteable share string.
