---
work: plan
id: aac7pgna
workstream: rcjhw814
short: Approvedadmin
audience: internal
---

# One administrator command, approved by fingerprint (2026-12-28)

The owner (2026-12-28, ask z9ga7n7p): "would love to have somth like this so i dont have to type the pw to remote stuff", then
"Build it now." An agent asks for one administrator command on a named machine, the owner sees the machine and the exact
command and confirms with a fingerprint, and it runs once. It saves typing the password and shows exactly what will run.

## Decisions

| #   | Decision                                                                                                                                                                                                                        | Status                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| A1  | A small root helper on each machine and an approval window on the Mac. `sudo`, PAM and the password stay as they are and keep working.                                                                                          | DECIDED (owner, 2026-12-28)        |
| A2  | The helper writes the request itself: machine, every argument, a one-use number, 120 s. The signature covers exactly those bytes, and the helper compares them with its own copy.                                               | DECIDED (owner, 2026-12-28)        |
| A3  | Only listed kinds of command. The first is `systemctl restart <listed service>`. No list of refused programs.                                                                                                                   | DECIDED (council, 2026-12-28)      |
| A4  | A service whose unit or program somebody other than root can change is refused, checked when asked and again just before it runs.                                                                                               | DECIDED (council, 2026-12-28)      |
| A5  | The helper is written in Go with its standard library alone: P-256 checks, Unix sockets and one static program for Linux and macOS, with no other dependency in a program that runs as root.                                    | DECIDED (orchestrator, 2026-12-28) |
| A6  | Off by default. One installer the owner runs per machine; removal leaves nothing behind.                                                                                                                                        | DECIDED (owner, 2026-12-28)        |
| A7  | A phone may see and refuse a request, not approve it.                                                                                                                                                                          | DECIDED (owner, 2026-12-28)        |

Taken from others: the request rules of [remote-sudo-approve](https://github.com/KMayne/remote-sudo-approve) (MIT) and the
review panel beside the fingerprint prompt of [Vouch](https://github.com/hev/vouch) (MIT or Apache-2.0). Rejected: keeping the
password and typing it for the person, a PAM module (signs no command), a sudo plugin (needs a rule without a password).

## Slices

- [x] Measured on the owner's Mac (macOS 27.2.1, 2026-12-28): the fingerprint prompt showed all 431 characters it was given, and macOS keeps a locked keychain key only for apps with an Apple profile (error -34018), so the key is a file only that Mac's security chip can use ^aacprbe2
- [x] The Linux helper with its tests, proven in a throwaway container with a test key ^aachepr3 — proof: helper Go tests, install container proof `PROOF: every step held`, plugin unit `5 files, 62 tests` (`349f2087a049105c`) and typecheck (`8ba7cdb390e68fe7`)
- [x] The approval window on the Mac, with pictures ^aacwnd4w — proof: Swift tests on another Mac `passed: 109 failed: 0` and `main.swift` typecheck ok; plugin unit `5 files, 62 tests` (`349f2087a049105c`) and typecheck (`8ba7cdb390e68fe7`)
- [x] The operation that asks, off by default, on every channel, with the installer and the removal ^aacpgn5p — proof: plugin unit `5 files, 62 tests` (`349f2087a049105c`), typecheck (`8ba7cdb390e68fe7`), install container proof `PROOF: every step held`, CLI recordings `status.txt` and `remove.txt`
- [ ] The owner's steps on the first machine: name the services, install, one touch, compare the code, one test restart ^aacwnr6s
- [ ] Later: installing a file with its difference shown, package installs, the macOS helper, agents under their own system user ^aac2atr7
