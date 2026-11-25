import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { writeFixtureHome } from '../../../plugins/sessions/test/fixtures.ts'
import { type CliResult, runCliIn, type Scratch, scratch } from './harness.ts'

/**
 * Parity of the commands whose hand-written renderer moved into an exposure `render` spec (P-9). Each baseline under
 * `artifacts/render-parity/` was recorded from the hand-written command before it was deleted
 * (`MAOCODE_RENDER_BASELINE=1`); the generated command that replaced it must print the same text, stdout and stderr in
 * order. Homes, projects, timestamps and thread ids are placeholders.
 */
const cases: ReadonlyArray<{ readonly name: string; readonly args: ReadonlyArray<string> }> = [
  { name: 'models-list', args: ['models', 'list'] },
  { name: 'models-list-provider', args: ['models', 'list', '--provider', 'nobody'] },
  { name: 'agents-list', args: ['agents', 'list'] },
  { name: 'runs-kinds', args: ['runs', 'kinds'] },
  { name: 'skills-list', args: ['skills', 'list'] },
  { name: 'skills-list-query', args: ['skills', 'list', 'parity'] },
  { name: 'memory-search', args: ['memory', 'search', 'parity'] },
  { name: 'memory-search-none', args: ['memory', 'search', 'zzzunmatched'] },
  { name: 'workspaces-list', args: ['workspaces', 'list'] },
  { name: 'sessions-sources', args: ['sessions', 'sources'] },
  { name: 'sessions-index', args: ['sessions', 'index'] },
  { name: 'sessions-search', args: ['sessions', 'search', 'login cookie'] },
  { name: 'sessions-search-none', args: ['sessions', 'search', 'zzzunmatched'] },
  { name: 'sessions-show', args: ['sessions', 'show', 'claude:claude-1', '--limit', '2'] },
  { name: 'sessions-import', args: ['sessions', 'import', 'codex:codex-1'] },
]

const skill = `---
name: parity-skill
description: A skill the render parity test lists.
---

Say hello.
`

describe('generated commands render like the hand-written ones they replaced', () => {
  it.live(
    'every migrated command prints its recorded baseline',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* writeFixtureHome(dirs.home)
        yield* fs.makeDirectory(path.join(dirs.project, '.agents', 'skills', 'parity-skill'), { recursive: true })
        yield* fs.writeFileString(path.join(dirs.project, '.agents', 'skills', 'parity-skill', 'SKILL.md'), skill)
        const mao = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const noted = yield* mao(['memory', 'note', 'parity note for the render test', '--tags', 'render,parity'])
        assert.isTrue(noted.success, noted.output)
        for (const source of ['claude', 'codex', 'opencode', 'pi']) assert.isTrue((yield* mao(['sessions', 'enable', source])).success)

        const capture = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_RENDER_BASELINE')))
        const directory = path.resolve(import.meta.dirname, '..', 'artifacts', 'render-parity')
        yield* fs.makeDirectory(directory, { recursive: true })
        const mismatches: Array<string> = []
        for (const each of cases) {
          const result = yield* mao(each.args)
          const threadId = /as thread (\S+):/u.exec(result.stdout)?.[1]
          const text = [
            `$ mao ${each.args.map(arg => (/\s/u.test(arg) ? `'${arg}'` : arg)).join(' ')}`,
            result.output
              .replaceAll(dirs.home, '<home>')
              .replaceAll(dirs.project, '<project>')
              .replaceAll(threadId ?? '\u0000', '<thread>')
              .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu, '<time>')
              .replace(/n:[0-9a-z-]{6,}/gu, 'n:<note>')
              .replace(/^\d\.\d{3}\t/gmu, '<score>\t'),
            result.failure === undefined ? '' : `[exit ${result.exitCode}] ${result.failure.message}\n`,
          ].join('\n')
          const file = path.join(directory, `${each.name}.txt`)
          if (capture === '1') {
            yield* fs.writeFileString(file, text)
            continue
          }
          const baseline = yield* fs.readFileString(file)
          if (baseline !== text) mismatches.push(`${each.name}\n--- baseline\n${baseline}\n--- now\n${text}`)
        }
        assert.deepStrictEqual(mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About twenty in-process boots of the full CLI profile, each opening the fixture home's SQLite file.
    60_000,
  )
})

/**
 * The second wave (2026-11-24): the single-call commands the exposure naming fields (`cli.path`, `aliases`, `flags`,
 * `positional`) let the generator spell exactly as before. Each scenario drives real state through the commands that
 * stay hand-written (`-p`, `chat`, `wake`, `threads new`) and records every retired command, failures included.
 */
const recordedIds = [
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu,
  /\b(?:trg|fire|env|cp|ckp|scan|rpt|report)_[0-9A-Za-z_-]+/gu,
  /\bn:[0-9a-z-]{6,}/gu,
]

/**
 * A run's activity journal follows commit time, and a review decision that lands late commits after the turn's close,
 * so the same turn can record `step:3:review` before or after `step:3:close`. Sort the entries by name: the baseline
 * checks what the command prints, not how the scheduler interleaved two independent activities.
 */
const sortActivities = (text: string) =>
  text.replace(/("activities": \[\n)([\s\S]*?)(\n(\s*)\])/u, (_whole, head: string, body: string, tail: string) => {
    const entries = body.split(/,(?=\n\s*\{)/u)
    return `${head}${[...entries].sort((left, right) => left.trim().localeCompare(right.trim())).join(',')}${tail}`
  })

const normalize = (text: string, dirs: Scratch) =>
  sortActivities(
    recordedIds
      .reduce((current, pattern) => current.replace(pattern, match => `<${match.includes('_') ? match.split('_')[0] : 'id'}>`), text)
      .replaceAll(dirs.root, '<root>')
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/gu, '<time>')
      .replace(/fingerprint [0-9a-f]{8,}/gu, 'fingerprint <hash>')
      .replace(/\b1\d{12}\b/gu, '<ms>'),
  )

/** Records (`MAOCODE_RENDER_BASELINE=1`) or compares one command's transcript; mismatches are collected, not thrown. */
const parityRecorder = (dirs: Scratch, env: Readonly<Record<string, string>> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const capture = Option.getOrUndefined(yield* Config.option(Config.String('MAOCODE_RENDER_BASELINE')))
    const directory = path.resolve(import.meta.dirname, '..', 'artifacts', 'render-parity')
    yield* fs.makeDirectory(directory, { recursive: true })
    const mismatches: Array<string> = []
    const check = (name: string, args: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}) =>
      Effect.gen(function* () {
        const result: CliResult = yield* runCliIn({ home: dirs.home, project: dirs.project, args, env: { ...env, ...extra } })
        // `--yes` is the generated command's confirmation, not part of what it prints: a baseline recorded from a
        // hand-written command that never asked reads the same.
        const shown = args.filter(arg => arg !== '--yes')
        const text = normalize(
          [
            `$ mao ${shown.map(arg => (/\s/u.test(arg) ? `'${arg}'` : arg)).join(' ')}`,
            result.output,
            result.failure === undefined ? '' : `[exit ${result.exitCode}] ${result.failure.message}\n`,
          ].join('\n'),
          dirs,
        )
        const file = path.join(directory, `${name}.txt`)
        // `1` records every case (from the hand-written commands, before deleting them); a list of names records those.
        if (capture === '1' || (capture ?? '').split(',').includes(name)) yield* fs.writeFileString(file, text)
        else {
          const baseline = yield* fs.readFileString(file)
          if (baseline !== text) mismatches.push(`${name}\n--- baseline\n${baseline}\n--- now\n${text}`)
        }
        return result
      })
    return { check, mismatches }
  })

const mao = (dirs: Scratch, args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
  runCliIn({ home: dirs.home, project: dirs.project, args, env })

const firstId = (text: string) => /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u.exec(text)?.[0] ?? '<none>'

/** Read a file, then edit it: a turn that parks on the edit's approval unless `--yes`. */
const editScript = JSON.stringify([
  { text: ['Reading.'], toolCalls: [{ name: 'fs_read', params: { path: 'notes.txt' } }] },
  { toolCalls: [{ name: 'fs_edit', params: { path: 'notes.txt', edits: [{ old: 'hello', new: 'goodbye' }] } }] },
  { text: ['Done.'] },
])

describe('the second wave of retired commands prints what the hand-written ones printed', () => {
  it.live(
    'threads, runs, checkpoints, agents, trust, code, mcp, watchtower and workspaces',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello world\n')
        yield* dirs.write('readme.txt', 'plain text\n')
        const script = dirs.file('turns.json')
        yield* dirs.writeFile(script, editScript)
        const env = { MAOCODE_SCRIPTED_MODEL: script }
        const parity = yield* parityRecorder(dirs, env)
        const check = parity.check
        // `processes list` and `ps` below start this home's supervisor: stop it before the temporary home goes away.
        yield* Effect.addFinalizer(() => Effect.ignore(mao(dirs, ['ops', 'run', 'processes.shutdown', '{"confirm":true}'])))

        yield* check('threads-list-empty', ['threads', 'list'])
        const created = yield* mao(dirs, ['threads', 'new', 'parity thread'])
        const thread = created.stdout.split('\n')[0] ?? ''
        yield* check('threads-rename', ['threads', 'rename', thread, 'renamed parity thread'])
        yield* check('threads-search', ['threads', 'search', 'turn'])
        yield* check('threads-search-none', ['threads', 'search', 'zzzunmatched'])
        yield* check('threads-fork', ['threads', 'fork', thread])
        yield* check('threads-export', ['threads', 'export', thread])
        yield* check('threads-archive', ['threads', 'archive', thread])
        yield* check('threads-list', ['threads', 'list'])
        yield* check('threads-list-all', ['threads', 'list', '--all', '--limit', '1'])
        yield* check('threads-unarchive-env', ['threads', 'unarchive'], { MAO_THREAD_ID: thread })
        yield* check('threads-archive-missing', ['threads', 'archive', 'no-such-thread'])

        const done = yield* mao(dirs, ['chat', 'new', 'rename hello', '--yes', '--json'], env)
        assert.isTrue(done.success, done.output)
        const turn = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ threadId: Schema.String, runId: Schema.String })))(done.stdout)
        yield* dirs.write('notes.txt', 'hello world\n')
        const parked = yield* mao(dirs, ['chat', 'new', 'rename hello again'], env)
        assert.isFalse(parked.success, parked.output)
        const runs = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Array(Schema.Struct({ runId: Schema.String, state: Schema.String, threadId: Schema.NullOr(Schema.String) }))),
        )((yield* mao(dirs, ['runs', 'list', '--json'])).stdout)
        const waitingRun = runs.find(run => run.state === 'waitingApproval')
        const waiting = waitingRun?.runId ?? '<none>'

        // Not parity: `runs list` switched to the `runs.list` Table every channel draws (recorded after the switch).
        yield* check('runs-list', ['runs', 'list'])
        yield* check('runs-list-waiting', ['runs', 'list', '--state', 'waitingApproval', '--thread', waitingRun?.threadId ?? '<none>'])
        yield* check('runs-list-none', ['runs', 'list', '--kind', 'nope'])
        yield* check('runs-show', ['runs', 'show', turn.runId])
        yield* check('runs-show-env', ['runs', 'show'], { MAO_RUN_ID: turn.runId })
        yield* check('runs-pause', ['runs', 'pause', waiting])
        yield* check('runs-reject', ['runs', 'reject', waiting, '--reason', 'not now'])
        yield* check('runs-approve-answered', ['runs', 'approve', waiting])
        yield* check('runs-retry', ['runs', 'retry', waiting])
        yield* check('runs-cancel', ['runs', 'cancel', waiting])
        yield* check('runs-resume-cancelled', ['runs', 'resume', waiting])
        yield* check('runs-show-missing', ['runs', 'show', 'no-such-run'])

        const listed = yield* mao(dirs, ['checkpoints', 'list', turn.threadId, '--json'])
        const checkpoint = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Struct({ id: Schema.String }))))(listed.stdout)[0]?.id ?? '<none>'
        yield* check('checkpoints-list', ['checkpoints', 'list', turn.threadId])
        yield* check('checkpoints-list-env', ['checkpoints', 'list'], { MAO_THREAD_ID: thread })
        yield* check('checkpoints-diff', ['checkpoints', 'diff', checkpoint])

        yield* check('agents-show', ['agents', 'show', 'default'])
        yield* check('agents-show-missing', ['agents', 'show', 'nobody'])
        yield* check('trust-status', ['trust', 'status'])
        yield* check('code-diagnostics', ['code', 'diagnostics', 'readme.txt'])
        yield* check('mcp-list', ['mcp', 'list'])
        yield* check('mcp-refresh', ['mcp', 'refresh'])
        yield* check('watchtower-diff', ['watchtower', 'diff'])
        yield* check('workspaces-path-missing', ['workspaces', 'path', turn.threadId])
        yield* check('workspaces-status-missing', ['workspaces', 'status', turn.threadId])
        yield* check('processes-list', ['processes', 'list'])
        yield* check('ps', ['ps'])
        yield* check('processes-stop-missing', ['processes', 'stop', 'nothing'])
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // About forty in-process boots of the full CLI profile and two scripted turns.
    120_000,
  )

  it.live(
    'triggers, reviews and envelopes',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const script = dirs.file('turns.json')
        yield* dirs.writeFile(
          script,
          JSON.stringify([
            { toolCalls: [{ name: 'fs_write', params: { path: 'greeting.txt', content: 'hello\nworld\n' } }] },
            { text: ['Added greeting.txt.'] },
          ]),
        )
        yield* dirs.writeFile(
          `${dirs.home}/config.json`,
          JSON.stringify({ approvals: { mode: 'auto-edit' }, plugins: { builtin: { reviews: { config: { mode: 'human' } } } } }),
        )
        const env = { MAOCODE_SCRIPTED_MODEL: script }
        const parity = yield* parityRecorder(dirs, env)
        const check = parity.check

        yield* check('triggers-list-empty', ['triggers', 'list'])
        yield* check('triggers-sources', ['triggers', 'sources'])
        const thread = (yield* mao(dirs, ['threads', 'new', 'deploy watch'], env)).stdout.split('\n')[0] ?? ''
        const timer = yield* mao(dirs, ['wake', thread, 'on', 'timer', '30m', '--message', 'Check the deploy.'], env)
        const trigger = /^(trg_\S+)\t/mu.exec(timer.stdout)?.[1] ?? '<none>'
        yield* check('triggers-list', ['triggers', 'list'])
        yield* check('triggers-list-thread', ['triggers', 'list', '--thread', thread, '--enabled'])
        yield* check('triggers-show', ['triggers', 'show', trigger])
        yield* check('triggers-disable', ['triggers', 'disable', trigger])
        yield* check('triggers-enable', ['triggers', 'enable', trigger])
        yield* check('triggers-fire-dry', ['triggers', 'fire', trigger, '--dry-run', '--data', '{"ref":"main"}'])
        yield* check('triggers-history', ['triggers', 'history', trigger])
        yield* check('triggers-history-all', ['triggers', 'history', '--limit', '5'])
        yield* check('triggers-show-missing', ['triggers', 'show', 'trg_missing'])

        const turn = yield* mao(dirs, ['-p', 'add a greeting file', '--output-format', 'json'], env)
        assert.include(turn.stdout, 'error_waiting_review')
        const review = /^(\S+-r1)\tpending/mu.exec((yield* mao(dirs, ['review', 'list'], env)).stdout)?.[1] ?? '<none>'
        const reviewThread = firstId((yield* mao(dirs, ['review', 'list'], env)).stdout.split('\t').slice(-1)[0] ?? '')
        yield* check('review-show', ['review', 'show', review])
        yield* mao(dirs, ['review', 'comment', review, 'greeting.txt:1', 'Capitalize it'], env)
        yield* check('review-show-commented', ['review', 'show', review])
        yield* check('review-changes', ['review', 'changes', review, '--text', 'Use title case.'])
        const second = /^(\S+-r2)\tpending/mu.exec((yield* mao(dirs, ['review', 'list'], env)).stdout)?.[1] ?? '<none>'
        yield* check('review-accept', ['review', 'accept', second])
        yield* check('review-show-accepted', ['review', 'show', second])
        yield* check('review-reject-decided', ['review', 'reject', second, '--reason', 'too late'])
        yield* check('review-show-missing', ['review', 'show', 'no-such-review'])

        const envelope = yield* mao(dirs, ['envelopes', 'create', '--thread', reviewThread, '--op', 'fs.write', '--path', 'src/**', '--max-calls', '3'], env)
        const envelopeId = envelope.stdout.split('\t')[0] ?? '<none>'
        yield* check('envelopes-show', ['envelopes', 'show', envelopeId])
        yield* check('envelopes-revoke', ['envelopes', 'revoke', envelopeId])
        yield* check('envelopes-show-revoked', ['envelopes', 'show', envelopeId])
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Some twenty-five in-process boots of the full CLI profile and two scripted gated turns.
    120_000,
  )

  it.live(
    'third wave: trust revoke and mcp remove print the same once confirmed, and refuse without --yes',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const dirs = yield* scratch
        yield* fs.makeDirectory(`${dirs.project}/.maocode`, { recursive: true })
        yield* dirs.write('.maocode/config.json', '{}')
        const parity = yield* parityRecorder(dirs)
        const check = parity.check

        const granted = yield* mao(dirs, ['trust', '--yes'])
        assert.isTrue(granted.success, granted.output)
        // New with the generated command (destructive): nobody can be asked here, so it refuses and nothing changes.
        yield* check('trust-revoke-unconfirmed', ['trust', 'revoke'])
        yield* check('trust-revoke', ['trust', 'revoke', '--yes'])
        yield* check('trust-revoke-untrusted', ['trust', 'revoke', '--yes'])
        yield* check('trust-revoke-default', ['trust', 'revoke', '--yes'], { MAOCODE_TRUST_ALL: '1' })

        // Port 9 (discard) refuses connections on loopback, so the add fails to connect at once and is still stored.
        const added = yield* mao(dirs, ['mcp', 'add', 'offline', '--url', 'http://127.0.0.1:9/mcp'])
        assert.isTrue(added.success, added.output)
        yield* check('mcp-remove-unconfirmed', ['mcp', 'remove', 'offline'])
        yield* check('mcp-remove', ['mcp', 'remove', 'offline', '--yes'])
        yield* check('mcp-remove-missing', ['mcp', 'remove', 'offline', '--yes'])
        assert.deepStrictEqual(parity.mismatches, [])
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Some ten in-process boots of the core CLI profile.
    30_000,
  )
})
