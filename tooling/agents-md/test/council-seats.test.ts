import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

const jqOnPath = await Effect.runPromise(
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make('bash', ['-c', 'command -v jq'], { stdin: 'ignore' }))

    return (yield* handle.exitCode) === 0
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
)

interface SeatAccount {
  readonly id: string
  readonly profileDir: string
  readonly labels?: ReadonlyArray<string>
  readonly remainingPercent: number
  readonly exhausted?: boolean
  readonly models: ReadonlyArray<string>
}

const stubs = {
  notre: `#!/usr/bin/env bash
case "$1 $2" in
  "accounts list") cat "$FIXTURE/accounts.json" ;;
  "accounts models") cat "$FIXTURE/models-$4.json" ;;
  *) exit 2 ;;
esac`,
  codex: '#!/usr/bin/env bash\nprintf %s "$CODEX_HOME" > "$FIXTURE/codex-home"\necho astra answer',
  claude: '#!/usr/bin/env bash\ncat > /dev/null\necho opus answer',
  opencode: '#!/usr/bin/env bash\n: > "$FIXTURE/opencode-ran"\necho flash answer',
}

/** The bash block of ask-council's "Without subagents" section, run as written with stub CLIs and fixture accounts. */
const runCouncil = (accounts: (home: string) => ReadonlyArray<SeatAccount>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const skill = yield* fs.readFileString(path.resolve(import.meta.dirname, '../../../.agents/skills/ask-council/SKILL.md'))
    const section = skill.slice(skill.indexOf('## Without subagents'))
    const script = section.slice(section.indexOf('```bash\n') + '```bash\n'.length, section.indexOf('\n```', section.indexOf('```bash')))
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'council-seats-' })
    const home = path.join(dir, 'home')
    const bin = path.join(dir, 'bin')
    yield* fs.makeDirectory(bin, { recursive: true })
    yield* fs.makeDirectory(home, { recursive: true })
    for (const [name, body] of Object.entries(stubs)) {
      yield* fs.writeFileString(path.join(bin, name), body)
      yield* fs.chmod(path.join(bin, name), 0o755)
    }
    const listed = accounts(home)
    const views = listed.map(account => ({
      account: { id: account.id, kind: 'codex', enabled: true, host: 'local', profileDir: account.profileDir, labels: account.labels ?? [] },
      auth: { state: 'authenticated' },
      quota: { exhausted: account.exhausted ?? false, remainingPercent: account.remainingPercent },
    }))
    yield* fs.writeFileString(path.join(dir, 'accounts.json'), JSON.stringify(views))
    for (const account of listed)
      yield* fs.writeFileString(path.join(dir, `models-${account.id}.json`), JSON.stringify(account.models.map(id => ({ id, agent: 'codex' }))))
    yield* fs.writeFileString(path.join(dir, 'prompt.txt'), 'Answer from knowledge only.')
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make('bash', ['-c', script], {
        cwd: dir,
        stdin: 'ignore',
        extendEnv: false,
        env: { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: home, FIXTURE: dir },
      }),
    )
    const [code, stderr] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stderr))], { concurrency: 'unbounded' })
    const read = (name: string) =>
      Effect.flatMap(fs.exists(path.join(dir, name)), found => (found ? fs.readFileString(path.join(dir, name)) : Effect.succeed(null)))
    const [codexHome, astra, opus, flash, opencodeRan] = yield* Effect.all([
      read('codex-home'),
      read('astra.out'),
      read('opus.out'),
      read('flash.out'),
      fs.exists(path.join(dir, 'opencode-ran')),
    ])

    return { code: Number(code), stderr, codexHome, astra, opus, flash, opencodeRan }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe.skipIf(!jqOnPath)('ask-council seats through the official CLIs', () => {
  it.effect('the Astra seat takes the account labelled council first, never ~/.codex', () =>
    Effect.gen(function* () {
      const ran = yield* runCouncil(home => [
        { id: 'personal', profileDir: `${home}/.codex`, remainingPercent: 100, models: ['gpt-6.3-astra'] },
        { id: 'everyday', profileDir: '/profiles/everyday', remainingPercent: 90, models: ['gpt-6.3-astra'] },
        { id: 'council-seat', profileDir: '/profiles/council-seat', labels: ['council'], remainingPercent: 20, models: ['gpt-6.3-astra'] },
      ])
      assert.strictEqual(ran.code, 0, ran.stderr)
      assert.strictEqual(ran.codexHome, '/profiles/council-seat')
    }),
  )

  it.effect('without a council account listing Astra, any signed-in account with quota whose catalog lists it fills the seat', () =>
    Effect.gen(function* () {
      const ran = yield* runCouncil(() => [
        { id: 'council-seat', profileDir: '/profiles/council-seat', labels: ['council'], remainingPercent: 80, models: ['gpt-6.2-sol'] },
        { id: 'spent', profileDir: '/profiles/spent', remainingPercent: 0, exhausted: true, models: ['gpt-6.3-astra'] },
        { id: 'everyday', profileDir: '/profiles/everyday', remainingPercent: 30, models: ['gpt-6.3-astra'] },
      ])
      assert.strictEqual(ran.code, 0, ran.stderr)
      assert.strictEqual(ran.codexHome, '/profiles/everyday')
    }),
  )

  it.effect('with no account for Astra the council still runs Opus, and the Astra and Flash answers name the missing seats', () =>
    Effect.gen(function* () {
      const ran = yield* runCouncil(home => [
        { id: 'personal', profileDir: `${home}/.codex`, remainingPercent: 100, models: ['gpt-6.3-astra'] },
        { id: 'spent', profileDir: '/profiles/spent', remainingPercent: 0, exhausted: true, models: ['gpt-6.3-astra'] },
      ])
      assert.strictEqual(ran.code, 0, ran.stderr)
      assert.strictEqual(ran.codexHome, null, 'codex never ran')
      assert.strictEqual(ran.opus?.trim(), 'opus answer')
      assert.match(ran.flash ?? '', /^Flash seat unavailable/)
      assert.isFalse(ran.opencodeRan, 'the OpenCode CLI never ran')
      assert.match(ran.astra ?? '', /no signed-in account with quota lists gpt-6\.3-astra/)
    }),
  )
})

/**
 * `ask-clean.sh` run as written, with a stub `opencode` (`OPENCODE_BIN`) that records what it was started with: its
 * environment, arguments and working folder, then exits with `exitCode`. The caller passes an invented secret and its own
 * XDG folder, which the script must not hand on.
 */
const runAskClean = (args: ReadonlyArray<string>, exitCode = 7) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const askClean = path.resolve(import.meta.dirname, '../../../packs/notrecode-skills/skills/ask-council/ask-clean.sh')
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'ask-clean-test-' })
    const record = path.join(dir, 'opencode-call')
    const stub = path.join(dir, 'opencode-stub')
    const fields = ['HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'CALLER_SECRET', 'OPENCODE_CONFIG_CONTENT']
    yield* fs.writeFileString(
      stub,
      [
        '#!/bin/sh',
        `{ echo "pwd=$(pwd)"; echo "args=$*"; ${fields.map(name => `echo "${name}=$${name}"`).join('; ')}; } > '${record}'`,
        `exit ${String(exitCode)}`,
      ].join('\n') + '\n',
    )
    yield* fs.chmod(stub, 0o755)
    const prompt = path.join(dir, 'prompt.txt')
    yield* fs.writeFileString(prompt, 'Answer from knowledge only.\n')
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make('sh', [askClean, ...args.map(arg => (arg === '<prompt>' ? prompt : arg))], {
        cwd: dir,
        stdin: 'ignore',
        extendEnv: false,
        env: {
          PATH: process.env.PATH ?? '',
          OPENCODE_BIN: stub,
          CALLER_SECRET: 'invented-caller-value',
          XDG_CONFIG_HOME: '/caller/config',
        },
      }),
    )
    const [code, stderr] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stderr))], { concurrency: 'unbounded' })
    const text = (yield* fs.exists(record)) ? yield* fs.readFileString(record) : ''
    const field = (name: string) =>
      text
        .split('\n')
        .find(line => line.startsWith(`${name}=`))
        ?.slice(name.length + 1) ?? null

    return { code: Number(code), stderr, field }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

describe('ask-clean.sh runs OpenCode with no caller state', () => {
  it.effect('HOME and the four XDG folders lie inside one scratch folder that is gone afterwards', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const ran = yield* runAskClean(['cellar-test/none-1', '<prompt>'])
      const home = ran.field('HOME') ?? ''
      const root = path.dirname(home)
      assert.notStrictEqual(root, path.parse(root).root, 'the scratch folder is not the file system root')
      for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME'])
        assert.strictEqual(path.dirname(ran.field(name) ?? ''), root, `${name} lies in the scratch folder`)
      assert.strictEqual(ran.field('pwd'), path.join(root, 'work'), 'the working folder is the neutral one inside the scratch folder')
      assert.isFalse(yield* fs.exists(root), 'the scratch folder is removed when the script ends')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('a variable set by the caller does not reach OpenCode, and the caller XDG folder neither', () =>
    Effect.gen(function* () {
      const ran = yield* runAskClean(['cellar-test/none-1', '<prompt>'])
      assert.strictEqual(ran.field('CALLER_SECRET'), '', 'the invented caller variable is not passed on')
      assert.notStrictEqual(ran.field('XDG_CONFIG_HOME'), '/caller/config', 'the caller XDG folder is not passed on')
    }),
  )

  it.effect('OPENCODE_CONFIG_CONTENT denies every tool and OpenCode runs standalone with the question', () =>
    Effect.gen(function* () {
      const ran = yield* runAskClean(['cellar-test/none-1', '<prompt>'])
      assert.include(ran.field('OPENCODE_CONFIG_CONTENT') ?? '', '"permission":"deny"')
      assert.match(ran.field('args') ?? '', /^--standalone run /)
      assert.include(ran.field('args') ?? '', '-m cellar-test/none-1')
      assert.include(ran.field('args') ?? '', 'Answer from knowledge only.')
    }),
  )

  it.effect('the exit code of OpenCode is the exit code of the script', () =>
    Effect.gen(function* () {
      const ran = yield* runAskClean(['cellar-test/none-1', '<prompt>'], 7)
      assert.strictEqual(ran.code, 7, ran.stderr)
    }),
  )

  it.effect('a missing argument exits 2 with the usage line', () =>
    Effect.gen(function* () {
      const ran = yield* runAskClean(['cellar-test/none-1'])
      assert.strictEqual(ran.code, 2)
      assert.include(ran.stderr, 'usage: ask-clean.sh <provider/model> <prompt-file> [extra-config.json]')
    }),
  )
})

describe('the skills never run opencode run in a bash block', () => {
  it.effect('no SKILL.md under packs/notrecode-skills/skills has a bash line that runs opencode run', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const skills = path.resolve(import.meta.dirname, '../../../packs/notrecode-skills/skills')
      const files = (yield* fs.readDirectory(skills, { recursive: true })).filter(entry => entry.endsWith('SKILL.md'))
      assert.isAbove(files.length, 5, 'the walk found the skills')
      const offenders: Array<string> = []
      for (const file of files) {
        const text = yield* fs.readFileString(path.join(skills, file))
        for (const block of text.matchAll(/```bash\n([\s\S]*?)```/g)) if (/\bopencode\s+run\b/.test(block[1] ?? '')) offenders.push(file)
      }
      assert.deepStrictEqual(offenders, [])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
