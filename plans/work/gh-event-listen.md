---
work: plan
id: gedzy2ds
workstream: rcjhw814
short: Ghlisten
audience: internal
---

# `gh event listen` for pull request waits

Owner's ask zqxcdfty ("should we use this ?", 2026-12-28). Listening is built and off by default
(`pullRequestEvents`, [plans/05](../05-execution-durability.md)); what is unproven is row TR3 of
[plans/17](../17-verification-debt.md).

- [ ] One real try on a new private scratch repository, with a separate copy of gh 2.108.0 (ask zqxcdfty, owner: "yes ok"). It waits for the orchestrator to have read the script. Afterwards: write the result into TR3, and ask the owner separately about deleting the archived repository ^jfgtc6st
- [ ] gh 2.102.0 to 2.108.0 on the M4, the M1 and cachyos (ask zqxcdfty). It waits for a good try, then for the owner's yes to the sudo steps below by name; nothing else needs it. Details below ^vyg6wtk1

## The gh update

Prepared: nixfiles commit `a85418cb2ef9b34352180b2baa8d817229a31102`, not pushed. It takes gh from the official
release archives. Built on the M4 on 28 December and compared with the live generation: only gh differs. Not built on
the M1 or cachyos. Order: M4, M1, cachyos, one at a time; the M1 and cachyos only in a moment the landing lead gives.

Every Home Manager switch runs these sudo steps, with or without gh:

| Machine | Step | What it does |
| --- | --- | --- |
| M4, M1 | `mas install 6468120888` | `mas list` finds no app because Spotlight indexing is off, so each switch tries to install CleanMyKeyboard again, though it is there. `mas` 7.0.0 starts a plain `sudo`, which may ask for the password |
| M1 | `sudo -n pmset -c sleep 0 disksleep 0` | runs because `disksleep` is 10; never asks |
| cachyos | `sudo -n cmp`, then `sudo -n install` if the polkit rule differs | never asks. A third step, `sudo -n ln` for codex, runs only when that link is wrong; it is right today |

A check for the app's folder in nixfiles, instead of `mas list`, would avoid the first step on both Macs.

Before the owner gets a command: build again and compare again, because the live generation or
`~/.claude/settings.json` may have changed. That file is a separate one on the M4 (`fastMode: false`), and a switch
replaces it. The M1 runs nixfiles `17301589`, so the gh change goes on that commit there. gh is not signed in on
cachyos.

The M4 command. The backup ending is new each time, so an older backup is never put back, and nothing happens when no
backup was made:

```sh
b="hm-$(date +%Y%m%d%H%M%S)"; nh home switch "$HOME/dev/nixfiles?rev=a85418cb2ef9b34352180b2baa8d817229a31102" -c macbook -b "$b"; if [ -f "$HOME/.claude/settings.json.$b" ]; then mv -f "$HOME/.claude/settings.json.$b" "$HOME/.claude/settings.json"; fi; zsh -lc 'gh --version; gh auth status'
```

The way back on the M4, to generation 287 (it runs the same steps):

```sh
bash /nix/store/8nzl9k9g5z5wg03ih2yv92qqp9c5rfnf-home-manager-generation/activate
```
