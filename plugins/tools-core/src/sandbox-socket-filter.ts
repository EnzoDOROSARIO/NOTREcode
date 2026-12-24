/**
 * The system-call filter the Linux sandbox runs a command under. A read-only disk does not stop a program from connecting
 * to a socket on it, and behind Docker's, a bus's or the Nix daemon's a service writes for whoever asks. So a command
 * cannot make a local (`AF_UNIX`) socket at all; an internet socket, a pipe and a `socketpair` stay.
 */

/** One classic BPF instruction: code, jump when true, jump when false, operand. */
type Instruction = readonly [code: number, whenTrue: number, whenFalse: number, operand: number]

/** What `linux/bpf_common.h` calls these: load a word, jump on equal, jump on greater or equal, return. */
const load = 0x20
const jumpEqual = 0x15
const jumpAtLeast = 0x35
const answer = 0x06

/** Offsets in `struct seccomp_data`. */
const numberOffset = 0
const architectureOffset = 4
const firstArgumentOffset = 16

const allow = 0x7f_ff_00_00
/** The call fails with `EPERM`, "Operation not permitted". */
const refuse = 0x00_05_00_01
const killProcess = 0x80_00_00_00

const localFamily = 1
/** The same on every architecture. A ring makes sockets without the `socket` call; Node and others do without one. */
const ioUringSetup = 425
/** x86-64's second table of the same calls (x32), whose numbers start here: refused whole. */
const secondTable = 0x40_00_00_00

/**
 * The machines the filter was run on, by `Host.arch`: the kernel's name for the architecture and its number of `socket`.
 * A wrong number here would refuse nothing and look the same, so a machine is added with a run of
 * `test/sandbox.system.test.ts` on it.
 */
const machines = new Map([['x64', { architecture: 0xc0_00_00_3e, socket: 41 }]])

const instructions = (machine: { readonly architecture: number; readonly socket: number }): ReadonlyArray<Instruction> => [
  [load, 0, 0, architectureOffset],
  // A program of another architecture (32-bit) numbers its calls otherwise.
  [jumpEqual, 1, 0, machine.architecture],
  [answer, 0, 0, killProcess],
  [load, 0, 0, numberOffset],
  [jumpAtLeast, 5, 0, secondTable],
  [jumpEqual, 4, 0, ioUringSetup],
  [jumpEqual, 0, 2, machine.socket],
  [load, 0, 0, firstArgumentOffset],
  [jumpEqual, 1, 0, localFamily],
  [answer, 0, 0, allow],
  [answer, 0, 0, refuse],
]

const octal = (byte: number) => `\\${byte.toString(8).padStart(3, '0')}`

/** `struct sock_filter`, little-endian: 16 bits, two bytes, 32 bits. */
const encode = ([code, whenTrue, whenFalse, operand]: Instruction) =>
  [code & 0xff, code >>> 8, whenTrue, whenFalse, operand & 0xff, (operand >>> 8) & 0xff, (operand >>> 16) & 0xff, operand >>> 24].map(octal).join('')

/** The filter for one `Host.arch` as a `printf` format, or nothing where it was never run. */
export const socketFilter = (arch: string): string | undefined => {
  const machine = machines.get(arch)

  return machine === undefined ? undefined : instructions(machine).map(encode).join('')
}
