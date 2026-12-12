/**
 * Optional capabilities, each a built-in entry the CLI can turn on. Runs/threads/usage/decisions always come from the
 * runtime. The declaration is shared with the dev web app (`@notrecode/capability-builtins`), and that module imports
 * nothing, so a command that reads the ids never loads the profile.
 */
export { capabilities, type Capability } from '@notrecode/capability-builtins'
