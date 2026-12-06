---
readme: plugins/invites/README.md
recordings: apps/cli/artifacts/invites-session.txt
---

Invite people into one thread with a browser link: one person (a single use) or anyone with the link (at most ten live sign-ins), as a viewer who reads or a member who also sends and steers. The invited person opens the link, signs in without an account, lands on that thread, and appears in presence and the co-edited composer. `invites.list` says who joined, and a revoke takes the access away before it ends anything else.

In the web UI, **Share** in the thread's header is the one place to invite: **Copy link** (anyone with the link, or one person, with a role) mints the link and copies it in one click, the QR code behind a small button; **Invite by name** does the same for one named person. The same sheet lists everyone with access and every live link with a role you change in place, and its last choice, **Remove access** or **Turn off link**, asks first.

## Use cases

1. **Bring a reviewer into one thread**: invite one person as a viewer, send the link, and they read the plan and the runs without an account or access to anything else on the machine.
2. **Pair for an afternoon**: invite one person as a member, so both of you type in the same composer and either may send; approvals stay yours unless the invitation says "can approve".
3. **Drop a public link**: invite "anyone with the link" as a viewer, and the first ten browsers that open it join that thread only; revoking ends all of them at once.

## Key settings

1. `invites.ttlSeconds`: how long a link stays redeemable when the invitation does not say (24 hours by default, 7 days at most).
2. `invites.maxUses`: how many browser sessions an "anyone with the link" invitation signs in by default (10, and never more).
3. `invites.auditEvents`: how many invitation events one thread keeps for `invites.audit`; the oldest go first.
