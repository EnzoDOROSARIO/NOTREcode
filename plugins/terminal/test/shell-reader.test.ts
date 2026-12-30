import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { makeShellReader } from '../src/shell-reader.ts'
import { answeredShellPrograms } from './answered-shell-programs.ts'

const zshPrompt = `lflags: -icanon isig iexten -echo echoe -echok echoke -echonl echoctl
\tlnext = <undef>; min = 1; quit = <undef>; reprint = ^R;`

const readerWith = (answering: Parameters<typeof answeredShellPrograms>[0]) =>
  Effect.gen(function* () {
    const { spawner, asked } = answeredShellPrograms(answering)
    const reader = yield* makeShellReader.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))

    return { reader, asked }
  })

describe('the shell reader', () => {
  it.effect('atPrompt starts exactly one program and never lists every process of the machine', () =>
    Effect.gen(function* () {
      const { reader, asked } = yield* readerWith(asked =>
        asked.program === 'sh' ? { stdout: `  100   100   100 ttys003 /bin/zsh\n${zshPrompt}\n` } : undefined,
      )
      expect(yield* reader.atPrompt(100, { fresh: true })).toBe(true)
      expect(asked.map(entry => entry.program)).toEqual(['sh'])
      expect(asked[0]?.args.join(' ')).toContain('100')
      expect(asked.map(entry => entry.args.join(' ')).join('\n')).not.toContain('-A')
    }),
  )

  it.effect('atPrompt refuses no row, no tty, failing stty, another foreground group and an unknown shell', () =>
    Effect.gen(function* () {
      const cases = [
        { name: 'no row', stdout: '' },
        { name: 'no tty', stdout: '  100   100   100 ?? /bin/zsh\n' },
        { name: 'failing stty', stdout: '  100   100   100 ttys003 /bin/zsh\n' },
        { name: 'another group holds the foreground', stdout: `  100   100   200 ttys003 /bin/zsh\n${zshPrompt}\n` },
        { name: 'not a shell', stdout: `  100   100   100 ttys003 /usr/bin/tmux\n${zshPrompt}\n` },
      ]
      for (const each of cases) {
        const { reader } = yield* readerWith(() => ({ stdout: each.stdout }))
        expect(yield* reader.atPrompt(100, { fresh: true }), each.name).toBe(false)
      }
    }),
  )

  it.effect('atPrompt counts nu for a fresh terminal only', () =>
    Effect.gen(function* () {
      const { reader } = yield* readerWith(() => ({ stdout: `  100   100   100 ttys003 /bin/nu\n${zshPrompt}\n` }))
      expect(yield* reader.atPrompt(100, { fresh: true })).toBe(true)
      expect(yield* reader.atPrompt(100)).toBe(false)
    }),
  )

  it.effect('foreground starts only `ps -p` while the shell holds the foreground itself', () =>
    Effect.gen(function* () {
      const { reader, asked } = yield* readerWith(asked =>
        asked.program === 'ps' && !asked.args.includes('-A') ? { stdout: '  100   100   100 pts/3 -zsh\n' } : undefined,
      )
      expect(yield* reader.foreground(100)).toEqual({ shell: 'zsh', commands: [], tty: 'pts/3' })
      expect(asked.map(entry => entry.program)).toEqual(['ps'])
      expect(asked[0]?.args).toContain('-p')
      expect(asked[0]?.args).toContain('100')
    }),
  )

  it.effect('foreground lists every process only when another group holds the foreground', () =>
    Effect.gen(function* () {
      const { reader, asked } = yield* readerWith(asked => {
        if (asked.program !== 'ps') return undefined
        if (!asked.args.includes('-A')) return { stdout: '  100   100   200 ttys003 /bin/zsh\n' }
        return {
          stdout: ['  100   100   200 ttys003 /bin/zsh', '  200   200   200 ttys003 /opt/homebrew/bin/node', '  201   200   200 ttys003 esbuild'].join('\n'),
        }
      })
      expect(yield* reader.foreground(100)).toEqual({ shell: 'zsh', commands: ['node', 'esbuild'], tty: 'ttys003' })
      expect(asked.map(entry => entry.args.includes('-A'))).toEqual([false, true])
    }),
  )

  it.effect('foreground is unknown, without listing every process, when the row has no tty or is not the shell', () =>
    Effect.gen(function* () {
      const { reader, asked } = yield* readerWith(asked => {
        if (asked.program !== 'ps' || asked.args.includes('-A')) return undefined
        return { stdout: '  100   100   100 ?? /bin/zsh\n' }
      })
      expect(yield* reader.foreground(100)).toBeUndefined()
      expect(asked).toHaveLength(1)
    }),
  )
})
