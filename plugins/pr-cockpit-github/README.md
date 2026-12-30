# pr-cockpit-github — GitHub support for PR Cockpit

Off by default. Connects PR Cockpit to GitHub on `github.com`: its pull request list, detail, checks, discussion,
changed files, images and the actions a person confirms, through your signed-in `gh` CLI. PR Cockpit itself (the panels,
the list and detail reader, and thread links) is the `pr-cockpit` plugin; this plugin registers the `github.com` code
host that PR Cockpit reads through.

## Turn it on

```sh
notre plugins enable pr-cockpit-github
```

Turn it on once if PR Cockpit was already on before this plugin existed, or use the switch in **Settings › Plugins**.
Turning this plugin on turns PR Cockpit on with it. While it is off, PR Cockpit still boots and reports `github.com` as
an unsupported host.

## Requirements

1. **PR Cockpit** (`pr-cockpit`).
2. **A `gh` login** (`gh auth login`). The token is read with `gh auth token --hostname github.com`, kept in memory only
   and never logged or written. Without it the panels say what to run.
3. **`git`**, to read each project's `origin` remote, and **`ssh`** when that remote uses a host alias from
   `~/.ssh/config` (`git@github-work:acme/app.git`): `ssh -G` names the real host.

## What it reads and sends

While a PR Cockpit panel is open it reads GitHub on its own, as PR Cockpit's README describes, and it sends only what a
person confirms: comments, reviews, labels, title and description edits, file-viewed marks, merge, ready, close, reopen,
revert, auto-merge and branch deletion. Linking or unlinking a pull request on a thread is written in NOTREcode's own
store on this server; nothing goes to GitHub. Thread links stay in that store; unsubmitted review comments, saved views
and the last used settings stay in this browser.

## Configuration

The plugin has no settings of its own: it takes no configuration, and finds `gh` on the PATH.

## Operations

It defines none: it contributes the GitHub host strategy to the `prCockpit.forge.*` seam operations that PR Cockpit
defines. PR Cockpit's exposed operations and panels stay in `pr-cockpit`.

## Tests

`test/plugin.test.ts` boots the real PR Cockpit plugin with and without this one: with it, a scripted `gh` and fetch list
a `github.com` pull request through `prCockpit.pullRequests.list`; without it, PR Cockpit answers the unsupported host
and starts no `gh`. `test/core-independence.test.ts` holds that no file of `plugins/pr-cockpit` names this plugin. The
moved GitHub tests cover every read and write strategy, image rules, writing completion and the forge parity suite.

Adapted parts of the GitHub strategy come under the MIT license; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
