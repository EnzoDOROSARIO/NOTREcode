import { assert, describe, it } from '@effect/vitest'
import type { Membership } from '../src/contracts.ts'
import { type DecideOptions, defaultOperationRights, emptySnapshot, Policy, type Snapshot } from '../src/policy.ts'

const member = (participant: string, role: string, options: { readonly org?: string; readonly project?: string } = {}): Membership => ({
  org: options.org ?? 'acme',
  participant,
  name: null,
  source: 'token',
  role,
  project: options.project ?? null,
  addedBy: 'root',
  addedAt: 0,
})

const snapshot: Snapshot = {
  ...emptySnapshot,
  orgs: [
    { id: 'acme', name: 'Acme', isDefault: true, createdBy: 'root', createdAt: 0 },
    { id: 'labs', name: 'Labs', isDefault: false, createdBy: 'root', createdAt: 1 },
  ],
  memberships: [member('ana', 'owner'), member('ben', 'viewer'), member('ben', 'member', { project: 'web' }), member('cleo', 'member', { org: 'labs' })],
  projects: [{ org: 'labs', project: 'research' }],
}

const base: DecideOptions = {
  snapshot,
  subject: 'ben',
  installationOwners: new Set(['root']),
  operation: 'messages.send',
  right: 'queue',
  thread: { id: 't1', project: null, createdBy: 'ana' },
  project: null,
  defaultVisibility: 'shared',
}

describe('policy', () => {
  it('requires steer to ask an advisor', () => {
    assert.strictEqual(defaultOperationRights['advisor.ask'], defaultOperationRights['agent.run'])
    const request = { ...base, operation: 'advisor.ask', right: 'steer' as const }
    assert.isFalse(Policy.decide(request).allowed)
    assert.isTrue(Policy.decide({ ...request, thread: { id: 't2', project: 'web', createdBy: 'ana' } }).allowed)
  })
  it('a project role overrides the organization role in that project only', () => {
    assert.isFalse(Policy.decide(base).allowed, 'viewer in the organization')
    assert.isTrue(Policy.decide({ ...base, thread: { id: 't2', project: 'web', createdBy: 'ana' } }).allowed, 'member in project web')
  })

  it('a claimed project follows its organization; others fall back to the default one', () => {
    const research = { id: 't3', project: 'research', createdBy: 'cleo' }
    assert.isTrue(Policy.decide({ ...base, subject: 'cleo', thread: research }).allowed)
    assert.isFalse(Policy.decide({ ...base, subject: 'ana', thread: research }).allowed, 'an acme owner is nobody in labs')
    assert.isFalse(Policy.decide({ ...base, subject: 'cleo' }).allowed, 'an unclaimed thread is in acme')
  })

  it('no organization, or an installation owner: allowed', () => {
    assert.isTrue(Policy.decide({ ...base, snapshot: emptySnapshot, subject: 'stranger' }).allowed)
    assert.isTrue(Policy.decide({ ...base, subject: 'root' }).allowed)
  })

  it('private by default keeps a thread to its creator, admins and grants', () => {
    const privately = { ...base, defaultVisibility: 'private' as const, operation: 'messages.list', right: 'read' as const }
    assert.isFalse(Policy.decide({ ...privately, thread: { id: 't4', project: 'web', createdBy: 'ana' } }).allowed)
    assert.isTrue(Policy.decide({ ...privately, thread: { id: 't4', project: 'web', createdBy: 'ben' } }).allowed, 'the creator')
    const granted: Snapshot = {
      ...snapshot,
      threads: new Map([['t4', { visibility: 'private', grants: [{ participant: 'ben', rights: ['read'], grantedBy: 'ana', at: 0 }] }]]),
    }
    assert.isTrue(Policy.decide({ ...privately, snapshot: granted, thread: { id: 't4', project: 'web', createdBy: 'ana' } }).allowed)
  })

  it('patterns match exact ids, prefixes and everything', () => {
    assert.isTrue(Policy.matches('*', 'runs.approve'))
    assert.isTrue(Policy.matches('runs.*', 'runs.approve'))
    assert.isFalse(Policy.matches('runs.*', 'runsx.approve'))
    assert.isFalse(Policy.matches('messages.list', 'messages.send'))
  })

  it('an agent decides as the person it acts for', () => {
    assert.strictEqual(
      Policy.subjectOf({ id: 'agent:a', kind: 'agent', onBehalfOf: { id: 'agent:b', kind: 'agent', onBehalfOf: { id: 'ben', kind: 'human' } } }).id,
      'ben',
    )
  })

  it('a participant another installation vouches for is its own subject', () => {
    assert.strictEqual(
      Policy.subjectOf({ id: 'did:key:bob', kind: 'human', installation: 'did:key:b', onBehalfOf: { id: 'local', kind: 'human' } }).id,
      'did:key:bob',
      'a remote chain cannot claim the local owner',
    )
    assert.strictEqual(
      Policy.subjectOf({ id: 'agent:x', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } }).id,
      'alice',
      'a local chain keeps its principal',
    )
    assert.strictEqual(
      Policy.subjectOf({ id: 'agent:x', kind: 'agent', onBehalfOf: { id: 'did:key:bob', kind: 'human', installation: 'did:key:b' } }).id,
      'did:key:bob',
      'a local agent acting for a remote human decides as that human',
    )
  })
})
