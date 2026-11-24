import { Schema } from 'effect'

export const Broken = Schema.TaggedError('Broken', { message: Schema.String })
