import { Schema } from 'effect'

/** What `plugins.builtin.usage.config` holds. */
export const UsageSettings = Schema.Struct({
  /** Growth control: old calls rolled up and copied to zstd segments by `usage.archive`. */
  archive: Schema.optionalKey(
    Schema.Struct({
      /** Calls from UTC days older than this are archived. Default 30. */
      olderThanDays: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 }))).annotate({
        description: 'Calls from UTC days older than this are archived. Default 30.',
      }),
      daily: Schema.optionalKey(Schema.Boolean).annotate({
        description: 'Archive old calls and delete them from the hot table once a day, a minute after boot. Default true.',
      }),
      refill: Schema.optionalKey(Schema.Boolean).annotate({
        description:
          'Add up again, by thread and participant, the archived days whose sums name neither yet (the Usage page says up to which day), from five minutes after boot and only while the server is quiet. It replaces the stored sums of those days and keeps the old ones: `notre usage put-back <day or month>` returns them. Turning it off stops one under way; the days done stay done. Default false.',
      }),
    }),
  ).annotate({ description: 'Growth control: old calls rolled up and copied to zstd segments by `usage.archive`.' }),
})
export type UsageSettings = typeof UsageSettings.Type
