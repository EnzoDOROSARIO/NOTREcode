import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { webExtend } from '@maocode/web-app/contracts'
import { Effect, Option, Schema } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { LoginSession } from '../../login/session.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * Settings › Session (tracker O13): when the browser sitting in front of this page signs out, and two ways to push that
 * out by a day or a week (`web.extend`). The page knows only its own session — the id and expiry `web.login` handed it
 * when it signed in — so this section never lists anyone else's. Past the server's
 * `plugins.builtin.web-app.config.sessionMaxDays` the extension asks a person on the server, which is what the refusal
 * says, and an expired session cannot be extended at all: a session stored before the page recorded its id says so and
 * names the sign-in that fixes it, instead of guessing.
 *
 * An Effect UI island (`effect-ui/island.ts`) opened as a Settings tab. It costs the entry bundle nothing: it loads with
 * its Settings tab.
 */

/** `2026-11-26 18:02` in UTC: the same moment in every reader's browser, and the same text a test can pin. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

const staleSignInHint = 'Sign in again with a fresh link from `mao web login`, and this section can extend the new session.'

export const SessionMessage = UiSchema.TaggedEnum({
  Loaded: { id: Schema.String, who: Schema.String, expiresAt: Schema.Int },
  ClickedExtend: { days: Schema.Int },
  Extended: { expiresAt: Schema.Int },
  Failed: { message: Schema.String },
})

/** The session this browser keeps: its id and expiry, or empty strings and 0 when it signed in before they were kept. */
export class LoadSession extends Command.Service<LoadSession>()('session-island/LoadSession', {
  args: {},
  success: SessionMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.sync(
      () =>
        (_args: {}): Effect.Effect<typeof SessionMessage.Type> =>
          Effect.succeed(
            Option.match(LoginSession.stored(), {
              onNone: () => SessionMessage.Loaded({ id: '', who: '', expiresAt: 0 }),
              onSome: session => SessionMessage.Loaded({ id: session.sessionId ?? '', who: session.participant.id, expiresAt: session.expiresAt ?? 0 }),
            }),
          ),
    ),
  )
}

/** `web.extend`: the server moves this session's expiry, and the page keeps the answer so the date is right at once. */
export class ExtendSession extends Command.Service<ExtendSession>()('session-island/ExtendSession', {
  args: { id: Schema.String, days: Schema.Int },
  success: SessionMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id, days }: { readonly id: string; readonly days: number }) =>
        client.invoke(webExtend, { id, days }).pipe(
          Effect.tap(session => Effect.sync(() => LoginSession.touch(session.expiresAt))),
          Effect.match({
            onSuccess: session => SessionMessage.Extended({ expiresAt: session.expiresAt }),
            onFailure: error => SessionMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  expiry: css.class({ margin: 0, fontSize: 'md', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
}

const SessionModel = Schema.Struct({
  id: Schema.String,
  who: Schema.String,
  expiresAt: Schema.Int,
  busy: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
})

type SessionModel = typeof SessionModel.Type

const SessionDef = Html.component({ name: 'Session', model: SessionModel, message: SessionMessage, events: IslandEvents })

/** One way to push the expiry out, in the words a person reads: a day, or a week. */
const extendButton = SessionDef.fragment((h, model: SessionModel, days: number) =>
  Button(h, { props: { type: 'button', disabled: model.busy || model.id === '' }, onPress: SessionMessage.ClickedExtend({ days }) })
    .attr('data-session-extend', String(days))
    .class(buttonClasses.secondarySm)
    .children(days === 1 ? 'Extend by 1 day' : `Extend by ${String(days)} days`),
)

export const SessionNoDeps = SessionDef.make({
  init: $ => $.set({ id: '', who: '', expiresAt: 0, busy: false, notice: '', error: '' }).run(LoadSession.make({})),
  update: {
    Loaded: ($, { id, who, expiresAt }) => $.evolve({ id, who, expiresAt }),
    ClickedExtend: ($, { days }) => $.evolve({ busy: true, notice: '', error: '' }).run(ExtendSession.make({ id: $.model.id, days })),
    Extended: ($, { expiresAt }) => $.evolve({ busy: false, expiresAt, notice: `This browser now signs out at ${moment(expiresAt)} UTC.` }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'session-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === '' ? h.p.attr('id', 'session-error') : h.p.attr('id', 'session-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'session-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        model.expiresAt === 0
          ? h.p
              .attr('id', 'session-unknown')
              .class(settingsNote)
              .children(`This browser’s session expiry is not known here, so it cannot be extended from this page. ${staleSignInHint}`)
          : h.div.children(
              h.p
                .attr('id', 'session-expiry')
                .attr('data-session-expires', String(model.expiresAt))
                .class(styles.expiry)
                .children(`Signed in as ${model.who}. This browser signs out at ${moment(model.expiresAt)} UTC.`),
              h.div.class(styles.actions).children(extendButton(h, model, 1), extendButton(h, model, 7)),
            ),
        h.p
          .attr('id', 'session-note')
          .class(settingsNote)
          .children(
            'Extending keeps this browser signed in from now on. Past `plugins.builtin.web-app.config.sessionMaxDays` — 30 days unless this server set it — the extension waits for a person on the server to approve it, and a session that already ended cannot be extended.',
          ),
      ),
})

/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const events = IslandEvents

/** Session on Effect UI: its Commands read the stored session and extend it through the page's connection. */
export const component = SessionNoDeps.pipe(Component.provide([LoadSession.layer, ExtendSession.layer]))
