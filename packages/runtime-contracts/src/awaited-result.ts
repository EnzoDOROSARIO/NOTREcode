import { Context } from 'effect'

/**
 * Whether the caller's own next step reads this call's result: a program that runs a build and then a deploy
 * (`codemode.run`). A command it runs is never moved to the background, as the step after it would start too early. An
 * agent's direct call is not one: the agent reads that its command goes on, and decides.
 */
export const AwaitedResult = Context.Reference<boolean>('notrecode/AwaitedResult', { defaultValue: () => false })
