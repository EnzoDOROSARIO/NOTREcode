---
readme: plugins/invites/README.md
recordings: apps/cli/artifacts/invites-session.txt
---

Invite people into one thread with a browser link: one person (a single use) or anyone with the link (at most ten live sign-ins), as a viewer who reads or a member who also sends and steers. The invited person opens the link, signs in without an account, lands on that thread, and appears in presence and the co-edited composer. `invites.list` says who joined, and a revoke takes the access away before it ends anything else.

In the web UI, the command palette's **Invite people to this thread** opens the Invite panel for the thread in focus: pick the role and the target, **Create link**, then **Copy** or scan the QR code. The same panel lists the thread's invitations with who joined through each, and **Revoke** asks first.

## Use cases

1. **Bring a reviewer into one thread**: invite one person as a viewer, send the link, and they read the plan and the runs without an account or access to anything else on the machine.
2. **Pair for an afternoon**: invite one person as a member, so both of you type in the same composer and either may send; approvals stay yours unless the invitation says "can approve".
3. **Drop a public link**: invite "anyone with the link" as a viewer, and the first ten browsers that open it join that thread only; revoking ends all of them at once.

## Key settings

1. `invites.ttlSeconds`: how long a link stays redeemable when the invitation does not say (24 hours by default, 7 days at most).
2. `invites.maxUses`: how many browser sessions an "anyone with the link" invitation signs in by default (10, and never more).
3. `invites.auditEvents`: how many invitation events one thread keeps for `invites.audit`; the oldest go first.
