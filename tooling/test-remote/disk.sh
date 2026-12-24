# What both queues of a fleet host ask alike: the free-disk floor, who holds the space when it is reached, the free memory, and
# whether the gate that left a file still runs. Two programs read this file: the test queue (detached-main.ts sends it in front of
# host.sh) and the job runner (job-runner.sh, which finds it next to itself). Bash 3.2 (macOS) reads it. A folder names its
# thread in the first line of its `.owner` file.

# Does the process that wrote FILE with its number still run? One that started after the file was written only has the number
# again: a Mac that starts a thousand processes a second gives each number out about once a minute. `ps` has no start time
# that both systems print alike, so the age counts, and 5 s are left for the clocks.
writer_lives() { # FILE PID
  case ${2:-} in '' | *[!0-9]*) return 1;; esac
  kill -0 "$2" 2>/dev/null && ps -o etime= -p "$2" | perl -e '
    my @s = stat $ARGV[0]; my ($days, @t) = (<STDIN> // "") =~ /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/;
    exit 1 if !@s || !@t; $_ //= 0 for $days, @t;
    exit(($days * 86400 + $t[0] * 3600 + $t[1] * 60 + $t[2]) + 5 < time - $s[9])' "$1"
}
# The processes that have NAME=VALUE in their environment, whoever their parent is and whatever session they are in: a
# typecheck starts one of its own, so the end of a run's process group does not reach it (cachyos, 2026-12-24: one held 3 GB
# beside two landing gates after its job was cut). The caller must not have the variable exported itself.
marked() {
  if [ -d /proc/self ]; then grep -lzxF -- "$1" /proc/[0-9]*/environ 2>/dev/null | cut -d/ -f3
  else local all; all=$(ps -axEww -o pid=,command=); awk -v mark=" $1 " 'index($0 " ", mark) {print $1}' <<<"$all"; fi
}
end_marked() { # NAME=VALUE
  local left; left=$(marked "$1"); [ -n "$left" ] || return 0
  kill -TERM $left 2>/dev/null
  for _ in 1 2 3; do sleep 1; left=$(marked "$1"); [ -n "$left" ] || return 0; done
  kill -KILL $left 2>/dev/null; return 0
}
free_disk_mb() { df -Pm "$1" | awk 'NR==2{print $4}'; }
# Megabytes the kernel can hand out without swapping.
free_memory_mb() { # [PROC]
  if [ -r "${1:-/proc}/meminfo" ]; then awk '/^MemAvailable/{print int($2/1024)}' "${1:-/proc}/meminfo"
  else vm_stat | awk '/page size/{p=$8} /Pages (free|inactive|speculative|purgeable)/{gsub("\\.","",$NF); s+=$NF} END{print int(s*p/1048576)}'; fi
}
# Short of memory, the kernel ends the program with the highest score. A user's desktop and services have 200 and what ssh
# starts has 0, so on 2026-12-24 a gate and three runs took cachyos' memory and the kernel ended the desktop. A run and a job
# say this score of themselves, a landing gate 500 (land-git.sh, land-shard/host-slice.ts): runs go first, then a gate.
run_kill_score=800

# What deleting each folder would give back, the largest first: a file with a second name elsewhere (a package from the pnpm
# store) gives nothing. It counts for at most 8 s, the newest folder first, and one answer serves two minutes of refusals.
disk_holders() {
  local scratch=$HOME/fleet/scratch kept=${XDG_CACHE_HOME:-$HOME/.cache}/notrecode/disk-holders
  mkdir -p -- "${kept%/*}"
  if [ -z "$(find "$kept" -mmin -2 2>/dev/null)" ]; then
    { ls -1dt "$scratch"/*/ "$scratch"/speed/*/ 2>/dev/null || :; } | grep -vxF "$scratch/speed/" |
      nice -n 19 perl -MFile::Find -e '
        my ($end, $left, @held) = (time + 8, 0);
        while (my $dir = <STDIN>) {
          chomp $dir; $dir =~ s{/$}{};
          if (time >= $end) { $left++; next }
          my $mb = 0;
          eval { find({ no_chdir => 1, wanted => sub {
            die "late\n" if time >= $end;
            my @s = lstat $_; $mb += $s[12] / 2048 if @s && (-d _ || $s[3] == 1);
          } }, $dir) };
          my $owner = ""; if (open my $f, "<", "$dir/.owner") { $owner = <$f> // ""; $owner =~ s/[^\w:.-]//g }
          push @held, [$mb, sprintf("  %s%d MB  %s  (%s)", $@ ? "at least " : "", $mb, $dir, $owner || "owner not recorded")];
        }
        my @first = sort { $b->[0] <=> $a->[0] } @held;
        print "$_->[1]\n" for grep { defined } @first[0 .. 5];
        print "  and $left older folders nobody counted\n" if $left;
      ' >"$kept.$$"
    mv -- "$kept.$$" "$kept"
  fi
  cat -- "$kept"
}

disk_refusal() { # FREE_MB FLOOR_MB
  echo "$1 MB of disk free, and nothing starts under $2 MB. What the largest folders hold:"
  disk_holders
  echo "Delete what is yours there, or ask the owner of a folder."
}
