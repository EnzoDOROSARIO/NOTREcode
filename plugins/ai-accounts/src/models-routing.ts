import { contribute, definePlugin, type InvokeError, Kernel, whenLoaded } from '@maocode/kernel'
import { ModelError, type ModelPart, type ModelRequest, modelsAccount, modelsInvoke, modelsList, providerOf } from '@maocode/models'
import { Effect, Option, Ref, Stream } from 'effect'
import { type Account, type AccountView, accountsList, accountsMarkRefused, accountsSelect } from './contracts.ts'

type Next = (request: ModelRequest) => Stream.Stream<ModelPart, ModelError | InvokeError, Kernel>

const refusals: ReadonlySet<string> = new Set(['quota', 'auth'])

const modelAccountOf = (account: Account) =>
  account.provider === null || account.secret === null ? null : { id: account.id, provider: account.provider, apiKey: account.secret }

/** Enabled or not: a provider with any API-key account is routed by this plugin; one without keeps `models.accounts`. */
const apiAccountsFor = (provider: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(accountsList, { kind: 'api' }).pipe(
      Effect.map(views => views.filter(view => view.account.provider === provider)),
      Effect.orElseSucceed(() => []),
    ),
  )

const accountErrorTags = ['AccountNotFound', 'AccountExists', 'InvalidAccount', 'AccountCliFailure', 'AccountStoreFailure'] as const

/** What stops an explicitly pinned account from paying, with the next step; built before its secret is resolved. */
interface PinRefusal {
  readonly reason: 'quota' | 'auth' | 'missing-account'
  readonly message: string
  readonly hint: string
}

/**
 * A pin selects an account, it does not vouch for it: the account must be managed for the model's own provider, enabled,
 * signed in and unspent. Never carries the account's secret reference or a key: ids and counts only.
 */
const pinRefusal = (provider: string, view: AccountView): PinRefusal | null => {
  const account = view.account
  if (account.provider !== provider)
    return {
      reason: 'missing-account',
      message: `account ${account.id} is managed for provider ${account.provider ?? 'none'}, not ${provider}`,
      hint: `Pin an account that pays for ${provider}; mao accounts list shows the provider of each one.`,
    }
  if (!account.enabled)
    return {
      reason: 'missing-account',
      message: `account ${account.id} is disabled`,
      hint: `Enable it with mao accounts enable ${account.id}, then retry, or pin another account.`,
    }
  if (view.auth?.state === 'unauthenticated')
    return {
      reason: 'auth',
      message: `account ${account.id} is signed out: ${view.auth.detail}`,
      hint: `Sign it in again with mao accounts login ${account.id}, then retry, or pin another account.`,
    }
  if (view.quota?.exhausted === true)
    return {
      reason: 'quota',
      message: `account ${account.id} is spent${view.quota.reason === null ? '' : `: ${view.quota.reason}`}`,
      hint: 'Wait for the plan window to reset, pin another account, or check mao accounts list. A pinned account is never retried as another.',
    }
  return null
}

/**
 * The pinned id from `accounts.list`, or `none` when ai-accounts does not manage it (the settings decide then). A read
 * failure is refused, never read as "not managed": that would route a spent pin onto the settings key.
 */
const managedView = (request: ModelRequest, account: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel =>
    kernel.invoke(accountsList, { kind: 'api' }).pipe(
      Effect.map(views => Option.fromNullishOr(views.find(view => view.account.id === account))),
      Effect.mapError(
        error =>
          new ModelError({
            model: request.model,
            provider: providerOf(request.model),
            reason: 'missing-account',
            message: `could not read the accounts ai-accounts manages (${error._tag}); not routing the pinned account ${account} on a guess`,
            hint: 'Check that ai-accounts can read its store (mao accounts list), then retry.',
          }),
      ),
    ),
  )

const pinnedError = (request: ModelRequest, refusal: PinRefusal) =>
  new ModelError({ model: request.model, provider: providerOf(request.model), reason: refusal.reason, message: refusal.message, hint: refusal.hint })

/** An explicit `account` is a pin: it answers on its own terms or fails with why, never on a sibling. */
const routePinned = (next: Next, request: ModelRequest, account: string): Stream.Stream<ModelPart, ModelError | InvokeError, Kernel> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const view = yield* managedView(request, account)
      if (Option.isNone(view)) return next(request)
      const refusal = pinRefusal(providerOf(request.model), view.value)
      return refusal === null ? next(request) : Stream.fail(pinnedError(request, refusal))
    }),
  )

/**
 * Pins the selected account on the request; when the provider refuses it for quota or credentials before any part
 * streamed, records the refusal (accounts.markRefused) and tries the next one. Band `default` sits inside the models
 * fallback chain (`resilience`), so every account of a model is tried before another model.
 */
const routeAccounts = (next: Next, request: ModelRequest): Stream.Stream<ModelPart, ModelError | InvokeError, Kernel> => {
  if (request.account !== undefined) return routePinned(next, request, request.account)
  const provider = providerOf(request.model)
  return Stream.unwrap(
    Effect.gen(function* () {
      if ((yield* apiAccountsFor(provider)).length === 0) return next(request)
      const kernel = yield* Kernel
      const attempt = (exclude: ReadonlyArray<string>): Stream.Stream<ModelPart, ModelError | InvokeError, Kernel> =>
        Stream.unwrap(
          Effect.gen(function* () {
            const selection = yield* kernel.invoke(accountsSelect, { kind: 'api', provider, exclude: [...exclude] }).pipe(
              Effect.catchTag('NoAccountAvailable', error =>
                Effect.fail(
                  new ModelError({
                    model: request.model,
                    provider,
                    reason: exclude.length > 0 ? 'quota' : 'missing-account',
                    message: `no usable ${provider} account: ${error.skipped.map(entry => `${entry.account} (${entry.reason})`).join('; ')}. ${error.hint}`,
                    hint: error.hint,
                  }),
                ),
              ),
              Effect.catchTag(accountErrorTags, error =>
                Effect.fail(
                  new ModelError({
                    model: request.model,
                    provider,
                    reason: 'missing-account',
                    message: `could not choose a ${provider} account (${error._tag}); ${error.hint}`,
                    hint: error.hint,
                  }),
                ),
              ),
            )
            const account = selection.account.id
            const streamed = yield* Ref.make(false)
            return next({ ...request, account }).pipe(
              Stream.tap(() => Ref.set(streamed, true)),
              Stream.catchIf(
                (error): error is ModelError => error instanceof ModelError && refusals.has(error.reason),
                error =>
                  Stream.unwrap(
                    Effect.gen(function* () {
                      if (yield* Ref.get(streamed)) return Stream.fail(error)
                      yield* Effect.ignore(
                        kernel.invoke(accountsMarkRefused, {
                          account,
                          refusal: error.reason === 'auth' ? 'auth' : 'quota',
                          message: error.message.slice(0, 500),
                        }),
                      )
                      yield* Effect.annotateCurrentSpan({ 'account.fallback.from': account, 'account.fallback.reason': error.reason })
                      return attempt([...exclude, account])
                    }),
                  ),
              ),
            )
          }),
        )
      return attempt([])
    }),
  ).pipe(Stream.withSpan('models account route', { attributes: { 'model.provider': provider } }))
}

/**
 * Routes `models.invoke` through ai-accounts' API-key accounts: `models.account` selects among them, a refusal falls
 * back to the next account, and `models.list` marks providers with an enabled key as available. Loaded with the
 * ai-accounts built-in; contributes nothing when the models plugin is off. Providers without API-key accounts keep
 * the `models.accounts` settings.
 */
export const aiAccountsModelsPlugin = () =>
  definePlugin({
    id: 'ai-accounts-models',
    version: '0.1.0',
    setup: Effect.succeed([
      whenLoaded(
        contribute(modelsAccount).impl({
          name: 'accounts',
          strength: 'normal',
          run: (input, previous) =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const fallThrough = Option.match(previous, { onNone: () => Effect.succeed(null), onSome: settings => settings(input) })
              const accounts = yield* apiAccountsFor(input.provider)
              if (input.account !== undefined) {
                const pinned = accounts.find(view => view.account.id === input.account)
                if (pinned === undefined) return yield* fallThrough
                // A refused pin resolves to no account: its secret reference is never handed out for a call it cannot pay.
                return pinRefusal(input.provider, pinned) === null ? modelAccountOf(pinned.account) : null
              }
              if (accounts.length === 0) return yield* fallThrough
              const selection = yield* Effect.option(kernel.invoke(accountsSelect, { kind: 'api', provider: input.provider }))
              return Option.isNone(selection) ? null : modelAccountOf(selection.value.account)
            }),
        }),
      ),
      whenLoaded(contribute(modelsInvoke).around({ name: 'account-route', band: 'default', wrap: next => request => routeAccounts(next, request) })),
      whenLoaded(
        contribute(modelsList).finalize({
          name: 'accounts',
          map: models =>
            Effect.map(
              Effect.flatMap(Effect.service(Kernel), kernel =>
                kernel.invoke(accountsList, { kind: 'api', enabled: true }).pipe(Effect.orElseSucceed(() => [])),
              ),
              views => {
                const providers = new Set(views.flatMap(view => (view.account.provider === null ? [] : [view.account.provider])))
                return models.map(model => (providers.has(model.provider) ? { ...model, available: true } : model))
              },
            ),
        }),
      ),
    ]),
  })
