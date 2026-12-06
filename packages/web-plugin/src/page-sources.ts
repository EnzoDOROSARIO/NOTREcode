import { Effect, Stream } from 'effect'
import type { KernelClient } from './client.ts'
import type { IslandModule, IslandParams } from './island.ts'
import type { OperationFormComponent } from './operation-form.ts'
import type { SettingsFormComponent } from './settings-form.ts'

/**
 * What a plugin's view reads from the page it is drawn in, named by the shell once at boot (`page-registry.ts`): the
 * slot items a view draws inside itself, and the turns a thread list follows. One small module, since the page's entry
 * carries it.
 */

/** The page registry as a view drawing slots reads it. */
export interface SlotSource {
  /**
   * The items of one slot that draw for `params`, settled in their declared order: the page leaves out an item whose
   * `when` does not hold for them (`SlotItem.when`) before its code loads.
   */
  readonly ordered: (slot: string, params: Readonly<Record<string, string>>) => ReadonlyArray<{ readonly id: string }>
  readonly load: (slot: string, id: string) => Promise<IslandModule<unknown, KernelClient | IslandParams> | undefined>
  /** Increments on every registration change; `subscribe` calls back after each. */
  readonly version: () => number
  readonly subscribe: (listener: () => void) => () => void
}

let slots: SlotSource = { ordered: () => [], load: () => Promise.resolve(undefined), version: () => 0, subscribe: () => () => undefined }

export const pageSlots = {
  ordered: (slot: string, params: Readonly<Record<string, string>>) => slots.ordered(slot, params),
  version: () => slots.version(),
  provide: (next: SlotSource): void => {
    slots = next
  },
}

/** The registry the shell named, for `slot-items.ts`: its own module, so the page's entry carries none of the drawing. */
export const slotSource = (): SlotSource => slots

/**
 * One step of a turn as a thread list reads it: the thread, what it is doing now (`running`, `waiting` on a person, or
 * `null` once the turn ended) and whether the step changes the list itself (a thread's first step lists it, a finished
 * turn moves its age and place). The shell reduces `agent.events` to these, so a plugin's list needs no agent contract.
 * A type only: the page's entry carries no Schema for it; a view decodes nothing, the shell built each step.
 */
export interface TurnStep {
  readonly threadId: string
  readonly state: 'running' | 'waiting' | null
  readonly refresh: boolean
}

type Steps = () => Stream.Stream<TurnStep, unknown, KernelClient>

let turnSteps: Steps = () => Stream.empty

/** The page's turn steps: the shell names the source once at boot; before that, and outside a page, there are none. */
export const pageTurns = {
  steps: Stream.suspend(() => turnSteps()),
  provide: (steps: Steps): void => {
    turnSteps = steps
  },
}

/**
 * Saves the arrangement the page shows as this device's layout now, not after the layout's save delay, and answers the
 * device id it is stored under (`docklayout.get`), `''` when the page keeps none in the kernel (a guest). A view that reads
 * the stored layout (Settings › Export carries it) asks first, so it reads what the person sees even when they never moved
 * a panel. Outside a page, and before the shell names it, nothing is saved.
 */
let layoutSave: Effect.Effect<string, unknown, KernelClient> = Effect.succeed('')

export const pageLayout = {
  save: Effect.suspend(() => layoutSave),
  provide: (save: typeof layoutSave): void => {
    layoutSave = save
  },
}

/**
 * Settings' one renderer (`settings-form.ts`), named by the shell at boot and loaded with the first form a view draws.
 * Outside a page nothing names it, and a form shows its load failure.
 */
let settingsForm = (): Promise<SettingsFormComponent> => Promise.reject(new Error('settings form'))

export const pageSettingsForm = {
  load: () => settingsForm(),
  provide: (load: typeof settingsForm): void => {
    settingsForm = load
  },
}

/**
 * The palette's operation form (`operation-form.ts`), named by the shell at boot like the settings form: one form for an
 * operation's input wherever a view asks a person for one.
 */
let operationForm = (): Promise<OperationFormComponent> => Promise.reject(new Error('operation form'))

export const pageOperationForm = {
  load: () => operationForm(),
  provide: (load: typeof operationForm): void => {
    operationForm = load
  },
}
