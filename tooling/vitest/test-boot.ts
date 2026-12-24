import { afterAll, afterEach, expect } from '@effect/vitest'
import { Config, Effect, Record } from 'effect'
import { bootScope } from '@notrecode/runtime/boot-scope'
import type { TestBoot as TestBoots } from '@notrecode/runtime/test-boot'

/**
 * Every runtime a test boots composes the built-ins that test uses, not the whole distribution
 * (`packages/runtime/src/test-boot.ts`). A package with a `test/boot.gen.json` narrows; one without boots everything.
 *
 * `NOTRECODE_TEST_BOOT=full`: every boot is the whole distribution. main-check's run sets it (`shard-unit.ts --record`),
 * so a plugin that changes another's result without taking part in the call shows on main the same day.
 * `NOTRECODE_TEST_BOOT=record:<directory>`: `node --run test:boot` learning what each file reaches.
 */
const mode = Effect.runSync(Config.String('NOTRECODE_TEST_BOOT').pipe(Config.withDefault('')))
const rows = mode.startsWith('record:') ? mode.slice('record:'.length) : undefined

const root = import.meta.dirname.slice(0, -'/tooling/vitest'.length)
const testFile = () => expect.getState().testPath
let boots: ReturnType<typeof TestBoots.make> | undefined

if (mode !== 'full')
  bootScope.choose = request =>
    Effect.gen(function* () {
      if (testFile() === undefined) return undefined
      // Loaded by the first boot, so a file that never boots loads none of it.
      const { TestBoot } = yield* Effect.promise(() => import('@notrecode/runtime/test-boot'))
      const recording = rows === undefined ? undefined : yield* Effect.promise(() => import('../test-boot/rows.ts'))
      const learned = rows === undefined ? undefined : recording?.learnedFrom(rows)
      const { default: listed } = yield* Effect.promise(() => import('../test-boot/whole-set.json', { with: { type: 'json' } }))
      // A recording narrows what only waits for it; a file listed for another reason keeps the whole set.
      const wholeSet = Record.filter(listed, (reason: string) => reason !== recording?.waiting)
      boots ??= TestBoot.make({ root, wholeSet, testFile, ...(learned === undefined ? {} : { learned }) })

      return yield* boots.choose(request)
    }).pipe(Effect.orDie)

const check = async () => {
  const misses = boots?.takeMisses() ?? []
  if (misses.length === 0 || rows !== undefined) return
  const { TestBoot } = await import('@notrecode/runtime/test-boot')
  throw new Error(TestBoot.describe(misses, TestBoot.packageOf((misses[0]?.file ?? '').slice(root.length + 1)) ?? '<package>'))
}

afterEach(check)
// What a runtime's own fibers reached while it closed, after the last test.
afterAll(async () => {
  const file = testFile()
  const reached = file === undefined ? undefined : boots?.reached.get(file)
  if (rows !== undefined && file !== undefined && reached !== undefined) (await import('../test-boot/rows.ts')).keep({ directory: rows, file, reached })
  await check()
})
