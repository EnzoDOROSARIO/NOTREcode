// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { LoadPullRequest, OpenPullRequest, PullRequestMessage, PullRequestNoDeps } from '@notrecode/workspace-jj/ui/pull-request'
import { Effect } from 'effect'

/**
 * The Pull request panel's confirmation (work order GG26, `@notrecode/workspace-jj/ui/pull-request`): what the last step
 * before publishing shows. Review takes a snapshot of the trimmed title, the exact body and the thread; the confirmation
 * is that snapshot as readable text, with no field left to edit, and Confirm invokes it once. Back returns to the draft.
 *
 * Why it is pinned here: the body is the part a person cannot undo from this panel — the pull request is public to
 * everyone with repository access and cannot be closed from here — so the confirmation has to show the exact bytes that
 * publish, not a title and not a form the person may have typed into after reading it. A refusal keeps the draft and the
 * operation's own next step, so a failed attempt costs no typing.
 */

/** The thread the panel is open for: what its `threadId` param names. */
const thread = 'th1'

/** A title typed with slack around it, so the snapshot's trim is visible. */
const typedTitle = '  Publish the thread change  '

/** A distinctive multiline body: blank line, list, a trailing sentence, nothing a form would normalize. */
const body = ['What this change does:', '', '- it shows the body that will publish', '- it keeps the draft when GitHub refuses'].join('\n')

/** What GitHub answers once the reviewed pair publishes: its number, its own title and branch. */
const openedPull = {
  number: 7,
  title: 'Publish the thread change',
  url: 'https://github.com/example/project/pull/7',
  state: 'open' as const,
  head: 'topic',
  base: 'main',
}

/** The panel as it opens: its one read answered with no pull request, so it offers the form. */
const opened = () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(PullRequestNoDeps, {})

    return s.resolve(LoadPullRequest, PullRequestMessage.Loaded({ threadId: thread, pullRequests: [] }))
  })

const action = (name: string) => Locator.attr('data-pull-request-action', name)

/** The body the confirmation shows: its own text, read without the whitespace collapse `toHaveText` applies. */
const bodyPreview = Locator.attr('data-pull-request-confirm-body')

/** The form filled with the pair every case reviews: the title with its slack, the exact multiline body. */
const drafted = <S extends { click(target: string | Locator.Locator): S; type(locator: Locator.Locator, value: string): S }>(s: S): S => {
  s.click(action('open'))
  s.type(Locator.attr('id', 'pull-request-title'), typedTitle)
  s.type(Locator.attr('id', 'pull-request-body'), body)
  return s
}

describe('Pull request confirmation', () => {
  it.effect('scene: Review shows the trimmed title and the exact body that will publish, and no field left to edit', () =>
    Effect.gen(function* () {
      const s = drafted(yield* opened())
      s.click(action('review'))
      // The confirmation is the snapshot, as text: the title without the slack around it, the body byte for byte.
      // `toHaveText` collapses whitespace, so the body is read as its own text: its blank line and line breaks survive.
      s.expect(Locator.attr('data-pull-request-confirm-title')).toHaveText('Publish the thread change')
      assert.strictEqual(Locator.textOf(s.get(bodyPreview)), body)
      // Who sees it is still said before anything leaves the machine.
      s.expect(Locator.attr('data-pull-request-confirm')).toHaveText(/Everyone with access to the repository sees this pull request/)
      // Nothing is editable any more: no form, and no field inside the confirmation to change the pair with.
      s.expect(Locator.attr('data-pull-request-form')).toBeAbsent()
      s.expect(Locator.attr('id', 'pull-request-title')).toBeAbsent()
      s.expect(Locator.attr('id', 'pull-request-body')).toBeAbsent()
      s.expect(HtmlLocator.role('textbox')).toBeAbsent()
    }),
  )

  it.effect('scene: Confirm invokes the reviewed pair once, and the draft cannot change it while it is in flight', () =>
    Effect.gen(function* () {
      const s = drafted(yield* opened())
      s.click(action('review'))
      s.click(action('confirm'))
      // The invocation is the reviewed snapshot, once: the trimmed title and the exact body.
      s.expectExact(OpenPullRequest.make({ thread, title: 'Publish the thread change', body }))
      // While the request is in flight there is no form to type a different body into, and no Confirm to press twice.
      s.expect(Locator.attr('data-pull-request-form')).toBeAbsent()
      s.expect(Locator.attr('id', 'pull-request-body')).toBeAbsent()
      s.expect(action('confirm')).toBeAbsent()
      s.resolve(
        OpenPullRequest,
        PullRequestMessage.Opened({
          pullRequest: {
            number: 7,
            title: 'Publish the thread change',
            url: 'https://github.com/example/project/pull/7',
            state: 'open',
            head: 'topic',
            base: 'main',
          },
        }),
      )
      s.expect(Locator.attr('data-pull-request-notice')).toHaveText(/Opened pull request #7/)
    }),
  )

  it.effect('scene: Back returns to the draft, and a second review publishes the pair reviewed that time', () =>
    Effect.gen(function* () {
      const s = drafted(yield* opened())
      s.click(action('review'))
      s.click(action('back'))
      // Back is the draft, untouched: the title as it was typed, the body as it was typed, and Confirm gone.
      s.expect(Locator.attr('data-pull-request-form')).toExist()
      s.expect(Locator.attr('id', 'pull-request-title')).toHaveValue(typedTitle)
      s.expect(Locator.attr('id', 'pull-request-body')).toHaveValue(body)
      s.expect(action('confirm')).toBeAbsent()
      const changed = `${body}\n\nOne later paragraph.`
      s.type(Locator.attr('id', 'pull-request-body'), changed)
      s.click(action('review'))
      // A second review is its own snapshot: what the confirmation shows is what Confirm then invokes.
      assert.strictEqual(Locator.textOf(s.get(bodyPreview)), changed)
      s.click(action('confirm'))
      s.expectExact(OpenPullRequest.make({ thread, title: 'Publish the thread change', body: changed }))
      s.resolve(OpenPullRequest, PullRequestMessage.Opened({ pullRequest: openedPull }))
    }),
  )

  it.effect('scene: a refusal after the review keeps the draft and names its own next step', () =>
    Effect.gen(function* () {
      const s = drafted(yield* opened())
      s.click(action('review'))
      s.click(action('confirm'))
      s.expectExact(OpenPullRequest.make({ thread, title: 'Publish the thread change', body }))
      const hint = 'Snapshot them first (`notre workspaces snapshot --message <text>`), then retry: a pull request publishes committed work only.'
      s.resolve(OpenPullRequest, PullRequestMessage.Refused({ threadId: thread, message: 'The workspace has uncommitted changes.', hint }))
      s.expect(Locator.attr('data-pull-request-refusal')).toHaveText('The workspace has uncommitted changes.')
      s.expect(Locator.attr('data-pull-request-hint')).toHaveText(hint)
      // The draft comes back with both fields, so the retry costs no typing.
      s.expect(Locator.attr('data-pull-request-form')).toExist()
      s.expect(Locator.attr('id', 'pull-request-title')).toHaveValue(typedTitle)
      s.expect(Locator.attr('id', 'pull-request-body')).toHaveValue(body)
      assert.isUndefined(s.query(action('confirm')), 'a refused open leaves no Confirm behind')
    }),
  )
})
