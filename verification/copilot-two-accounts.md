# Two independently signed-in Copilot CLI accounts

VISION 9.13 promises **one** Copilot account per machine "until a second real login is proven", and
[plans/17-verification-debt.md](../plans/17-verification-debt.md) row **A5** asks the same question: are two Copilot
accounts on one machine isolated? The Copilot CLI has no non-interactive status command and keeps its token in the OS
keychain, which notrecode refuses to read ([plugins/ai-accounts/README.md](../plugins/ai-accounts/README.md) decision 4):
no command of ours can answer whether two profiles are the same GitHub account. The owner can, by signing two scratch
config homes in with two distinct subscriptions and saying whether what the CLI showed differed.

This page is the procedure and the receipt. `verification/src/copilot-account-proof.ts` holds the receipt's Schema and
the one checker that accepts or refuses it; `verification/test/copilot-two-accounts.test.ts` is the executable spec of
both.

What a pass changes: the `missing:` clause of VISION 9.13 for Copilot, and plans/17 A5. What no pass here changes: the
Vibe half of 9.13, and any claim about a second machine — a second host is a different claim, made there or not at all.

## What a receipt records, and what it must never record

| Field                  | Recorded value                                                                    |
| ---------------------- | --------------------------------------------------------------------------------- |
| `cliVersion`           | what `copilot --version` printed, trimmed: both profiles ran the same build       |
| `inheritedTokensUnset` | `true` only when `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` and `GITHUB_TOKEN` were unset |
| `ghFallbackRuledOut`   | `true` only when an implicit `gh auth token` cannot be the common credential      |
| `profileA`, `profileB` | `accounts.status` after each profile's own `accounts.login`: `authenticated`      |
| `identitiesDiffer`     | `yes` / `no` / `unknown`: the owner's own attestation that the two logins differ  |
| `returnToA`            | `accounts.status` for A after a turn as B: must still be `authenticated`          |
| `signedOutProfile`     | `accounts.status` for a third profile nobody logged in: must be `unauthenticated` |

Never recorded, in the receipt or anywhere else: a profile path, an e-mail, a GitHub login, a token, or a copy of any
keychain entry. The Schema is exact (`onExcessProperty: 'error'`), so a receipt that names one of those fails to decode
instead of quietly proving more than it should.

## Run it (owner only, on this machine)

Both profiles are **scratch** config homes notrecode creates. Do not sign the real default Copilot CLI out, do not move
the keychain, and do not reuse `~/.copilot`.

1. **Unset the inherited credentials** in the shell that runs every step below:

   ```sh
   unset COPILOT_GITHUB_TOKEN GH_TOKEN GITHUB_TOKEN
   ```

2. **Rule out the `gh` fallback.** With the same environment, `gh auth status` must report signed out — otherwise `gh`'s
   one token could be what signs both profiles in, and the receipt's `ghFallbackRuledOut` stays `false`.

3. **Create and sign in profile A**, with a first subscription:

   ```sh
   notre accounts add --kind copilot --id copilot-a
   notre accounts login --account copilot-a --mode interactive   # browser flow, or add --device-code on a headless host
   notre accounts status --account copilot-a
   ```

   `copilot login` writes into `COPILOT_HOME` (what the account's profile environment sets); running the CLI by hand
   reaches the same place with the official `--config-dir <the account's profileDir>`. A nonzero login exit, or a turn
   the runtime reports as refused, is what `accounts.status` records for a kind with no status command — a successful
   exit alone is not identity evidence.

4. **Create and sign in profile B** with a _different_ subscription, and read its status the same way
   (`--id copilot-b`).

5. **Attest the identities.** Take one turn as each account and compare what the CLI shows for the account. Record only
   whether they differed (`yes`), whether they are visibly the same account (`no` — the keychain is shared and the claim
   is false), or that you could not tell (`unknown` — proves nothing either way).

6. **Return to A.** Take a turn as A again and record `notre accounts status --account copilot-a`.

7. **Negative control.** `notre accounts add --kind copilot --id copilot-signed-out`, never log it in, and record
   `notre accounts status --account copilot-signed-out` — it must be `unauthenticated`.

8. **Write the receipt** to `verification/results/copilot-two-accounts/receipt.json` (gitignored, like every other
   `verification/results/` artifact):

   ```json
   {
     "cliVersion": "copilot 1.0.2",
     "inheritedTokensUnset": true,
     "ghFallbackRuledOut": true,
     "profileA": "authenticated",
     "profileB": "authenticated",
     "identitiesDiffer": "yes",
     "returnToA": "authenticated",
     "signedOutProfile": "unauthenticated"
   }
   ```

9. **Judge it**, with the same checker the test exercises — copy the file's fields into a scratch test or a `node`
   session, and read the `problems`:

   ```sh
   pnpm exec vitest run verification/test/copilot-two-accounts.test.ts
   ```

   `CopilotAccountProof.check(text)` returns `{ accepted, problems }`. `accepted: true` needs every field above; each
   refusal names the step to redo, in the words of the guide.

## When it refuses

| Refusal                                             | What it means                                                                 |
| --------------------------------------------------- | ----------------------------------------------------------------------------- |
| `identitiesDiffer: "no"`                            | both profiles are the same account: one account per machine stays the promise |
| `identitiesDiffer: "unknown"`                       | nobody saw a difference, so a second account is unproven                      |
| `signedOutProfile` anything but `unauthenticated`   | the control is logged in: it isolates nothing                                 |
| `returnToA` not `authenticated`                     | the two profiles share state                                                  |
| `inheritedTokensUnset` / `ghFallbackRuledOut` false | one credential outside the profiles could have signed both in                 |

A gate that cannot run — no second subscription, an inaccessible identity, an affected keychain, or no consent — leaves
the one-account promise unchanged. Absence of this proof is not proof that the provider makes it impossible: it is an
open row (plans/17 A5), not a verdict.

## Stop conditions

Stop and report, rather than making the receipt fit: if the two profiles answer the same identity, if logging in either
one would sign the owner's real default CLI out of anything, if the OS keychain refuses a second entry, or if the receipt
would have to hold a path or an identifier to be written at all.
