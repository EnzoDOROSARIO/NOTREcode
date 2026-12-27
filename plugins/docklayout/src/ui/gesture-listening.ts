let listeners = 0

/** Whether the page's gesture listeners are attached now: they attach a moment after the press they follow. */
export const GestureListening = {
  now: () => listeners > 0,
  /** Counts one set of listeners in; the answer counts it out. */
  start: () => {
    listeners += 1
    return () => {
      listeners -= 1
    }
  },
}
