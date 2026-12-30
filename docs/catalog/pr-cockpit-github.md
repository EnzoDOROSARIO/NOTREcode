---
readme: plugins/pr-cockpit-github/README.md
---

Connects PR Cockpit to GitHub on `github.com`: its pull requests, reviews and actions through your signed-in `gh` CLI. It needs PR Cockpit (`pr-cockpit`) and is off by default.

## Use cases

1. **Keep GitHub support on for PR Cockpit**: `notre plugins enable pr-cockpit-github`, or use the switch in **Settings › Plugins**. Turning it on turns PR Cockpit on with it; if PR Cockpit was already on before this plugin existed, turn this one on once.
2. **Review and act on GitHub pull requests**: PR Cockpit's panels keep reading GitHub through your `gh` login, and send only the comments, reviews, labels, edits and actions a person confirms.
3. **Keep your links, drafts and saved views**: thread links stay in NOTREcode's store, and unsubmitted review comments and saved views stay in this browser.

## Key settings

1. The plugin has no settings of its own: enable it with `notre plugins enable pr-cockpit-github`, and sign in with `gh auth login`.
