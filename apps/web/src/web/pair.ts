import { DeviceCredentials, type PairingLink, PairingLinks } from '@notrecode/relay/client'
import { Option, Schema } from 'effect'

/**
 * What the pairing page (`pair-page.ts`) and the entry share: the link a phone opens from `notre pair`, the device
 * credentials it keeps in `localStorage`, and the way into the app afterwards. The link's fields live in the URL
 * fragment, so the server that hosts this page never sees them.
 */
const credentialsKey = 'notrecode.relay.device'

const decodeCredentials = Schema.decodeUnknownOption(Schema.fromJsonString(DeviceCredentials))
const encodeCredentials = Schema.encodeSync(Schema.fromJsonString(DeviceCredentials))

/** The credentials this browser paired with, if any. */
const storedCredentials = (): Option.Option<DeviceCredentials> => decodeCredentials(globalThis.localStorage?.getItem(credentialsKey) ?? '')

const rememberCredentials = (credentials: DeviceCredentials): void => globalThis.localStorage.setItem(credentialsKey, encodeCredentials(credentials))

/** The pairing link in this page's fragment, if it holds one. */
const pairingLinkOf = (hash: string): Option.Option<PairingLink> => (hash.length > 1 ? PairingLinks.parse(hash) : Option.none())

/** Leaves the pairing page for the app, which connects through the relay with the stored credentials. */
const openApp = (): void => globalThis.location.assign(`${globalThis.location.pathname}?relay=1`)

export const Pairing = { linkOf: pairingLinkOf, stored: storedCredentials, remember: rememberCredentials, openApp }
