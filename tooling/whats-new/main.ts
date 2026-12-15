#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { WhatsNewDraft, type WhatsNewEntry } from './draft.ts'

const usage = `node tooling/whats-new/main.ts [--check] [--revset <revset>]

Writes docs/catalog/changes/<plugin>.md from the landed revisions whose description carries a
\`Whats-New: <plugin>: <line>\` trailer (one per line of note, the author's call: only what a person would notice).
--check            write nothing; fail naming the files a run would change (the land queue's gate)
--revset <revset>  the revisions to read (default: ::@, so a change's own trailers count before it lands)`

class WhatsNewFailed extends Schema.TaggedError<WhatsNewFailed>()('WhatsNewFailed', { message: Schema.String, hint: Schema.String }) {}

/** The version a plugin's manifest declares (`definePlugin({ version: '0.1.0' })`): what `plugins.list` reports it serves. */
const manifestVersion = /\bversion:\s*'(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)'/u

const capture = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('jj', ['--no-pager', '--color=never', ...args]))
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )
      if (Number(code) !== 0)
        return yield* new WhatsNewFailed({ message: `jj ${args[0] ?? ''} failed: ${stderr.trim()}`, hint: 'Run it inside this repository’s jj workspace.' })

      return stdout
    }),
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  if (args.includes('--help')) return yield* Console.log(usage)
  const check = args.includes('--check')
  const revset = args[args.indexOf('--revset') + 1]
  const checkout = path.resolve(import.meta.dirname, '..', '..')
  const separator = '\u001e'
  const log = yield* capture([
    'log',
    '--no-graph',
    '--ignore-working-copy',
    '-r',
    `(${args.includes('--revset') && revset !== undefined ? revset : '::@'}) & description(substring:"Whats-New:")`,
    '-T',
    `committer.timestamp().utc().format("%Y-%m-%d") ++ "\\n" ++ description ++ "${separator}"`,
  ])
  const entries = log
    .split(separator)
    .filter(chunk => chunk.trim() !== '')
    .flatMap(chunk => {
      const [date = '', ...rest] = chunk.trimStart().split('\n')
      return WhatsNewDraft.entriesOf({ date, description: rest.join('\n') })
    })
  const plugins = [...new Set(entries.map(entry => entry.plugin))].toSorted()
  const changed: Array<string> = []
  for (const plugin of plugins) {
    const manifest = path.join(checkout, 'plugins', plugin, 'src', 'plugin.ts')
    const version = (yield* fs.exists(manifest)) ? manifestVersion.exec(yield* fs.readFileString(manifest))?.[1] : undefined
    if (version === undefined)
      return yield* new WhatsNewFailed({
        message: `a Whats-New trailer names ${plugin}, which has no plugins/${plugin}/src/plugin.ts declaring its version`,
        hint: 'Name the plugin by its directory under plugins/ (`Whats-New: keep-awake: …`), then land a fix-up revision.',
      })
    const file = path.join(checkout, 'docs', 'catalog', 'changes', `${plugin}.md`)
    const before = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : undefined
    const mine: ReadonlyArray<WhatsNewEntry> = entries.filter(entry => entry.plugin === plugin)
    const after = WhatsNewDraft.apply({ text: before, plugin, version, entries: mine })
    if (after === before) continue
    changed.push(path.relative(checkout, file))
    if (!check) yield* fs.writeFileString(file, after)
  }
  if (changed.length === 0) return yield* Console.log('whats-new: every Whats-New trailer is in its note file')
  if (check)
    return yield* new WhatsNewFailed({
      message: `out of date: ${changed.join(', ')}`,
      hint: 'Run `node tooling/whats-new/main.ts` and land the note files it writes.',
    })
  yield* Console.log(`whats-new: wrote ${changed.join(', ')}`)
})

if (import.meta.main)
  program.pipe(
    Effect.catchTag('WhatsNewFailed', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))),
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  )
