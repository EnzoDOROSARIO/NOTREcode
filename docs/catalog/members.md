---
readme: plugins/members/README.md
recordings: plugins/members/artifacts/members-session.txt
---

Multiplayer permissions: organizations, projects, members (people, tokens, devices, peers), roles, invitations, private and shared threads. Zero config changes nothing. Off by default.

## Use cases

1. **Invite a teammate to one project**: `notre members invite` with a role; they see that project's shared threads only.
2. **Keep a thread private**: private threads stay invisible to other members, agents included.
3. **Give a CI token only what it needs**: add a token as a member with a narrow role on one project, so a leaked token cannot read other projects' threads.

## Key settings

1. `members.defaultVisibility`: whether new threads are private or shared by default.
