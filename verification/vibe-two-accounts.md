# Two independent Vibe subscription sign-ins

VISION 9.13 claims each account's sign-in state is read through the provider's own CLI, with one open clause: "Copilot and
Vibe promise one account each until a second real login is proven". This is the Vibe half of that clause. Copilot's is
separate ([plugins/ai-accounts/README.md](../plugins/ai-accounts/README.md) Open 1).

Only the owner can produce the proof: it needs two Mistral subscriptions and a browser. What can be checked without them
is the receipt — the machine-readable result of the procedure below — and `verification/src/vibe-account-proof.ts` is that
checker (`verification/test/vibe-two-accounts.test.ts` holds it to the five ways a receipt can look complete while
proving nothing).

## What the proof needs

|          |                                                                                                                                                                                                                                                 |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The CLI  | `vibe` 3.1.5 or newer (`vibe --version`). Its supported identity display is the `/whoami` slash command: "Display the Mistral signed-in user, workspace, and plan". Nothing here reads a credential file, a keyring entry or a browser profile. |
| Accounts | Two Mistral accounts, each with its own Vibe & Studio subscription, signed in through the CLI's browser flow.                                                                                                                                   |
| Consent  | Two browser sign-ins, by the owner. A live model turn is **optional** and needs its own spend consent, separately from this file.                                                                                                               |
| Never    | An API key. `VIBE_CLI_OIDC_ENABLED=1` is forced and `MISTRAL_API_KEY` is unset for every step, so the browser sign-in is the only thing that can answer.                                                                                        |

Three disposable directories stand in for three homes. Nothing here touches `~/.vibe`: point `VIBE_HOME` at each
directory and the real home is never opened.

## The procedure

Step 1 signs in the first account, step 2 the second, step 3 re-opens the first after the second exists (that is what
proves the two sign-ins do not share one stored session), and step 4 opens a home that was never signed in and must stay
signed out.

```sh
# Three empty homes, outside ~/.vibe and outside the repository.
VIBE_A=$(mktemp -d)/a; VIBE_B=$(mktemp -d)/b; VIBE_C=$(mktemp -d)/c

# 1. Sign the first account in. "Sign in to Mistral AI Studio", then finish in the browser.
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_A" vibe --setup
#    Read that home's own identity: /whoami prints the signed-in user, workspace and plan.
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_A" vibe
#    At the prompt: /whoami   then   /exit

# 2. The same for the second account, in a second home and a second browser account.
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_B" vibe --setup
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_B" vibe
#    At the prompt: /whoami   then   /exit

# 3. Re-open the first home now that the second is signed in: it must still show the first account.
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_A" vibe
#    At the prompt: /whoami   then   /exit

# 4. The negative control: a home that was never signed in must ask you to sign in.
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_C" vibe
#    It shows the sign-in prompt, not a user: /exit
```

In each step, note the two things a receipt can carry: that `/whoami` printed a signed-in user (not a sign-in prompt),
and whether the display you just read is the same account as the other home's or a different one. Copy nothing else —
no user name, no workspace, no plan, no organization, no e-mail, no token. `plugins/ai-accounts/src/drivers.ts`
(`vibeDriver`) is where notrecode keeps the same facts: a profile per `VIBE_HOME`, and the login run with those two
variables.

### Optional: one live turn per account

Only with the owner's separate consent for the spend. It answers the one question `/whoami` cannot — that a turn is paid
by the subscription — and it is one text-only prompt, no tools, no files:

```sh
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_A" vibe -p 'Reply with the single word: ok'
env -u MISTRAL_API_KEY VIBE_CLI_OIDC_ENABLED=1 VIBE_HOME="$VIBE_B" vibe -p 'Reply with the single word: ok'
```

Record it, or record `"ran": false`. Without it the proof rests on the identity displays, which is what the promise
needs; a failed turn is a different claim (routing and refusal classification) and does not change this one.

## The receipt

Write this to a file outside the repository (a receipt of disposable paths is not a source file):

```sh
node verification/src/vibe-account-proof.ts > /tmp/vibe-two-accounts.json   # prints the template
```

```json
{
  "version": "3.1.5",
  "oidcForced": true,
  "mistralApiKeyPresent": false,
  "auth": "oidc",
  "homes": [
    { "alias": "a", "home": "/tmp/x/a", "identityShown": true, "distinctIdentity": true },
    { "alias": "b", "home": "/tmp/x/b", "identityShown": true, "distinctIdentity": true }
  ],
  "reopenedFirstAfterSecond": true,
  "control": { "home": "/tmp/x/c", "signedOut": true },
  "turn": { "ran": false }
}
```

| Field                               | What it records                                                                                                      |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `version`                           | `vibe --version`, so the proof names the build it holds for.                                                         |
| `oidcForced`                        | `VIBE_CLI_OIDC_ENABLED=1` was forced for every step.                                                                 |
| `mistralApiKeyPresent`              | `MISTRAL_API_KEY` was unset for every step (so this is `false`).                                                     |
| `auth`                              | What answered the identity display: `oidc` for the browser sign-in, `api-key` if a key did, `unknown` if unrecorded. |
| `homes[].alias`, `homes[].home`     | The two steps of the procedure and the disposable `VIBE_HOME` each used.                                             |
| `homes[].identityShown`             | `/whoami` printed a signed-in user, workspace and plan in that home.                                                 |
| `homes[].distinctIdentity`          | The two displays were compared and differ: two accounts, not one signed in twice.                                    |
| `reopenedFirstAfterSecond`          | Home `a` was re-opened after step 2 and still showed the first account.                                              |
| `control.home`, `control.signedOut` | A third, never-signed-in home, and that it asked to sign in.                                                         |
| `turn.ran`                          | `false`, or `true` with `ownerConsent`, `textOnly` and `accounts: ["a", "b"]`.                                       |

## The verdict

```sh
node verification/src/vibe-account-proof.ts /tmp/vibe-two-accounts.json
```

The command prints one line and exits 0 only when the receipt passed, 1 when it did not. A recorded result looks like
this, in `verification/evidence/` when it lands:

```text
passed: two independent Vibe 3.1.5 subscription sign-ins in separate homes, OIDC only, with a signed-out control
```

- **passed** — the receipt proves two independent subscription sign-ins. The promise is kept and VISION 9.13's Vibe clause
  can be closed for that version.
- **inconclusive** — the receipt is missing evidence: no identity display, no forced OIDC witness, a home never re-opened,
  one home recorded, an unrecorded auth method. Nothing was contradicted; the procedure is simply not finished, and the
  promise stays as-one until it is. This is the ordinary verdict of a half-filled receipt, including the template.
- **failed** — the receipt contradicts itself: the same identity in both homes (one subscription signed in twice), one
  home used for both sign-ins, a control home that was signed in or reused, an API key answering, or a live turn without
  separate consent. The promise stays as-one, and the hint names the step to redo.

The checker never reads a credential, never calls a provider, and never records an identity: a receipt carrying an
e-mail, a bearer token or a key is refused rather than redacted, because a report that people copy around must not have
one to leak.

## Clean up

```sh
rm -rf "$(dirname "$VIBE_A")" "$(dirname "$VIBE_B")" "$(dirname "$VIBE_C")"
```

The three homes are throwaway directories; deleting them removes the sign-ins with them. Keep the receipt, not the homes.
