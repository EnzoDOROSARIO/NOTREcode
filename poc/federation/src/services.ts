import { Context, type PubSub } from 'effect'
import type { Message, ResourceMoved } from './contracts.ts'
import type { KeyIdentity } from './identity.ts'
import type { Store } from './store.ts'

export type ThreadEvent = { readonly _tag: 'Appended'; readonly message: Message } | { readonly _tag: 'Moved'; readonly error: ResourceMoved }

/** The services one installation provides to its plugins once, when it creates its kernel. */
export class ThreadStore extends Context.Service<ThreadStore, Store>()('poc-federation/ThreadStore') {}

export class LocalInstallation extends Context.Service<LocalInstallation, { readonly identity: KeyIdentity; readonly url: string }>()(
  'poc-federation/LocalInstallation',
) {}

export class ThreadEvents extends Context.Service<ThreadEvents, PubSub.PubSub<ThreadEvent>>()('poc-federation/ThreadEvents') {}
