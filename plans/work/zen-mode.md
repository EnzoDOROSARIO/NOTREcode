# Zen mode (2026-12-26)

Status: `DECIDED` (owner, 2026-12-25/26, after the mockup rounds); the rows marked _lead_ are the lead's and the owner may veto them.

One phone-first way to use NOTREcode: a bottom bar with Threads, New, Projects and Search, a project page that gathers everything about a project, and reviews decided where the change is read. Zen is a **configuration**, never a fork: the built-in preset `zen` switches plugins on and sets their options, leaving it puts the earlier values back, and no plugin asks "is this zen?".

**Resume here:** Z, the proof on a running instance. Everything above it is built on one local line, not landed. Each chunk's full plan (files, failing tests, traps) was written by a planner per area; the summary here is what the code has to end up doing.

## Decisions

| #   | Topic | Status | Direction |
| --- | ----- | ------ | --------- |
| ZM1 | Bottom bar | `DECIDED` (owner) | Threads with its waiting count, New, Projects, Search. No History, Review or Quota in the bar. |
| ZM2 | Projects | `DECIDED` (owner) | A list, then one project with Overview, Threads, Pull requests and History. Overview shows no quota. |
| ZM3 | Search | `DECIDED` (owner) | One full screen: the field near the thumb, the categories of today's More to scroll, quick results. |
| ZM4 | New | `DECIDED` (owner) | A centred, slightly fancy page: message, project, machine, model. A thread stays a chat with a normal text box. |
| ZM5 | Looking at a change | `DECIDED` (owner) | The code viewer with definitions and references. A sent annotation stays underlined and reopens on a tap. |
| ZM6 | Zen is data | `DECIDED` (owner: "une configuration de chacun des plugins") | The built-in preset `zen`. Each difference is a setting with a schema whose default is today's behaviour. |
| ZM7 | Project drag | `DECIDED` (owner) | `@notrecode/web-plugin/project-drag` is the one contract for dragging projects. Bubblify is one consumer; it names no other plugin and none names it. The target decides what a drop means, and the same act always exists by keyboard and touch. |
| ZM8 | Phone bar | `PREFERRED` (_lead_) | `web.phoneBar` holds 2 to 5 places, each a built-in (`new`, `search`, `inbox`, `more`) or a panel kind. An unknown kind is left out; fewer than two left draws today's bar. |
| ZM9 | Waiting count | `PREFERRED` (_lead_) | Threads carries the Inbox's count; Inbox itself is a Search tile. |
| ZM10 | One word | `PREFERRED` (_lead_) | "Zen mode" is the preset. Today's one-panel mode is renamed **Focus panel**. |
| ZM11 | Leaving | `PREFERRED` (_lead_) | `presets.leave` shows what goes back and changes nothing without `confirm`. A value zen set and the person edited meanwhile goes back too; the preview lists it. A setting zen never touched stays as the person left it. Reviews already waiting keep waiting. |
| ZM12 | Zen is per installation | `PREFERRED` (_lead_) | Every device on that server is in zen. |
| ZM13 | No queue of reviews | `DECIDED` (owner, 2026-12-18) | Threads and the project Overview show what waits. |
| ZM14 | Who may read pull requests | `PREFERRED` (_lead_) | `projects.summary` and `vcs.pullRequest.*` are `@admin`, like the thread's own pull request reads. The owner's sessions reach them; a paired `@default` token does not. |
| ZM15 | Project picture | `PREFERRED` (_lead_) | One picture sheet in threads, used by Bubblify and the project page. |
| ZM16 | Phone project chip | `PREFERRED` (_lead_) | Zen turns Bubblify's phone chip off, because the bar's Projects place chooses projects. |
| ZM17 | Machines | `PREFERRED` (_lead_) | "Runs on" shows free slots and memory for everyone, "?" when a machine does not say. |

## Progress

| Chunk | What | State |
| ----- | ---- | ----- |
| A1, A2 | `web.phoneBar`, `web.searchOpensIn`; the bar follows it | built |
| S0 | slots `project.tabs`, `pull-request.sections`, `review.card.actions`; slot titles | built |
| B1, B2 | the project drag contract; Bubblify on it | built |
| B3 | `projects.detectedImage` | built |
| C2 | pull request list, detail, search and last fetch for a repository | built |
| D1 | reviews know their project | built |
| E1, E4 | "Needs you first", New page settings, slot `threads.list-toolbar` | built |
| E2 | `accounts.next` | built |
| A3 | Focus panel rename | built |
| A4 | presets on every channel, `presets.leave`, Leave zen mode | built |
| B4, B5, B6 | picture sheet; thread list and picker on the drag contract; phone chip option | built |
| C3, C4, C5, C6, C7 | the projects plugin, its page and its tabs | built |
| D3, D4, D5, D6, D9 | See diff, Open in preview, phone viewer bar, decide from the viewer | built |
| D7, D8 | sent annotations | built |
| E3, E5, E6, E7, E8 | handoff to an account, quota ring, limit card, machines, New page heading | built |
| A5, A6 | Search screen, tiles | built |
| B7 | large recent-project tiles in the New page's project picker | built |
| Z | the `zen` preset, end-to-end proof, screenshots, visual council | last |
