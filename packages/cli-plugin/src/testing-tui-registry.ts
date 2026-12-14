type TuiBoot = typeof import('../../../apps/tui/test/tui-boot.ts').tuiBoot

let registered: TuiBoot | undefined

/** The TUI test boot a checkout registers once, before a plugin test drives the app's loop. */
export const registerTuiBoot = (candidate: TuiBoot): void => {
  registered = candidate
}

/** The registered TUI test boot, when a checkout loaded it. */
export const registeredTuiBoot = (): TuiBoot | undefined => registered
