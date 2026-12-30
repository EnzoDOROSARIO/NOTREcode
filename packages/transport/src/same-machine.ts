import { loopback } from './connections.ts'

export interface Upgrade {
  readonly peer: string | undefined
  readonly headers: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
}

/** What this machine answers to: every address its interfaces hold, and the name its system reports. */
interface Machine {
  readonly addresses: ReadonlyArray<string>
  readonly hostname: string | undefined
}

/** A proxy or a tunnel sends these without the plain address of the browser it speaks for. */
const farAway = ['forwarded', 'tailscale-funnel-request', 'cf-connecting-ip', 'cf-ray'] as const

const plain = (address: string) => address.trim().replace(/^::ffff:/u, '')

const listOf = (header: string | ReadonlyArray<string> | undefined) => (header === undefined ? [] : [header].flat().join(',').split(',').map(plain))

/**
 * Whether the browser runs on this machine, under any address it may have typed: localhost, the machine's name, one of
 * its network addresses, or a name a proxy on this machine serves. Such a proxy (`tailscale serve`) dials from here for
 * every browser, near or far, so the address it forwards decides: only this machine's own ones count as here.
 *
 * One case is not seen: `ssh -L` from another machine to a local port arrives as a plain localhost request, with nothing
 * that tells the two apart. That page gets its answers uncompressed: correct, but slower over a thin line.
 */
export const onThisMachine = ({ peer, headers }: Upgrade, machine: Machine) => {
  const own = (address: string) => loopback(address) || machine.addresses.includes(address)
  if (peer === undefined || !own(plain(peer))) return false
  if (farAway.some(name => headers[name] !== undefined)) return false
  const forwarded = [...listOf(headers['x-forwarded-for']), ...listOf(headers['x-real-ip'])]
  if (forwarded.length > 0) return forwarded.every(own)
  if (headers['x-forwarded-host'] !== undefined) return false
  const name = String(headers['host'] ?? '')
    .toLowerCase()
    .replace(/:\d+$/u, '')
    .replace(/^\[(.*)\]$/u, '$1')
  const [label] = (machine.hostname ?? '').toLowerCase().split('.')
  return own(name) || (label !== undefined && label !== '' && (name === label || name === `${label}.local` || name === machine.hostname?.toLowerCase()))
}
