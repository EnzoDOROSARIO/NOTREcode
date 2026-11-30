# Recorded provider rate limits

One file per provider: the 429 a provider documents, as it documents it. `rate-limit-shapes.test.ts` replays each one
from a local HTTP server through that provider's real SDK, and asserts that the fallback chain answers from the backup
model with `fallback.reason === 'rate-limited'` on the `models fallback` span.

Recorded 2026-11-30 from the published docs, no key and no request: these are the documented shapes, not a capture of a
live account. Each file names the page it came from in `source`, and the day it was read.

| File                 | Status                 | Body                                                                                                                                                                 | Headers                                                                                                                                                                                    |
| -------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `anthropic-429.json` | 429 `rate_limit_error` | [Errors](https://docs.claude.com/en/api/errors): `{"type":"error","error":{"type":"rate_limit_error","message":…},"request_id":…}`                                   | [Rate limits](https://docs.claude.com/en/api/rate-limits): `retry-after` and the twelve `anthropic-ratelimit-{requests,tokens,input-tokens,output-tokens}-{limit,remaining,reset}` headers |
| `openai-429.json`    | 429 `rate_limit_error` | [Error codes](https://platform.openai.com/docs/guides/error-codes): the 429 row "Slow down" gives `error.type: rate_limit_error`, `error.code: slow_down`            | [Rate limits](https://platform.openai.com/docs/guides/rate-limits): `Retry-After` and `x-ratelimit-*`, with the page's own sample values                                                   |
| `deepseek-429.json`  | 429                    | none: [Error codes](https://api-docs.deepseek.com/quick_start/error_codes) names the code ("429 - Rate Limit Reached") and its cause, and publishes no response body | none: [Rate Limit & Isolation](https://api-docs.deepseek.com/quick_start/rate_limit) names the status and no header                                                                        |

Three things a reader should not have to guess:

1. **A field the docs do not publish is absent.** DeepSeek documents the status and the cause of a 429 and neither a body
   nor a header, so its fixture carries an empty body and no headers. A body invented to look like OpenAI's would be a
   shape no DeepSeek page shows.
2. **`message` is a documented field with an undocumented wording.** Anthropic says an error always carries a `type` and a
   `message`, and both SDKs decode a required `message`, so each body has one; the sentence inside is illustrative (the
   OpenAI one is that page's own "Cause" line). The type and code, which is what classifies, are the documented ones.
3. **OpenAI's 429 for chat is `slow_down`, not the legacy `rate_limit_exceeded`.** That page names `rate_limit_exceeded`
   only as the pre-change code of video requests, so recording it as a chat rate limit would replay a shape OpenAI says
   it no longer sends.

The `retry-after` parse and the wait it buys are proven separately (`plugins/models/test/retry.test.ts`).
