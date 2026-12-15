import { Schema } from 'effect'

/**
 * What a person typed in Add a machine…, kept by the new-thread page while the popover is closed so the next open
 * restores it. Its own module so the page's model names it without loading the lazy popover, and a page type: the
 * thread panel keeps the draft in its own model, and a plugin's view names it without reaching the page's web-app.
 */
export const AddMachineDraft = Schema.Struct({ address: Schema.String, code: Schema.String, name: Schema.String })
export type AddMachineDraft = typeof AddMachineDraft.Type

export const emptyMachineDraft: AddMachineDraft = { address: '', code: '', name: '' }
