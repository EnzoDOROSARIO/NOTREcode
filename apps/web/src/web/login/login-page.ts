import { Command, Component, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Effect, Schema } from 'effect'
import { inlineError, phoneTargets } from '../design/common.ts'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { LoginSession } from './session.ts'

/**
 * The sign-in screen of a served page, an Effect UI island of its own (`effect-ui/island.ts` shows the same mount): the
 * page has no transport yet, so it is the one view that reads nothing from the kernel. A one-use code from
 * `mao web login` becomes a browser session here; the page reloads into the app once it is saved.
 *
 * Three ways in show it: no session yet (`signin`), a session the server refused (`expired`), and a server whose
 * `server.expose` lacks the `@ui` group the page needs (`exposure`) — the last one names the exact command that fixes it.
 */
const LoginMode = Schema.Literals(['signin', 'expired', 'exposure'])

const LoginProps = Schema.Struct({
  mode: LoginMode,
  /** What went wrong before this screen appeared: a refused code, or the server's answer to the session. */
  error: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})
type LoginProps = typeof LoginProps.Type

const Model = Schema.Struct({ code: Schema.String, error: Schema.String, hint: Schema.String })
type Model = typeof Model.Type

const Message = UiSchema.TaggedEnum({
  TypedCode: { value: Schema.String },
  Submitted: {},
  SignedIn: {},
  Failed: { message: Schema.String, hint: Schema.String },
})
type Message = typeof Message.Type

const freshLinkHint = 'Run `mao web login` for a fresh link: a link works once, for ten minutes.'

/**
 * A pasted code, or a whole link pasted as text: the fragment carries the code, and a link with a query before it still
 * ends at `#login=` (`?thread=…#login=…`).
 */
const codeOf = (text: string): string => {
  const marker = '#login='
  const at = text.indexOf(marker)
  return (at === -1 ? text : text.slice(at + marker.length)).trim()
}

const submit = (code: string) =>
  code === ''
    ? Effect.succeed(Message.Failed({ message: 'enter the code from the link', hint: freshLinkHint }))
    : LoginSession.signIn(code).pipe(
        Effect.tap(() => Effect.sync(() => globalThis.location.reload())),
        Effect.match({ onSuccess: () => Message.SignedIn(), onFailure: failure => Message.Failed({ message: failure.message, hint: failure.hint }) }),
      )

class SubmitCode extends Command.Service<SubmitCode>()('login/SubmitCode', {
  args: { code: Schema.String },
  success: Message,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(Effect.succeed(({ code }: { readonly code: string }) => submit(code)))
}

const styles = {
  page: css.class({
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    maxWidth: '26rem',
    marginInline: 'auto',
    paddingBlock: 6,
    paddingInline: 3,
    color: 'fg',
    backgroundColor: 'bg',
    phone: { paddingBlock: 4, paddingInline: 2 },
  }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  lead: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  command: css.class({
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'bg-hover',
    fontFamily: 'mono',
    fontSize: 'sm',
    overflowX: 'auto',
    whiteSpace: 'pre',
  }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  label: css.class({ color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    height: '36px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'none',
    fontSize: 'md',
    _focus: { borderColor: 'accent' },
    phone: { height: '44px' },
  }),
}

const command = (h: Html.H<Message>, text: string) => h.pre.class(styles.command).children(h.el('code', text))

const exposureHint = (h: Html.H<Message>) =>
  h.div
    .class(styles.field)
    .children(
      h.p.class(styles.lead).children('The server does not serve the UI operations the page calls. Add "@ui" to server.expose:'),
      command(h, `mao config set server.expose '["@default","@ui"]'`),
      h.p.class(styles.lead).children('Then reload this page.'),
    )

const LoginDef = Html.component({ name: 'Login', props: LoginProps, model: Model, message: Message })

/** The sign-in island. It is mounted in place of the app, so it owns `#app` until a session exists. */
const Login = LoginDef.make({
  init: $ => $.set({ code: '', error: '', hint: '' }),
  update: ($, message) =>
    Message.match(message, {
      TypedCode: ({ value }) => $.evolve({ code: value, error: '', hint: '' }),
      Submitted: () => $.run(SubmitCode.make({ code: codeOf($.model.code) })),
      SignedIn: () => $.evolve({ error: '' }),
      Failed: ({ message: error, hint }) => $.evolve({ error, hint }),
    }),
  view: (h, model) => {
    const error = model.error === '' ? (h.props.error ?? '') : model.error
    const hint = model.hint === '' ? (h.props.hint ?? '') : model.hint
    return h.div
      .attr('id', 'login')
      .class(`${phoneTargets} ${styles.page}`)
      .children(
        h.h1.class(styles.title).children('Sign in to maocode'),
        h.p.attr('id', 'login-host').class(styles.lead).children(globalThis.location.host),
        h.props.mode === 'expired' && h.p.class(styles.lead).children('This session ended. Sign in again.'),
        h.props.mode === 'exposure' && exposureHint(h),
        h.props.mode !== 'exposure' && h.p.class(styles.lead).children('Open the login link, or paste the whole link here:'),
        h.props.mode !== 'exposure' && command(h, 'mao web login'),
        h.props.mode !== 'exposure' &&
          h.div.class(styles.field).children(
            h.label.attr('for', 'login-code').class(styles.label).children('Login link or code'),
            h.input
              .attr('id', 'login-code')
              .attr('type', 'text')
              .attr('autocomplete', 'one-time-code')
              .class(styles.input)
              .value(model.code)
              .on('input', ({ value }) => Message.TypedCode({ value })),
          ),
        h.props.mode !== 'exposure' &&
          Button(h, { props: { type: 'button' }, onPress: Message.Submitted() })
            .attr('id', 'login-submit')
            .class(buttonClasses.primary)
            .children('Sign in'),
        error === '' ? h.p.attr('id', 'login-error') : h.p.attrs({ id: 'login-error', role: 'alert' }).class(inlineError).children(`${error} — ${hint}`),
      )
  },
}).pipe(Component.provide(SubmitCode.layer))

/** Mounts the sign-in screen in place of the app; it owns `#app` until a session exists and the page reloads. */
export const mountLogin = (props: LoginProps): void => {
  const container = document.getElementById('app')
  if (container === null) throw new Error('the page has no #app element; restore index.html.')
  // The mount's Scope is the page's: its finalizers unmount the root, so the fiber must outlive the first render.
  Effect.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        yield* BrowserHost.mountEffect(Login, props, container, { head: false })
        yield* Effect.never
      }),
    ),
  )
}
