set -eu
gcc -shared -fPIC poc/land-reads/probe.c -ldl -o probe.so
gcc poc/land-reads/native.c -o native
echo x >native-input
LD_PRELOAD=$PWD/probe.so ./native
strace --seccomp-bpf -f -yy -e trace=%file ./native
echo y >native-input
if LD_PRELOAD=$PWD/probe.so ./native; then exit 1; fi
echo 'mutation failed as intended'
