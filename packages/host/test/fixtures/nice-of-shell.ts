/**
 * A shell line that prints the shell's own niceness. The kernel's record on Linux, because `ps` prints `-` there for a
 * program in the idle class; `ps` elsewhere. No single quote in it: a probe puts it inside `sh -c '…'`.
 */
export const niceOfShell = 'if [ -r /proc/$$/stat ]; then cut -d " " -f 19 "/proc/$$/stat"; else ps -o nice= -p $$; fi'
