/**
 * How the test queue's client reaches a host. The first call opens the connection and the later ones of every workspace on
 * this machine go through it, so a call costs one round trip instead of a new handshake. The shared connection ends by
 * itself after ten idle minutes, and within 15 s when the network under it froze. A host that takes no further session on
 * it (`MaxSessions`) gets a connection of its own: ssh falls back without a word from us.
 */
export const sshArgs = (sshTarget: string, command: string, connectSeconds: number): ReadonlyArray<string> => [
  '-T',
  ...[
    'BatchMode=yes',
    `ConnectTimeout=${String(connectSeconds)}`,
    'ForwardAgent=no',
    'ControlMaster=auto',
    'ControlPersist=600',
    'ControlPath=~/.ssh/notrecode-test-%C',
    'ServerAliveInterval=5',
    'ServerAliveCountMax=3',
  ].flatMap(option => ['-o', option]),
  '--',
  sshTarget,
  command,
]
