import { Schema } from 'effect'

export class Broken extends Schema.TaggedError<Broken>()('Broken', { message: Schema.String, hint: Schema.String }) {}
