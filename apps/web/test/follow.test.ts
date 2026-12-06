// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { ShellMessage, type ShellModel } from '../src/web/shell/shell-model.ts'
import { ShellRead } from '../src/web/shell/shell-read.ts'
import { shellUpdate } from './fixtures/shell-root.ts'

/**
 * Follow mode (M2, D2/D3/D7): the focused thread tab tracks where a participant is: their thread and the message they
 * read, never the follower's layout. An own input stops it and the bar offers Resume for a moment.
 */
describe('following a participant', () => {
  const update = shellUpdate()
  const started = () => update.init('').model
  const followed = (model: ShellModel) => update.update(model, ShellMessage.Followed({ participant: 'alice', name: 'Alice' })).model
  const named = (step: ReturnType<typeof update.update>) =>
    step.commands
      .flatMap(command => (command._tag === 'Interrupt' ? [] : [[command.name, command.args] as const]))
      .filter(([name]) => name === 'RevealFollowed')
  const panelIds = (model: ShellModel) => Object.keys(model.panels.layout.panels).sort()

  it('a move to another thread shows it in the focused tab and scrolls to the anchor, without changing the layout', () => {
    const following = followed(started())
    assert.deepStrictEqual(following.follow, { participant: 'alice', name: 'Alice', live: true })
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'thread', anchor: 'm-40' }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2', 'the focused tab shows the thread alice is on')
    assert.deepStrictEqual(panelIds(moved.model), panelIds(following), 'no tab or split was added (D2)')
    assert.deepStrictEqual(named(moved), [['RevealFollowed', { messageId: 'm-40' }]])

    const scrolled = update.update(moved.model, ShellMessage.FollowMoved({ thread: 't2', panel: 'thread', anchor: 'm-41' }))
    assert.deepStrictEqual(named(scrolled), [['RevealFollowed', { messageId: 'm-41' }]], 'a move inside the thread only scrolls')
    assert.strictEqual(
      update.update(moved.model, ShellMessage.FollowMoved({ thread: null, panel: null, anchor: null })).model,
      moved.model,
      'nowhere moves nothing',
    )
  })

  it('an own input stops it with a Resume offer that goes after its moment; Stop ends it at once', () => {
    const following = followed(started())
    const stopped = update.update(following, ShellMessage.InterruptedFollow()).model
    assert.deepStrictEqual(stopped.follow, { participant: 'alice', name: 'Alice', live: false })
    const ignored = update.update(stopped, ShellMessage.FollowMoved({ thread: 't9', panel: 'thread', anchor: 'm-1' }))
    assert.deepStrictEqual(named(ignored), [], 'a stopped follow moves nothing')
    assert.notStrictEqual(ShellRead.currentThreadId(ignored.model), 't9')

    assert.deepStrictEqual(followed(stopped).follow, { participant: 'alice', name: 'Alice', live: true }, 'Resume follows again')
    assert.isNull(update.update(stopped, ShellMessage.SettledFollow({ participant: 'alice' })).model.follow)
    assert.deepStrictEqual(update.update(following, ShellMessage.SettledFollow({ participant: 'alice' })).model.follow, following.follow, 'a live follow stays')
    assert.isNull(update.update(following, ShellMessage.Unfollowed()).model.follow)
  })

  it('following someone who replays opens the same replay at their playhead, never a scroll', () => {
    const following = followed(started())
    const moved = update.update(following, ShellMessage.FollowMoved({ thread: 't2', panel: 'replay', anchor: 'm-7:call-1' }))
    assert.strictEqual(ShellRead.currentThreadId(moved.model), 't2')
    assert.deepStrictEqual(named(moved), [], 'a playhead is not a message to scroll to')
    const presented = moved.commands.flatMap(command => (command._tag !== 'Interrupt' && command.name === 'PresentReplay' ? [command.args] : []))
    assert.deepStrictEqual(presented, [{ participant: 'alice', name: 'Alice', at: 'm-7:call-1' }])
    const replaying = update.update(moved.model, ShellMessage.FollowReplayed({ participant: 'alice', name: 'Alice', at: 'm-7:call-1' }))
    const view = replaying.model.threads[replaying.model.currentPanel]?.threadView
    assert.strictEqual(view?.scrub?.status, 'loading')
    assert.deepStrictEqual(view?.scrub?.follow, { participant: 'alice', name: 'Alice', at: 'm-7:call-1', detached: false })
  })
})
