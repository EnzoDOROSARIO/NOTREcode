# Secret sharing UI and model (2026-12-05)

What the Secrets page and the grant model copy, for `plans/work/secret-sharing-plan.md`. Recalled details are marked
_(recall)_; the rest is from the linked pages.

## References

1. **GitHub organization secrets** ([docs](https://docs.github.com/actions/security-guides/using-secrets-in-github-actions),
   [REST](https://docs.github.com/en/rest/actions/secrets)): one row per secret name with its "Repository access"
   (all, private, or "N selected repositories"); editing opens a picker of repositories. The value is write-only. Access
   is per name, so rotating the value keeps the access list.
2. **Vercel environment variables** ([blog](https://vercel.com/blog/environment-variables-ui),
   [CLI](https://vercel.com/docs/cli/env)): one row per name, the environments it applies to as small labels in the
   row, an add form with name, value and target environments in one card _(recall: row height ~48 px, labels as chips)_.
3. **Infisical machine identities** ([docs](https://infisical.com/docs/documentation/platform/identities/machine-identities),
   [blog](https://infisical.com/blog/introducing-machine-identities)): a machine is its own identity, added to a project
   with a role; access is identity × project × environment.
4. **1Password Connect / `op run`** ([Connect](https://developer.1password.com/docs/connect/manage-connect/)): a token is
   scoped to vaults with r/w per vault; `op run` resolves references at process start, injects env, conceals values in
   output.

## Element by element

| Element                   | Best at it     | notrecode before     | Verdict                                                                             |
| ------------------------- | -------------- | -------------------- | ----------------------------------------------------------------------------------- |
| One row per secret name   | GitHub, Vercel | no Secrets page      | **Copy**: alias in mono, set/missing and its store under it                         |
| Access column on the row  | GitHub         | —                    | **Copy** as "Shared with": one chip per machine · run kind, "Not shared" otherwise  |
| Targets as chips          | Vercel         | —                    | **Copy**: chips at 24 px (32 on a phone), small radius, no pill                     |
| Add/edit form in one card | Vercel         | —                    | **Adapt**: inline card (secret, run kind, machine key, machine name), no modal      |
| Picker of targets         | GitHub         | —                    | **Adapt**: the machine field offers the machines already shared with (datalist)     |
| Identity per machine      | Infisical      | federation `did:key` | **Adopt**: the machine is its installation key; no second credential                |
| Approval of a request     | —              | inbox approval cards | **Ours**: a proposed grant waits in a card with Approve / Decline (tone stripe)     |
| Stop access               | GitHub (edit)  | —                    | **Adapt**: × on the chip, a preview naming the running processes that stop, confirm |
| Output concealment        | `op run`       | federation redaction | **Copy**: `[masked:ALIAS]`, also across chunk boundaries                            |

## What none of them do that notrecode needs

1. A grant is per run kind, not per environment, and only a person approves it; an agent may propose.
2. Revoking ends the live leases, and the worker stops the process that holds one.
3. An offline owner machine is waited for; no cached value ever answers.

## Gaps left

1. A key stored but referenced by no config does not appear unless a grant names it: `secrets.list` lists references.
2. No machine picker from the federation peers yet: the key is pasted (the hint names `notre federation id`).
