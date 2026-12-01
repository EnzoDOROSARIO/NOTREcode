# Settings › Members: the three read states

The Members section (`apps/web/src/web/views/islands/members-component.ts`) draws one of three states for an
organization-less installation. Two of them are empty in the same way — `orgs` is `[]` — and saying which fact it is
takes a field of its own: `loaded` records that a roster read answered at least once, and only `Loaded` sets it.

| State              | What the section knows                         | Model                                     | Draws                                                    |
| ------------------ | ---------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| Reading            | nothing yet                                    | `busy`, `loaded` unchanged                | `Loading…`, no action                                    |
| Refused            | `orgs.list` answered with an error             | `busy: false`, `loaded: false`, `error`   | the `role="alert"` line and `Check again`                |
| Empty installation | `orgs.list` answered, there is no organization | `busy: false`, `loaded: true`, `orgs: []` | `data-members-empty`: the copy and `Create organization` |

`Check again` (`[data-members-action="check-again"]`) clears the error and asks `LoadMembers.make({ org: '' })` again;
a second refusal leaves it where it was. Without `loaded`, a `PolicyRefused` from `orgs.list` (a read that needs a
member of this installation) announced "membership is off" and offered to create the first organization — an action
the same policy refuses.

A refused write is not a refused read: `Failed` after `Create organization` or any roster write keeps `loaded` as it
was, so the create form stays under the inline error and the user can retry it.

Proof: `apps/web/test/h3-members-read-states.effect.test.ts` drives the three states through `HtmlScene` on
`MembersNoDeps` — a refused first read (and a refused second one), a successful empty read, and a refused create after
an empty read. The empty path on the real app stays covered by `apps/web/test/members-viewer.system.test.ts`, which
reaches `[data-members-empty]` after a successful read.

Gap: the refused state has no capture yet — the browser test above starts from an installation whose `orgs.list` is
allowed, so the frame needs a scratch instance with membership enforced and this page refused.
