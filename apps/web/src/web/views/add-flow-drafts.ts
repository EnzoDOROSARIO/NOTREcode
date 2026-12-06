import { Schema } from 'effect'

/**
 * What a person typed in the new-thread page's small add-flows (Add a machine…, Clone a repository…), kept by the page
 * while their popover is closed so the next open restores it (owner round 37 #7). Its own module so the page's model
 * names them without loading the lazy popovers.
 */
export const AddMachineDraft = Schema.Struct({ address: Schema.String, code: Schema.String, name: Schema.String })
export type AddMachineDraft = typeof AddMachineDraft.Type

export const emptyMachineDraft: AddMachineDraft = { address: '', code: '', name: '' }

/** The repository, and the folder only when the person typed it (`''` names it after the repository again). */
export const CloneDraft = Schema.Struct({ source: Schema.String, destination: Schema.String })
export type CloneDraft = typeof CloneDraft.Type

export const emptyCloneDraft: CloneDraft = { source: '', destination: '' }
