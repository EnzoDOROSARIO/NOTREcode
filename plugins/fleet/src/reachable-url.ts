import type { HostAddress } from '@notrecode/host'

const wildcards = ['0.0.0.0', '[::]', '::']

/** Whether an IPv4 address is in 100.64.0.0/10, where Tailscale puts a tailnet's machines. */
const onTailnet = (address: string) => {
  const [first, second] = address.split('.').map(Number)
  return first === 100 && second !== undefined && second >= 64 && second < 128
}

/**
 * The coordinator's address as another machine dials it. A coordinator listening on every interface reports `0.0.0.0`,
 * which on the other machine means that machine itself: the command that carries it gets this machine's tailnet address
 * instead, which still answers away from home, else its first network address. Any other address is kept as it is.
 */
export const reachableUrl = (url: string, addresses: ReadonlyArray<HostAddress>): string => {
  const parts = /^ws:\/\/(.+):(\d+)$/u.exec(url)
  if (parts === null || !wildcards.includes(parts[1] ?? '')) return url
  const outside = addresses.filter(entry => entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')).map(entry => entry.address)
  const address = outside.find(onTailnet) ?? outside[0]
  return address === undefined ? url : `ws://${address}:${parts[2]}`
}
