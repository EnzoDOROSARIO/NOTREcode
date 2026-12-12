---
readme: plugins/timestamps/README.md
---

The time of every row in a thread: each message and answer beside its Copy, each tool call at the row's end, and each turn on the scroll rail's card. Quiet and muted, the full date in the tooltip. On by default; it adds no operation and loads one small island.

## Use cases

1. **When did I ask that?**: hover a message (always shown on a phone) to read its time; hover the time for the full date.
2. **How long ago, at a glance**: `notre config set plugins.builtin.timestamps.config.show relative` reads "5m ago", "3h ago", "Yesterday".
3. **A cleaner timeline**: `show: off` removes every time, the tool rows keep their duration.
