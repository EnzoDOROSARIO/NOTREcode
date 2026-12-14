import { Effect, Queue, Stream } from 'effect'

/** A Settings section that fixes something, as `page.settings.section` opens it (`section`) and its button names it. */
export interface SettingsFix {
  readonly section: string
  readonly title: string
}

/** One registered Settings section as the fix lookup reads it: its id, its title and the failures it says it fixes. */
interface FixingSection {
  readonly id: string
  readonly title: string
  readonly fixes?: ReadonlyArray<string> | undefined
}

interface SettingsFixSource {
  readonly sections: () => ReadonlyArray<FixingSection>
  /** Calls back after the sections may have changed (a plugin turned on or off); returns the stop. */
  readonly subscribe: (listener: () => void) => () => void
}

let source: SettingsFixSource = { sections: () => [], subscribe: () => () => undefined }
let detach = (): void => undefined
const listeners = new Set<() => void>()
const changed = (): void => {
  for (const listener of listeners) listener()
}

const fixOf = (need: string): SettingsFix | null => {
  const found = source.sections().find(section => section.fixes?.includes(need) === true)
  return found === undefined ? null : { section: `plugin:${found.id}`, title: found.title }
}

/**
 * The fix for `need` as the page's sections stand now, for a view drawn before the stream's first answer (the thread
 * panel's error line moves into its plugin and draws the button on the first paint).
 */
export const settingsFixNow = (need: string): SettingsFix | null => fixOf(need)

const sameFix = (left: SettingsFix | null, right: SettingsFix | null) => left?.section === right?.section && left?.title === right?.title

/**
 * The Settings sections the page registers, named by the shell once at boot (`page-registry.ts`), so a plugin's view finds
 * the section that fixes a failure (`SettingsSection.fixes`) without reading the contributions itself.
 */
export const pageSettingsFixes = {
  provide: (next: SettingsFixSource): void => {
    detach()
    source = next
    detach = next.subscribe(changed)
    changed()
  },
}

/**
 * `settingsFix(need)`: the Settings section that declares it fixes `need` (a failure's tag), or null, now and after each
 * change of the page's sections: a plugin turned on later offers its fix at once, one turned off takes it back.
 */
export const settingsFix = (need: string): Stream.Stream<SettingsFix | null> =>
  Stream.callback<SettingsFix | null>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const read = () => Queue.offerUnsafe(queue, fixOf(need))
        listeners.add(read)
        read()
        return read
      }),
      read => Effect.sync(() => listeners.delete(read)),
    ),
  ).pipe(Stream.changesWith(sameFix))
