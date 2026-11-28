import { Schema } from 'effect'
import { setup } from 'xstate'
import { ProvisionState } from './provision-contracts.ts'

const noPayload = Schema.toStandardSchemaV1(Schema.Struct({}))

/**
 * A receipt's lifecycle only: the operations own the effects, the machine owns which transitions are legal.
 * `proposed → approved → sent → received`, and any state that has not delivered may be revoked or expire. Replaying a
 * step is harmless: a state that does not accept the event answers no state, and the caller decides what to say.
 */
const provisionMachine = setup({
  schemas: {
    events: {
      approve: noPayload,
      send: noPayload,
      receive: noPayload,
      revoke: noPayload,
      expire: noPayload,
    },
  },
}).createMachine({
  id: 'account-provisioning',
  version: '1',
  initial: 'proposed',
  states: {
    proposed: { on: { approve: { target: 'approved' }, revoke: { target: 'revoked' }, expire: { target: 'expired' } } },
    approved: { on: { send: { target: 'sent' }, revoke: { target: 'revoked' }, expire: { target: 'expired' } } },
    sent: { on: { receive: { target: 'received' }, revoke: { target: 'revoked' }, expire: { target: 'expired' } } },
    received: { type: 'final' },
    revoked: { type: 'final' },
    expired: { type: 'final' },
  },
})

export type ProvisionEvent = 'approve' | 'send' | 'receive' | 'revoke' | 'expire'

const decodeState = Schema.decodeUnknownOption(ProvisionState)

/** The state one event moves a receipt to, or null when its current state does not accept that event. */
export const provisionStep = (state: ProvisionState, event: ProvisionEvent): ProvisionState | null => {
  const snapshot = provisionMachine.resolveState({ value: state })
  if (!snapshot.can({ type: event })) return null
  const [next] = provisionMachine.transition(snapshot, { type: event })
  const decoded = decodeState(next.value)
  return decoded._tag === 'Some' ? decoded.value : null
}
