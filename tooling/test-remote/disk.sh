# The free-disk floor of a fleet host, and who holds the space when it is reached. Two programs read this file: the test
# queue (detached-main.ts sends it in front of host.sh) and the job runner (job-runner.sh, which finds it next to itself).
# Bash 3.2 (macOS) reads it. A folder names its thread in the first line of its `.owner` file.
free_disk_mb() { df -Pm "$1" | awk 'NR==2{print $4}'; }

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
