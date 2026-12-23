import { Config, Console, Effect, FileSystem } from 'effect'
import * as NodeServices from '@effect/platform-node/NodeServices'
import type { Reporter, TestModule, TestRunEndReason } from 'vitest/node'

/**
 * What a run said about each test file, written to the path `NOTRECODE_CACHE_VERDICTS` names. It only states facts: the
 * process that started the run (`run-unit.ts`) decides what is stored and signs it, so no signing key is in this process.
 * It also prints one line on stderr per red file as that file ends, `{"failing":"<file>"}`: the report on stdout comes only
 * after the whole batch, which a gate waited 131 s for (2026-12-23) with the red file among the first.
 */
export default class VerdictReporter implements Reporter {
  async onTestModuleEnd(module: TestModule) {
    if (module.state() === 'failed') await Effect.runPromise(Console.error(JSON.stringify({ failing: module.relativeModuleId })))
  }

  async onTestRunEnd(modules: ReadonlyArray<TestModule>, unhandled: ReadonlyArray<unknown>, reason: TestRunEndReason) {
    const files = modules.map(module => {
      const tests = [...module.children.allTests()]
      return {
        file: module.relativeModuleId,
        state: module.state(),
        flaky: tests.some(test => test.diagnostic()?.flaky === true),
        passed: tests.filter(test => test.result().state === 'passed').length,
        tests: tests.length,
        millis: module.diagnostic().duration,
      }
    })
    const write = Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString(
        yield* Config.String('NOTRECODE_CACHE_VERDICTS'),
        JSON.stringify({ unhandled: unhandled.length, cut: reason === 'interrupted', files }),
      )
    })
    await Effect.runPromise(write.pipe(Effect.provide(NodeServices.layer)))
  }
}
