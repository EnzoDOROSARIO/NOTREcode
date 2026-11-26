import { Schema } from 'effect'
import { defineMessageUnion } from 'foldkit/message'
import { defineView } from 'foldkit/submodel'
import { Bundle } from 'foldkit-bundle'
import { placeable } from './lazy-bundle.ts'

/**
 * The shell's side of Settings › Accounts: an empty Model and one message, because the view is an Effect UI island that
 * reads and writes its own accounts (`accounts-component.ts`). Its update and view load with the settings chunk
 * (`accounts-body.ts`).
 */
export const Model = Schema.Struct({})
export type Model = typeof Model.Type

/** The island tells the shell nothing: it acts through `accounts.*` and draws its own result. */
export const Message = defineMessageUnion({ Mounted: {} })
export type Message = typeof Message.Type

/** The island's chunk loads the first time the shell draws this view, never at boot. */
let loadAccounts: () => void = () => {}

const accounts = Bundle.lazy(
  {
    name: 'Accounts',
    Model,
    Message,
    init: () => ({ model: {}, commands: [] }),
    while: defineView<Model, Message>((_model, h) => {
      loadAccounts()
      return h.div([], [])
    }),
  },
  () => import('./accounts-body.ts').then(chunk => chunk.body),
)

export const Accounts = placeable(accounts)

loadAccounts = accounts.load
