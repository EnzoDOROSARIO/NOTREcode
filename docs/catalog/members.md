---
readme: plugins/members/README.md
recordings: apps/cli/artifacts/members-session.txt
---

Multiplayer permissions: organizations, projects, members (people, tokens, devices, peers), roles, invitations, private and shared threads. Zero config changes nothing. Off by default.

## Use cases

1. **Invite a teammate to one project**: `mao members invite` with a role; they see that project's shared threads only.
2. **Keep a thread private**: private threads stay invisible to other members, agents included.

## Key settings

1. `members.defaultVisibility`: whether new threads are private or shared by default.
