# VPS trial artifacts (`mao serve` as a systemd user unit, cachyos-x8664-alex)

Screenshots from the three deployment trials. The write-ups are `.tmp/vps-trial.md` (trial 1, 2026-11-26 21:45) and
`.tmp/vps-trial-2.md` (trials 2 and 3, 2026-11-26 22:47 and 23:41) in the thread workspace; both are gitignored, so this directory keeps the
visual evidence.

| File                                | What it shows                                                                                                                                                                                                       |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `blank-insecure-origin-desktop.png` | Trial 1, before the SHA-256 fallback: the page over plain `http://100.117.188.61:7340` stays blank (`crypto.subtle` is unavailable outside a secure context).                                                       |
| `thread-list-desktop.png`           | Trial 1, same server through an SSH loopback tunnel (`http://127.0.0.1:17340`): the thread list renders, 1440×900.                                                                                                  |
| `thread-list-phone.png`             | Trial 1, the same page on a phone, 390×844 @2x.                                                                                                                                                                     |
| `plain-http-desktop.png`            | Trial 2, `main@origin` `0ea5008d` over plain `http://100.117.188.61:7340` (no tunnel): signed in with a `mao web login` link, both threads listed, Clients chip `1 remote · 0 running`, 0 console errors. 1440×900. |
| `plain-http-phone.png`              | Trial 2, the same session on a phone, 390×844 @2x.                                                                                                                                                                  |
| `trial3-plain-http-desktop.png`     | Trial 3, `main@origin` `adfc9e41`: the unit written by one `mao serve install --now` (no edit), paired with `mao servers add`, thread listed, Clients chip `2 remote · 0 running`, 0 console errors.                |

Trial 2's page reports `isSecureContext=false` and `typeof crypto.subtle === "undefined"`: the transport contract check
falls back to its own SHA-256, and the Clients chip proves the plugin `ui/` folder now ships inside the binary (trial 1's
`UiModuleUnavailable` is gone).
