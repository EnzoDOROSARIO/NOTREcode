import { describe, expect, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem } from 'effect'
import { landBatches } from '../land-runner.ts'

describe('landing runner', () => {
  it.effect('restages after rejection and bisects failed gates with literal arguments', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const script = `printf '%s\\n' "$*" >> log
case "$1" in
 stage) shift; printf '%s\\n' "$@" > staged ;;
 gate) if /usr/bin/grep -qx bad staged; then exit 1; fi ;;
 push) if [ ! -f rejected ]; then touch rejected; exit 1; fi ;;
esac`
      const command = (phase: string): readonly [string, ...string[]] => ['/bin/sh', '-c', script, 'runner', phase]
      const result = yield* landBatches({
        cwd,
        members: ['good space', 'bad'],
        stage: command('stage'),
        gate: command('gate'),
        push: command('push'),
        fetch: command('fetch'),
      })
      expect(result).toEqual([
        { member: 'good space', verdict: 'pushed' },
        { member: 'bad', verdict: 'failed' },
      ])
      expect(yield* fs.readFileString(`${cwd}/log`)).toBe(
        'stage good space bad\ngate\nstage good space\ngate\npush\nfetch\nstage good space\ngate\npush\nstage bad\ngate\n',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('stops after three push retries without bisecting', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const command = (phase: string): readonly [string, ...string[]] => ['/bin/sh', '-c', `echo ${phase} >> log; ${phase === 'push' ? 'exit 9' : 'exit 0'}`]
      const error = yield* Effect.flip(
        landBatches({ cwd, members: ['a', 'b'], stage: command('stage'), gate: command('gate'), push: command('push'), fetch: command('fetch') }),
      )
      expect(error._tag).toBe('LandingCommandFailed')
      expect(yield* fs.readFileString(`${cwd}/log`)).toBe('stage\ngate\npush\nfetch\nstage\ngate\npush\nfetch\nstage\ngate\npush\nfetch\nstage\ngate\npush\n')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('does not bisect command failures', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const command: readonly [string, ...string[]] = ['/bin/sh', '-c', 'exit 7']
      const error = yield* Effect.flip(landBatches({ cwd, members: ['a', 'b'], stage: command, gate: command, push: command, fetch: command }))
      expect(error._tag).toBe('LandingCommandFailed')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
