import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Ref } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { PortableCommands } from '../src/portable-commands.ts'

const { cmdCommandLine, findWindowsExecutable, portable: portableCommands, resolveWindowsShell, shellInvocation } = PortableCommands

/** A directory tree of empty files, made under a scoped temporary directory: what a `PATH` entry holds. */
const tree = (files: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-portable-commands-' })
    for (const file of files) {
      yield* fs.makeDirectory(path.join(root, path.dirname(file)), { recursive: true })
      yield* fs.writeFileString(path.join(root, file), '')
    }

    return root
  })

/** Decodes PowerShell's `-EncodedCommand` (UTF-16LE in base64) back to the script. */
const decodePowerShell = (encoded: string) => {
  const binary = atob(encoded)
  let script = ''
  for (let index = 0; index < binary.length; index += 2) script += String.fromCharCode(binary.charCodeAt(index) | (binary.charCodeAt(index + 1) << 8))
  return script
}

/** A spawner that records each command it is handed and starts nothing. */
const recording = Effect.gen(function* () {
  const seen = yield* Ref.make<ReadonlyArray<ChildProcess.StandardCommand>>([])

  const spawner = ChildProcessSpawner.make(command =>
    Effect.andThen(
      Ref.update(seen, all => (command._tag === 'StandardCommand' ? [...all, command] : all)),
      Effect.die('recorded, not spawned'),
    ),
  )
  return { seen, spawner }
})

describe('portable commands on Windows', () => {
  it('escapes every cmd.exe metacharacter so each argument reaches the script as one word', () => {
    assert.strictEqual(cmdCommandLine('C:\\tools\\echo.cmd', ['plain']), 'C:\\tools\\echo.cmd ^"plain^"')
    assert.strictEqual(cmdCommandLine('C:\\Program Files\\x.cmd', ['a b']), 'C:\\Program^ Files\\x.cmd ^"a^ b^"')
    assert.strictEqual(cmdCommandLine('C:\\x.cmd', ['x&y|z', '100%', '"q"']), 'C:\\x.cmd ^"x^&y^|z^" ^"100^%^" ^"\\^"q\\^"^"')
    // A shim under node_modules/.bin re-reads `%*`, so its metacharacters are escaped twice.
    assert.strictEqual(cmdCommandLine('C:\\p\\node_modules\\.bin\\tsc.cmd', ['a&b']), 'C:\\p\\node_modules\\.bin\\tsc.cmd ^^^"a^^^&b^^^"')
  })

  it.layer(NodeServices.layer)(it => {
    it.effect('finds a bare name the way cmd.exe does: PATH order, then PATHEXT order', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* tree(['first/tool.cmd', 'second/tool.exe', 'second/other.bat', 'project/bin/local.cmd'])
          const find = findWindowsExecutable({ fs, path })
          const env = { Path: `${path.join(root, 'first')};${path.join(root, 'second')}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' }
          assert.deepStrictEqual(yield* find({ command: 'tool', env }), Option.some(path.join(root, 'first', 'tool.cmd')))
          assert.deepStrictEqual(yield* find({ command: 'other', env }), Option.some(path.join(root, 'second', 'other.bat')))
          // A name typed with a PATHEXT extension is only that file.
          assert.deepStrictEqual(yield* find({ command: 'tool.exe', env }), Option.some(path.join(root, 'second', 'tool.exe')))
          assert.deepStrictEqual(yield* find({ command: 'missing', env }), Option.none())
          // A directory part resolves against the working directory, never PATH.
          assert.deepStrictEqual(
            yield* find({ command: 'bin/local', env, cwd: path.join(root, 'project') }),
            Option.some(path.join(root, 'project', 'bin', 'local.cmd')),
          )
        }),
      ),
    )

    it.effect('picks NOTRECODE_SHELL, then the bash beside git.exe, then cmd.exe; never WSL', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* tree(['Git/cmd/git.exe', 'Git/bin/bash.exe', 'Windows/System32/bash.exe', 'Windows/System32/cmd.exe'])
          const resolve = resolveWindowsShell({ fs, path })
          const systemRoot = path.join(root, 'Windows')
          const comspec = path.join(systemRoot, 'System32', 'cmd.exe')
          const base = { SystemRoot: systemRoot, ComSpec: comspec, PATHEXT: '.EXE;.CMD' }
          assert.deepStrictEqual(yield* resolve({ ...base, NOTRECODE_SHELL: 'C:\\tools\\pwsh.exe', PATH: root }), {
            kind: 'powershell',
            path: 'C:\\tools\\pwsh.exe',
          })
          // WSL's bash sits in System32 and is on PATH first: only Git for Windows' launcher counts.
          assert.deepStrictEqual(yield* resolve({ ...base, PATH: `${path.join(systemRoot, 'System32')};${path.join(root, 'Git', 'cmd')}` }), {
            kind: 'posix',
            path: path.join(root, 'Git', 'bin', 'bash.exe'),
          })
          assert.deepStrictEqual(yield* resolve({ ...base, PATH: path.join(systemRoot, 'System32') }), { kind: 'cmd', path: comspec })
        }),
      ),
    )

    it('hands PowerShell the script encoded, with a native exit code kept', () => {
      const words = shellInvocation({ kind: 'powershell', path: 'pwsh.exe' }, 'Write-Output "a b"; exit 3')
      assert.strictEqual(words.command, 'pwsh.exe')
      assert.deepStrictEqual(words.args.slice(0, 6), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'])
      assert.isTrue(decodePowerShell(words.args[6] ?? '').startsWith('Write-Output "a b"; exit 3\n'))
      assert.deepStrictEqual(shellInvocation({ kind: 'posix', path: 'bash.exe' }, 'echo $HOME'), { command: 'bash.exe', args: ['-c', 'echo $HOME'] })
    })

    it.effect('runs an npm or pnpm shim as Node on its script, so no argument goes through cmd.exe', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* tree(['npm/node_modules/@acme/cli/bin/cli.js', 'pnpm/.bin/tool.CMD', 'pnpm/tool/bin/tool', 'node/node.exe'])
          // npm's cmd-shim, as `npm install -g` writes it.
          yield* fs.writeFileString(
            path.join(root, 'npm', 'acme.cmd'),
            '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@acme\\cli\\bin\\cli.js" %*\r\n',
          )
          // pnpm's, which also sets NODE_PATH.
          yield* fs.writeFileString(
            path.join(root, 'pnpm', '.bin', 'tool.CMD'),
            '@SETLOCAL\r\n@IF NOT DEFINED NODE_PATH (\r\n  @SET "NODE_PATH=C:\\store\\node_modules"\r\n) ELSE (\r\n  @SET "NODE_PATH=C:\\store\\node_modules;%NODE_PATH%"\r\n)\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\tool\\bin\\tool" %*\r\n) ELSE (\r\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\r\n  node  "%~dp0\\..\\tool\\bin\\tool" %*\r\n)\r\n',
          )
          const { seen, spawner } = yield* recording
          const inherited = { Path: [path.join(root, 'npm'), path.join(root, 'pnpm', '.bin'), path.join(root, 'node')].join(';'), PATHEXT: '.EXE;.CMD' }
          const portable = portableCommands({ spawner, platform: 'win32', fs, path, inherited: Effect.succeed(inherited) })
          const spawn = (command: ChildProcess.StandardCommand) => Effect.exit(Effect.scoped(portable.spawn(command)))
          yield* spawn(ChildProcess.make('acme', ['--append-system-prompt', 'line one\nline two']))
          yield* spawn(ChildProcess.make('tool', ['a&b']))
          const [npm, pnpm] = yield* Ref.get(seen)
          assert.strictEqual(npm?.command, path.join(root, 'node', 'node.exe'))
          assert.deepStrictEqual(npm?.args, [
            path.join(root, 'npm', 'node_modules', '@acme', 'cli', 'bin', 'cli.js'),
            '--append-system-prompt',
            'line one\nline two',
          ])
          assert.isUndefined(npm?.options.shell)
          assert.strictEqual(pnpm?.command, path.join(root, 'node', 'node.exe'))
          assert.deepStrictEqual(pnpm?.args, [path.join(root, 'pnpm', 'tool', 'bin', 'tool'), 'a&b'])
          assert.strictEqual(pnpm?.options.env?.['NODE_PATH'], 'C:\\store\\node_modules')
        }),
      ),
    )

    it('reads the interpreter a #! line names', () => {
      assert.deepStrictEqual(PortableCommands.shebangOf('#!/usr/bin/env node\nconsole.log(1)'), { program: 'node', args: [] })
      assert.deepStrictEqual(PortableCommands.shebangOf('#!/bin/sh\nexit 0'), { program: 'sh', args: [] })
      assert.deepStrictEqual(PortableCommands.shebangOf('#!/usr/bin/env -S node --no-warnings\n'), { program: 'node', args: ['--no-warnings'] })
      assert.deepStrictEqual(PortableCommands.shebangOf('#!/usr/bin/python3 -u\r\n'), { program: 'python3', args: ['-u'] })
      assert.isUndefined(PortableCommands.shebangOf('echo no shebang'))
    })

    it.effect('runs a #! script found first on PATH through its interpreter, never a same-named .exe further down', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* tree(['real/claude.exe', 'node/node.exe', 'Git/cmd/git.exe', 'Git/bin/bash.exe'])
          yield* fs.makeDirectory(path.join(root, 'fake'))
          yield* fs.writeFileString(path.join(root, 'fake', 'claude'), '#!/usr/bin/env node\nconsole.log("fake")\n')
          yield* fs.writeFileString(path.join(root, 'fake', 'gh'), '#!/bin/sh\necho fake gh\n')
          yield* fs.writeFileString(path.join(root, 'fake', 'notes'), 'plain text, no interpreter\n')
          const { seen, spawner } = yield* recording
          const inherited = { Path: ['fake', 'real', 'node', 'Git/cmd'].map(each => path.join(root, each)).join(';'), PATHEXT: '.EXE;.CMD' }
          const portable = portableCommands({ spawner, platform: 'win32', fs, path, inherited: Effect.succeed(inherited) })
          const spawn = (command: ChildProcess.StandardCommand) => Effect.exit(Effect.scoped(portable.spawn(command)))
          yield* spawn(ChildProcess.make('claude', ['-p']))
          yield* spawn(ChildProcess.make('gh', ['pr', 'view']))
          yield* spawn(ChildProcess.make('notes', []))
          const [claude, gh, notes] = yield* Ref.get(seen)
          assert.strictEqual(claude?.command, path.join(root, 'node', 'node.exe'))
          assert.deepStrictEqual(claude?.args, [path.join(root, 'fake', 'claude'), '-p'])
          assert.strictEqual(gh?.command, path.join(root, 'Git', 'bin', 'bash.exe'))
          assert.deepStrictEqual(gh?.args, [path.join(root, 'fake', 'gh'), 'pr', 'view'])
          // No interpreter: the script itself, which fails to start, rather than anything else answering for it.
          assert.strictEqual(notes?.command, path.join(root, 'fake', 'notes'))
        }),
      ),
    )

    it.effect('is the platform spawner itself off Windows', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const { spawner } = yield* recording
        assert.strictEqual(portableCommands({ spawner, platform: 'linux', fs, path, inherited: Effect.succeed({}) }), spawner)
        assert.strictEqual(portableCommands({ spawner, platform: 'darwin', fs, path, inherited: Effect.succeed({}) }), spawner)
      }),
    )

    it.effect('rewrites a .cmd shim, shell: true, a detached child and a cased PATH before spawning on Windows', () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const root = yield* tree(['npm/npm.cmd', 'Git/cmd/git.exe', 'Git/bin/bash.exe'])
          const { seen, spawner } = yield* recording
          const inherited = {
            Path: `${path.join(root, 'npm')};${path.join(root, 'Git', 'cmd')}`,
            PATHEXT: '.EXE;.CMD',
            ComSpec: 'C:\\Windows\\System32\\cmd.exe',
            SystemRoot: 'C:\\Windows',
          }
          const portable = portableCommands({ spawner, platform: 'win32', fs, path, inherited: Effect.succeed(inherited) })
          const spawn = (command: ChildProcess.StandardCommand) => Effect.exit(Effect.scoped(portable.spawn(command)))
          yield* spawn(ChildProcess.make('npm', ['install', 'a b']))
          yield* spawn(ChildProcess.make('echo "$HOME" | head -c 3', { shell: true }))
          yield* spawn(ChildProcess.make('node.exe', ['-v'], { detached: true }))
          yield* spawn(ChildProcess.make('node.exe', ['-v'], { env: { PATH: 'C:\\only' } }))
          yield* spawn(ChildProcess.make('node.exe', ['-v'], { env: { FOO: '1' }, extendEnv: false }))
          yield* spawn(ChildProcess.make('pnpm dev', { shell: true, detached: true }))
          yield* spawn(ChildProcess.make('/bin/sh', ['-c', 'vi "$1"', 'edit', 'draft.md']))
          const [npm, shell, detached, cased, bare, session, editor] = yield* Ref.get(seen)
          assert.strictEqual(npm?.command, `${cmdCommandLine(path.join(root, 'npm', 'npm.cmd'), ['install', 'a b'])}`)
          assert.deepStrictEqual(npm?.args, [])
          assert.strictEqual(npm?.options.shell, 'C:\\Windows\\System32\\cmd.exe')
          assert.strictEqual(shell?.command, path.join(root, 'Git', 'bin', 'bash.exe'))
          assert.deepStrictEqual(shell?.args, ['-c', 'echo "$HOME" | head -c 3'])
          assert.strictEqual(shell?.options.shell, false)
          assert.strictEqual(detached?.options.detached, true)
          assert.strictEqual(detached?.options.windowsHide, true)
          // Through a shell, a detached child would leave the console programs it starts without the pipe: it stays attached.
          assert.strictEqual(session?.options.detached, false)
          assert.strictEqual(session?.options.windowsHide, true)
          // One PATH reaches the child: the command's own replaces the inherited `Path`, whatever its case.
          assert.deepStrictEqual(
            Object.keys(cased?.options.env ?? {}).filter(name => name.toLowerCase() === 'path'),
            ['PATH'],
          )
          assert.strictEqual(cased?.options.env?.['PATH'], 'C:\\only')
          assert.strictEqual(cased?.options.extendEnv, false)
          // `/bin/sh` as a program is the POSIX shell Windows has, never WSL's bash.
          assert.strictEqual(editor?.command, path.join(root, 'Git', 'bin', 'bash.exe'))
          assert.deepStrictEqual(editor?.args, ['-c', 'vi "$1"', 'edit', 'draft.md'])
          // A child that inherits nothing still gets what Windows needs to run it, and nothing else.
          assert.deepStrictEqual(bare?.options.env, { FOO: '1', SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe', PATHEXT: '.EXE;.CMD' })
        }),
      ),
    )
  })
})
