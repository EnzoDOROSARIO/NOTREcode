import { Context } from 'effect'
import type { PinRef } from './kernel-service.ts'

/** The pin of the durable run this fiber belongs to, if any. Set by the kernel for nested calls of a pinned call. */
export const CurrentPin = Context.Reference<PinRef | undefined>('notrecode/CurrentPin', { defaultValue: () => undefined })
