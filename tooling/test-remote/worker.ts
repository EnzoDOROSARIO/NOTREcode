/** The worker a run enrolls when MAOCODE_TEST_REMOTE_WORKER is unset: the CachyOS VPS this harness was built against. */
export const defaultWorkerId = 'cachyos'

const workerIdPattern = /^[a-z0-9][\w-]*$/iu

/** The worker id a run enrolls, or undefined when the configured value is not one the fleet can name. */
export const parseWorkerId = (raw: string | undefined) => {
  const configured = raw?.trim() ?? ''
  if (configured === '') return defaultWorkerId
  return workerIdPattern.test(configured) ? configured : undefined
}
