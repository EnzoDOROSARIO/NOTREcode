# @maocode/team

A team is a **signed peer roster** of installations working on the same repository. There is no central server and no
account: the installation that creates a team owns the roster, signs every version of it with its Ed25519 installation
key, and mints single-use invite codes. A teammate joins with a code, verifies the signed roster itself and keeps it.

Off by default: the runtime registers the plugin with `enabledByDefault: false`, and every `team.*` operation starts in
`@admin` (it reveals teammates, their URLs and their thread titles). `team.peer.*` is in no exposure group: only the
federation allowlist reaches it.

## Repository identity

`repoKey(url)` turns any form git accepts for a remote into one key teammates share:

| remote                                       | key                                                                |
| -------------------------------------------- | ------------------------------------------------------------------ |
| `git@github.com:Astahmer/dshfiles.git`       | `github.com/astahmer/dshfiles`                                     |
| `https://github.com/astahmer/dshfiles`       | `github.com/astahmer/dshfiles`                                     |
| `ssh://git@github.com/Astahmer/dshfiles.git` | `github.com/astahmer/dshfiles`                                     |
| `https://gitea.local/A/B`                    | `gitea.local/A/B` (path case kept: the host may be case-sensitive) |
| `file:///x`                                  | none: a local path is not a shared identity                        |

The user part, the `.git` suffix and trailing slashes are dropped; an scp-style remote becomes `host/path`; the host is
lowercased, and so is the path on github.com, gitlab.com and bitbucket.org. The remote is `origin`, else `upstream`, else
the first one, read with `jj git remote list` and falling back to `git remote -v`. A project without a remote cannot join
a team (`TeamFailure reason: 'no-remote'`).

## Operations

| operation                                       | what it does                                                                         |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| `team.create {project, name?}`                  | reads the project's remote, signs roster v1; this installation owns it               |
| `team.invite {team, ttlMs?}`                    | mints a single-use code (7 days by default), stored hashed                           |
| `team.join {url, code, name?}`                  | calls `team.peer.join` on the owner, verifies and stores the signed roster           |
| `team.list {}`                                  | every team here, with whether its signature verifies against the owner key in its id |
| `team.leave {team}`                             | forgets a joined team; the owner ends its own once it is the only member             |
| `team.remove {team, member, confirm: true}`     | drops a member, bumps the version, re-signs                                          |
| `team.promote` / `team.demote {team, member}`   | several admins; the last admin cannot be demoted                                     |
| `team.peer.join {code, url, participant, name}` | served to peers: checks the code, adds the member, answers the signed roster         |
| `team.peer.roster {team}`                       | served to peers: the signed roster, to member installations only                     |
| `team.resolve {ref, project?}`                  | a commit or a thread link → `{thread, access, title, hint}`; backs `mao thread-of`   |

## Commit links

Every commit a thread workspace lands through `workspaces.snapshot` or `workspaces.integrate` carries one Git trailer:

```
Maocode-Thread: mao://<installation key>/thread/<id>
```

The owner-keyed id survives a thread move (the host records resolve it), so a pushed commit names the thread that made
it with no server involved. The team plugin only fills the `trailers` input `@maocode/workspace-jj` already takes, and
`withTrailers` replaces a line with the same key, so a second integrate rewrites nothing.

`team.commitTrailers` decides: on by default, switchable per installation, project and thread
(`mao config set team.commitTrailers false --project`), and `MAOCODE_NO_TRAILERS=1` turns it off for one shell. Off means
no trailer at all: the plugin adds none, and it never strips a trailer already in a description.

`team.resolve` reads them back: `mao thread-of <commit>` runs `jj log -r <ref> -T description` (falling back to
`git log -1 --format=%B`), parses the trailer, and answers `{thread, access: 'local'|'held'|'none', title, hint}`; a
`mao://…/thread/…` link (or the served UI URL that carries it) resolves the same way with no project. An unknown commit,
a commit without the trailer and a malformed trailer each get their own refusal with the command that fixes it.

## Authorization

1. `team.create`, `team.invite`, `team.join`, `team.leave`, `team.remove`, `team.promote` and `team.demote` are refused
   when the call arrives through federation (`FederatedRequest`): a roster changes only on the installation that owns it.
2. A roster write on the owner side requires this installation to be the creator (`own`). A joined installation can read
   and leave, never edit.
3. `team.resolve` is a read: it reveals which thread a commit names and whether this installation holds it, never a
   transcript.
4. `team.peer.join` needs a valid, unexpired, unused code. Reuse is `forbidden`, expiry is `expired`, an unknown code is
   `invalid`.
5. `team.peer.roster` needs the caller installation's did in the roster; a non-member gets `forbidden`.
6. A roster always has at least one admin: demoting or removing the last one is `invalid`.

The caller's installation did comes from the signed federation request, never from the payload of `team.peer.join`.

## What leaks

1. The roster: member names, DIDs and URLs, to every member of that team.
2. Titles, status and run state of team-visible threads, to members (later chunks).
3. Transcripts only to grant holders, after federation redaction.
4. Commit trailers carry the owner key and the thread id into git history that may be pushed publicly; they name the
   thread, not its content.
5. Revocation cannot erase what a member already copied.
6. A steerer's prompt runs with the owner's tools and credentials, as with any multiplayer harness; the owner's member
   guards and approval policy still decide.

## Storage

Three tables, created by the first call: `teams` (roster metadata plus the signature over the current version),
`team_members` (one row per member, ordered by `joined_at`) and `team_invites` (`code_hash`, `team`, `expires_at`,
`used_at`). A member rebuilds the roster from its rows, so a signature that does not verify is a refusal, never a silent
rewrite.
