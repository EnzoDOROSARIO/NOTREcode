import { assert, describe, it } from '@effect/vitest'
import { signalWatches } from '../rules/signal-watches.ts'
import { judgeSignalWatches } from '../signal-watch-verdict.ts'

const scan = (text: string) => signalWatches.scan({ path: 'plugins/x/src/ui/x.ts', text })

describe('signal watches', () => {
  it('counts a direct follow of a watch that only signals, by constant or by id', () => {
    assert.deepStrictEqual(scan('client.stream(configChanges, {})\nclient.stream(\n  inboxChanges,\n  {},\n)'), { direct: 2, unmarked: [] })
    assert.deepStrictEqual(scan("client.stream(encodedOperation('ui.threadBandsChanges', 'subscription'), {})"), { direct: 1, unmarked: [] })
  })

  it('lets a view follow a watch that sends its state first, and the shared feed', () => {
    assert.isUndefined(scan('client.stream(goalsWatch, { threadId })'))
    assert.isUndefined(scan("changeSignals({ watch: ['backlog.watch'], settings: () => true })"))
  })

  it('tells a run or an agent stream that resumes from one that holds no cursor yet', () => {
    assert.isUndefined(scan('client.stream(runsWatch, { runId })\nclient.stream(agentEvents, { threadId }, options)'))
    assert.deepStrictEqual(scan('client.stream(runsWatch, { threadId, fromNow: true })\nclient.stream(agentEvents, { threadId })'), {
      direct: 2,
      unmarked: [],
    })
  })

  it('lets the thread list turn steps follow directly only while they correct their rows on a reconnect', () => {
    const steps = (text: string) => signalWatches.scan({ path: 'apps/web/src/web/shell/turn-steps.ts', text })
    assert.isUndefined(steps('client.stream(webServerTurns, {})\nConnection.returns(client)'))
    assert.deepStrictEqual(steps('client.stream(webServerTurns, {})'), { direct: 1, unmarked: [] })
    assert.deepStrictEqual(scan('client.stream(webServerTurns, {})\nConnection.returns(client)'), { direct: 1, unmarked: [] })
  })

  it('names a watch nobody marked', () => {
    assert.deepStrictEqual(scan('client.stream(newWatch, {})'), { direct: 0, unmarked: ['newWatch'] })
  })

  it('refuses an unmarked watch, a view nobody listed, one more in a listed file, and a listed file that moved', () => {
    const left = new Map([['a.ts', 1]])
    const files = (found: ReadonlyMap<string, { direct: number; unmarked: ReadonlyArray<string> }>) =>
      judgeSignalWatches(found, left).map(offense => offense.message.split(' ', 1)[0])
    const follows = (direct: number, ...unmarked: ReadonlyArray<string>) => ({ direct, unmarked })
    assert.deepStrictEqual(files(new Map([['a.ts', follows(1)]])), [])
    assert.deepStrictEqual(files(new Map([['a.ts', follows(2)], ['b.ts', follows(1)], ['c.ts', follows(0, 'newWatch')]])), ['a.ts', 'b.ts', 'c.ts']) // prettier-ignore
    assert.deepStrictEqual(files(new Map()), ['stale'])
  })
})
