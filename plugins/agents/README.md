# @maocode/agents

The agent directory, ported from `@dshfiles/agents` (MIT): saved agents as `@handles` with a name, a glyph, a colour, a
brief, a model, a reasoning effort and a tool preset, and the record of what each one did.

The agents themselves are the loop's configuration (`agent-loop.agents`), so they export, import and diff like any other
setting, and the agent `agent.run { agent }` runs is the one the directory saved. This plugin owns the identity fields
and their edits; its own SQLite tables hold what a configuration file cannot: the threads each agent ran in and its
history.

| Operation        | What it does                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `agents.save`    | Creates (`create: true`) or edits an agent; a field left out keeps its saved value.              |
| `agents.enable`  | Turns an agent on or off: an agent that is off is left out of the `@` menu and mentions.         |
| `agents.remove`  | Removes an agent (`confirm: true`); its threads stay. The built-in `@default` cannot be removed. |
| `agents.threads` | The threads an agent ran in, newest first, with how many and when it last ran.                   |
| `agents.events`  | Its history: created, edited (which fields), turned on or off, removed, each thread it started.  |

The Agents panel (`Open Agents` in the palette) lists the loop's own agents beside an editor with Settings, Threads and
Events tabs. Start thread runs `page.thread.new { agent }`: a new tab whose first message runs that agent.
