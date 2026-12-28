import { Context } from 'effect'
import type { HttpClient } from 'effect/http'

/**
 * The HTTP client the host provides for plugins in place of their own: `ProfileOptions.httpClient`. A plugin that reads
 * this service takes its requests from the host; any other `HttpClient.HttpClient` in the context is not it.
 */
export class HostHttpClient extends Context.Service<HostHttpClient, HttpClient.HttpClient>()('notrecode/runtime/HostHttpClient') {}
