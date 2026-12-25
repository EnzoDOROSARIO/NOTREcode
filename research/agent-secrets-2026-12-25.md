# How can agents use a key all day without the person's vault standing open?

Replicate Fly's tokenizer behind a separate list, the way 1Password service accounts keep one: agents ask a small holder
to send a request with a key, and the holder never hands the key out. Departures:

1. The holder runs under its own OS user on the same machine, not as a service somewhere else.
2. It has no "read the value" call and no general "run this command with the key" call.
3. The first step keeps the list in the holder itself. A machine-secrets product comes with the second machine, when one
   place to change and cut off keys starts to pay for its account.

Owner, 2026-12-25: "is there any way we can have the best of both worlds and have it unlocked for "us" like our own agents
[…] while keeping it locked/not accessible by anyone else?" The answer in one line: not one vault unlocked for some, but a
second, small list that agents can use and nobody can read out.

## What can and cannot be stopped

1. Programs of one OS user are one party. A code signature names the program (`node`), not the agent it runs, and any
   program of that user can start the same `node`. So a holder can check the user, never "one of ours", while agents
   share the person's user.
2. A holder under another user stops reading the value through it, on macOS and on Linux. It does not stop another
   program of the caller's user from making a call the grant allows.
3. Agents and their server under their own OS user stop that too. This is the only step that makes "locked for everyone
   else" true, root excepted.
4. An agent misled by a text it read makes allowed calls itself. Narrow grants, a rate limit and a person's yes for calls
   that destroy are the answer, not a better check of the caller.

## References

1. **1Password CLI** ([app integration](https://www.1password.dev/cli/app-integration-security/), _documented_): approval
   per account and terminal session, ends after 10 minutes unused and 12 hours at most.
2. **1Password SSH agent** ([security](https://www.1password.dev/ssh/agent/security/), _documented_): approval per
   application and key; the private key stays in the agent.
3. **1Password service accounts** ([security](https://www.1password.dev/service-accounts/security/), _documented_): a
   token reaches only the vaults it was made for; access cannot be added later.
4. **Bitwarden Secrets Manager** ([tokens](https://bitwarden.com/help/access-tokens/),
   [plans](https://bitwarden.com/help/secrets-manager-plans/), [CLI](https://bitwarden.com/help/secrets-manager-cli/),
   _documented_): machine accounts per project; the free plan has 3 projects and 3 machine accounts and no event log; a
   revoked token's session can live up to an hour; `bws run` "does not create a sandbox".
5. **Fly tokenizer** ([source](https://github.com/superfly/tokenizer), _README_): a proxy opens a sealed secret, adds the
   header and holds each secret to its allowed hosts.
6. **Infisical Agent Vault** ([source](https://github.com/Infisical/agent-vault), _README_): a proxy swaps a dummy key for
   the real one, one token per agent, unmatched hosts can be denied. Its README no longer recommends the open version.
7. **OpenSSH `ssh-add`** ([manual](https://man.openbsd.org/ssh-add), _documented_): use without reading, with confirm
   (`-c`), lifetime (`-t`) and destination limits (`-h`).
8. **Secretive** ([source](https://github.com/maxgoedjen/secretive), _README_): keys made in the Secure Enclave cannot be
   exported; a notice on each use.
9. **SPIRE** (unix attestor, _documented_): names a workload by user, group, path and hash. **Vault Proxy** (_documented_):
   signs in by itself for local callers.
10. **Linux** ([Yama](https://www.kernel.org/doc/html/latest/admin-guide/LSM/Yama.html),
    [systemd credentials](https://systemd.io/CREDENTIALS/), _documented_): limits on tracing a process of the same user; a
    service's secret encrypted to the machine and opened at its start.
11. **git and GitHub** ([credential helpers](https://git-scm.com/docs/gitcredentials), _documented_): git asks a helper per
    URL; a GitHub App's installation token ends after an hour and can be held to repositories and permissions.

## Findings

| Finding                                        | Who                                   | How known  | Constraint                               | notrecode today                               | Verdict                                                     |
| ---------------------------------------------- | ------------------------------------- | ---------- | ---------------------------------------- | --------------------------------------------- | ----------------------------------------------------------- |
| Machines get their own small list              | 1Password service accounts, Bitwarden | documented | the person picks each key                | grants per secret × machine × run kind        | Copy: only named keys, never the personal vault             |
| The key is added on the way out                | Fly tokenizer, Infisical              | README     | works for HTTP only                      | `secrets.run` puts the value in a program     | Copy: a `request` call, exact host, method and path         |
| The key never leaves its holder                | ssh-agent, Secretive                  | documented | the holder must be another OS user       | the server resolves as the person's user      | Copy: a holder under its own user, from the first step      |
| Tools that need a key get a short-lived one    | GitHub App tokens, git helpers        | documented | the tool can read that token             | none                                          | Copy, second step                                           |
| A command runs with the key in its environment | `op run`, `bws run`, Teller           | documented | masking misses an encoded or split value | `secrets.run`, for services a person approved | Reject for agents: their commands decide what happens to it |
| Approval per program, ends when unused         | 1Password CLI and SSH agent           | documented | someone must be there                    | none                                          | Reject for daily use; keep it for calls that destroy        |
| Caller known by signature or path              | macOS XPC, SPIRE                      | documented | names `node`, not the agent              | none                                          | Reject as a wall                                            |
| Opens by itself after a restart                | systemd credentials, Vault Proxy      | documented | root can read it                         | none                                          | Copy: the holder starts at boot, nobody types anything      |

## Skip

1. A Vault or Boundary server: its own unlocking and policies for a handful of keys.
2. A run token before agents have their own user: whoever can imitate the caller can also ask for the token.
3. One list for all machines without a machine-secrets product: a copied key cannot be cut off per machine.

## Couldn't check

1. Apple's own pages on Keychain access lists and the Secure Enclave could not be read; nothing above rests on them.
2. The licence of Fly's tokenizer and whether Teller is still maintained.
3. How well a TPM or the Secure Enclave can guard the holder's file. It is not needed for the first step.
4. No code was written and nothing was measured.

## What none of them do

Show the person, on one screen, what each agent key was used for and what was refused, with one switch that stays off
after a restart. Bitwarden's free plan has no log at all.

## Council

Question put neutrally first (what is the best way), then our design. Seats: Opus and DeepSeek Flash; the GPT seat had no
account with quota and was left out, not replaced.

| Round | Opus     | Flash    |
| ----- | -------- | -------- |
| 1     | no score | no score |
| 2     | 6        | 6        |

Both chose the separate list and the holder under its own user in round 1 without seeing ours. Round 2 changed the design:
the general `run` call is gone, grants name paths and a rate, the switch survives a restart, the run token waits for the
agents' own user, and the text no longer says "closed" before that step. The changed design was not scored again. Keeping the
first list in the holder itself is our own simplification; neither seat judged it.
