# @maocode/skills

Skills: a folder with a `SKILL.md` (front matter `name` and `description`, then the instructions) and the files it refers to. An agent sees them only when it needs them: it finds one with `skills.list` or `tools.search` ("skill …") and reads it with `skills.get`, so an installed skill costs no context until a task matches its description.

A runtime built-in (`skills`, on by default, imported lazily; nothing is read until a call). Packs install skills through `skills.add` and remove them through `skills.remove` ([plugin-manager](../plugin-manager/README.md#packs)).

## Operations

| Operation       | Kind     | What it does                                                                                                                                             |
| --------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `skills.list`   | query    | `{ query? }`: every skill with `name`, `description`, `origin` (`installed` or `project`), `path`, `files` and the `pack` that added it.                 |
| `skills.get`    | query    | `{ name, files? }`: the SKILL.md body without front matter (`instructions`) and the file list; `files: true` adds every file's text (`contents`).        |
| `skills.add`    | mutation | `{ name, files, pack?, replace? }`: writes `<home>/skills/<name>/` (staged beside it, renamed in). An existing name is `SkillConflict` unless `replace`. |
| `skills.remove` | mutation | `{ name, confirm: true }`: deletes an installed skill. Project skills are project files and stay (`SkillNotFound` with the hint).                        |

All four are marked as tools (agents, MCP, `mao tool`); `skills.remove` is destructive. `skills.list` and `skills.get` are in the `@default` client exposure (the web Plugins page); the writes run only when the user asked. CLI: `mao skills list [query]`, `mao skills show <name> [--files]`.

## Where skills come from

1. `<home>/skills/<name>/SKILL.md`: installed (by a pack, or `skills.add`). A `.maocode-skill.json` beside the files records the pack.
2. `<project>/.agents/skills/<name>/SKILL.md`, then `<project>/.claude/skills/<name>/SKILL.md` (config `plugins.builtin.skills.config.projectRoots`). Read like AGENTS.md: no trust check, because a skill is instructions the agent reads on request, not code.

The first root holding a name wins: an installed skill shadows a project skill of the same name (a pack preview warns about it).

## Design decisions

1. **On demand, not in the system prompt.** The agent loop already defers its tool catalog behind `tools.search`; a skill catalog in every prompt would spend tokens on every turn. `skills.get` is a query tool the agent calls when a description matches (adopted from Claude Code skills and the DSH skill tool).
2. **A skill is files, validated as a whole.** `files` is a record of relative paths: no `..`, no backslash, no absolute path, at most 64 files of 256 KiB each, and a `SKILL.md`. The keys are checked by one filter over the record, because a key Schema on a `Schema.Record` silently drops keys that fail instead of refusing them.
3. **Front matter parsing is shared narrowly.** `@maocode/skills/frontmatter` (`Frontmatter.parse/text/list`) reads the YAML subset SKILL.md, Claude Code agents and commands use; the plugin manager's Claude Code adapter imports it instead of a copy.

## Tests

`pnpm exec vitest run plugins/skills`: front matter (scalars, lists, block text); project and installed skills listed, read on demand, added with a pack marker, refused on conflict, found through `tools.search`, removed (project skills stay); paths leaving the folder and a skill without SKILL.md refused.

## Open

1. No `skills.update` from a source: a pack update replaces the folder.
2. Skills are not versioned or content-hashed like plugins; the pack record holds the previous files for `packs.remove`.
