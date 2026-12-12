---
readme: plugins/fork-sync/README.md
---

Run NOTREcode from your own fork and keep it in step with upstream, as GitHub's Sync fork does: how far the fork is ahead of and behind upstream, what upstream changed since they met, when a sync is worth it, and a previewed sync on request. On, but inert where NOTREcode runs from no checkout: nothing polls, and only a person fetches or syncs.

## Use cases

1. **Is my fork behind?**: `notre fork fetch` adds upstream as a remote when the checkout has none, fetches it and lists the releases and changes it landed, grouped as a changelog.
2. **When to sync**: the status bar shows `Upstream · N` once upstream released a version, landed a security fix or `fork-sync.suggestAfterChanges` user-visible changes; its tip says which.
3. **Sync without surprises**: `notre fork preview` lists the files that would conflict; `notre fork sync --yes` merges (git) or rebases the working copy (jj) only when nothing does, and Settings › General › Fork has the same presses.
