import { assert, describe, it } from '@effect/vitest'
import { AssistScopes } from '../src/index.ts'

describe('help-session scopes', () => {
  it('nests read ⊂ files ⊂ shell, so a narrower scope is never a surprise', () => {
    for (const id of AssistScopes.operations('read')) assert.isTrue(AssistScopes.operations('files').has(id), `files keeps read's ${id}`)
    for (const id of AssistScopes.operations('files')) assert.isTrue(AssistScopes.operations('shell').has(id), `shell keeps files' ${id}`)
    assert.isTrue(AssistScopes.operations('read').size < AssistScopes.operations('files').size)
    assert.isTrue(AssistScopes.operations('files').size < AssistScopes.operations('shell').size)
  })

  it('read exposes no write and no command; files adds edits but no shell; shell adds both', () => {
    assert.isFalse(AssistScopes.operations('read').has('fs.write'))
    assert.isFalse(AssistScopes.operations('read').has('shell.run'))
    assert.isTrue(AssistScopes.operations('files').has('fs.write'))
    assert.isTrue(AssistScopes.operations('files').has('fs.applyPatch'))
    assert.isFalse(AssistScopes.operations('files').has('shell.run'))
    assert.isFalse(AssistScopes.operations('files').has('processes.start'))
    assert.isTrue(AssistScopes.operations('shell').has('shell.run'))
    assert.isTrue(AssistScopes.operations('shell').has('processes.stop'))
  })

  it('classifies by the operation kind, so every query and subscription is a read whatever family it belongs to', () => {
    assert.isTrue(AssistScopes.isRead({ kind: 'query' }))
    assert.isTrue(AssistScopes.isRead({ kind: 'subscription' }))
    assert.isFalse(AssistScopes.isRead({ kind: 'mutation' }))
  })

  it('the guard covers exactly the operations a scope can expose, never the whole registry', () => {
    assert.deepStrictEqual([...AssistScopes.assisted].sort(), [...AssistScopes.operations('shell')].sort())
    assert.isFalse(AssistScopes.assisted.has('plugins.install'), 'a help session never grants plugin administration')
    assert.isFalse(AssistScopes.assisted.has('threads.create'))
  })

  it('names the account-level cost of shell on the consent screen, and the limits of the narrower scopes', () => {
    assert.include(AssistScopes.describe('read'), 'changes nothing')
    assert.include(AssistScopes.describe('files'), 'under the workspace root')
    assert.include(AssistScopes.describe('shell'), 'your whole user account')
  })
})
