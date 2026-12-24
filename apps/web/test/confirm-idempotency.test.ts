import { assert, describe, it } from '@effect/vitest'
import { accountsAdd } from '@notrecode/ai-accounts/contracts'
import { invitesCreate } from '@notrecode/invites/contracts'
import { leftoversAbandon, leftoversLand, leftoversRemove } from '@notrecode/leftovers/contracts'
import { runsApprove, runsReject } from '@notrecode/runs/contracts'
import { messagesSend } from '@notrecode/threads/contracts'

/**
 * Owner 2026-12-11: every confirm button must be safe against a double submit, and the server must defend too. The
 * writes a confirm in the web reaches read the caller's key, so the kernel runs a repeated submit once.
 */
describe('the writes a confirm button reaches', () => {
  it('each read the idempotency key the caller sends', () => {
    const readers = {
      'messages.send': messagesSend.idempotencyKey?.({ thread: 't', parts: [], idempotencyKey: 'k' }, {}),
      'runs.approve': runsApprove.idempotencyKey?.({ runId: 'r', idempotencyKey: 'k' }, {}),
      'runs.reject': runsReject.idempotencyKey?.({ runId: 'r', idempotencyKey: 'k' }, {}),
      'leftovers.land': leftoversLand.idempotencyKey?.({ ids: ['l'], confirm: true, idempotencyKey: 'k' }, {}),
      'leftovers.abandon': leftoversAbandon.idempotencyKey?.({ ids: ['l'], confirm: true, idempotencyKey: 'k' }, {}),
      'leftovers.remove': leftoversRemove.idempotencyKey?.({ ids: ['l'], confirm: true, idempotencyKey: 'k' }, {}),
      'invites.create': invitesCreate.idempotencyKey?.({ thread: 't', target: 'person', idempotencyKey: 'k' }, {}),
      'accounts.add': accountsAdd.idempotencyKey?.({ kind: 'claude', idempotencyKey: 'k' }, {}),
    }
    assert.deepStrictEqual(
      Object.entries(readers).filter(([, key]) => key !== 'k'),
      [],
    )
  })
})
