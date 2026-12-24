import { surviveConnectReset } from '@notrecode/host/connect-reset'

/**
 * Test workers dial servers that stop under them, as our processes do, and run on the same Node: they take the same guard
 * every entry point takes. It drops one refused socket option and nothing else, so any other unhandled error still fails the run.
 */
surviveConnectReset()
