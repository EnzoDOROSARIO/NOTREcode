import { describe, expect, it } from '@effect/vitest'
import type { Thread } from '../src/contracts.ts'
import { Option } from 'effect'
import { ThreadRow } from '../src/ui/thread-list-helpers.ts'

const by = (id: string, installation: string | null): Thread['createdBy'] => ({ id, kind: 'human', installation })

const threadBy = (id: string, installation: string | null): Thread => ({
  id: `thread-${id}`,
  title: id,
  project: null,
  createdBy: by(id, installation),
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

describe('thread row creator label', () => {
  it('names who started a thread when that is not the viewer, and nothing for the viewer itself', () => {
    const mine = threadBy('owner', null)
    const remote = threadBy('mac', null)
    const foreignInstall = threadBy('other-install', 'abc')
    expect(Option.isNone(ThreadRow.creator(mine, Option.some('owner'))), 'my own thread carries no label').toBe(true)
    expect(Option.getOrThrow(ThreadRow.creator(remote, Option.some('owner'))), 'someone else is named').toBe('mac')
    expect(Option.getOrThrow(ThreadRow.creator(foreignInstall, Option.some('owner'))), 'another installation is named').toBe('other-install')
    // A page that does not know who it is (the dev transport) labels only a thread from another installation.
    expect(Option.isNone(ThreadRow.creator(remote, Option.none())), 'no viewer: a bare participant is not enough').toBe(true)
    expect(Option.getOrThrow(ThreadRow.creator(foreignInstall, Option.none()))).toBe('other-install')
  })
})

it('a root project keeps a visible label', () => {
  expect(ThreadRow.projectGroups([{ ...threadBy('root', null), project: '/' }], [])[0]?.label).toBe('/')
})
