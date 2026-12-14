# fork-sync

Run notrecode from a fork and keep it in step with upstream (owner round 26). Borrowed from GitHub's Sync fork box
("N commits ahead of, M behind upstream:main", Compare, Update branch, a pull request instead when it conflicts) and
the plugin manager's Update NOTREcode chip.

1. **What the checkout is**: a `fork` (its own remote plus upstream), a `clone` of upstream, a `local` checkout with no
   remote, or `none` (a release or npm install: the operations answer that and the page draws nothing).
2. **How far from upstream**: ahead and behind as last fetched, the base where they met, the release tags upstream has
   since, and upstream's changes grouped as a changelog (security, features, fixes, performance, other).
3. **When to sync**: after a release, as soon as a security fix lands, or once `suggestAfterChanges` user-visible
   changes landed; each switchable.
4. **Sync on request**: `fork.preview` merges in memory (`git merge-tree`) and lists the files that would conflict;
   `fork.sync` merges (git) or rebases the working copy (`jj rebase -b @`), refuses local edits and conflicts with the
   commands to sync by hand, and only a person may run it.

| Operation      | Kind     | CLI                     |
| -------------- | -------- | ----------------------- |
| `fork.status`  | query    | `notre fork status`     |
| `fork.fetch`   | mutation | `notre fork fetch`      |
| `fork.preview` | query    | `notre fork preview`    |
| `fork.sync`    | mutation | `notre fork sync --yes` |

Each is also an agent tool, an MCP tool and a palette action. The web shows Settings › General › Fork and the status
bar's `Upstream · N`, drawn only while a sync is due. Nothing polls: reads run when a page or a person asks, and only a
person's press fetches or syncs.

## Settings

`notre config set fork-sync.<key> <value>`: `checkout` (default: the checkout notrecode runs from), `upstreamRemote`
(`upstream`), `upstreamUrl` (`https://github.com/astahmer/notrecode.git`), `branch` (`main`), `suggestOnRelease` (on),
`suggestOnSecurity` (on), `suggestAfterChanges` (10; 0 never).

Proof: `test/fork-rules.test.ts`, `test/fork-kernel.test.ts`, `test/fork-ui.effect.test.ts`,
`test/fork-sync.system.test.ts` (real git and jj), `plugins/fork-sync/test/web-fork-sync.system.test.ts` (screenshots in
`apps/web/artifacts/fork-sync/`), CLI recording in `plugins/fork-sync/artifacts/fork-sync.txt`.
