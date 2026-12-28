/** The person a test session shows: a login name the host's own `USER` never supplies (the host's login must not reach a picture). */
export const inventedPersonEnv = { USER: 'Robin', LOGNAME: 'Robin' } as const

/** The switches every test session's server starts with, in a browser or in the test's process; a test's own `env` wins. */
export const sessionEnv = {
  ...inventedPersonEnv,
  // The suites written against the Settings dialog keep it; a test of the default passes `NOTRECODE_WEB_SETTINGS_OPENS_IN: 'tab'`.
  NOTRECODE_WEB_SETTINGS_OPENS_IN: 'overlay',
  // A fresh home's first visit would open `?setup` by itself: the suites drive the shell, and the setup test asks for it.
  NOTRECODE_WEB_SETUP_OPENS: 'never',
  // Tests import threads with fixed dates. One minute after the server starts, auto-archive would archive those older than
  // a week and close the tab under test.
  NOTRECODE_WEB_AUTO_ARCHIVE: 'off',
} as const
