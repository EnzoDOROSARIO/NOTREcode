# Is someone playing on this Windows PC? Read by play-watch.sh, which starts it
# from Linux and decides. Nothing is installed, no admin rights are needed.
#
# Every 30 seconds one line: FULLSCREEN LOAD INPUT_AGE
#   FULLSCREEN  1 when a program fills the screen, else 0
#   LOAD        graphics load in percent since the line before
#   INPUT_AGE   seconds since the last key, mouse or controller input
# or "unknown" when Windows does not answer. It reads numbers only, never the
# name or the window of a program.
$ErrorActionPreference = 'Stop'
$every = 30
(Get-Process -Id $PID).PriorityClass = 'BelowNormal'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PlayWatch {
  [StructLayout(LayoutKind.Sequential)]
  struct LastInput { public uint size; public uint time; }
  [StructLayout(LayoutKind.Sequential)]
  struct Pad { public uint packet; public ulong buttons; public uint sticks; }
  [StructLayout(LayoutKind.Sequential)]
  struct Item { public IntPtr name; public uint status; public double value; }

  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  [DllImport("xinput1_4.dll")] static extern uint XInputGetState(uint pad, out Pad state);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
  static extern uint PdhOpenQueryW(string source, IntPtr user, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode)]
  static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr user, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll")]
  static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint size, out uint count, IntPtr items);

  static IntPtr query, counter;
  static readonly uint[] packets = new uint[4];
  static uint padTime;
  static bool padSeen;

  static uint Now() { return unchecked((uint)Environment.TickCount); }

  static void Check(uint code) {
    if (code != 0) throw new InvalidOperationException("pdh " + code.ToString("x"));
  }

  public static void Open() {
    Check(PdhOpenQueryW(null, IntPtr.Zero, out query));
    Check(PdhAddEnglishCounterW(query, @"\GPU Engine(*engtype_3D)\Utilization Percentage", IntPtr.Zero, out counter));
    Check(PdhCollectQueryData(query));
    Controllers();
  }

  // The load of all programs together, as the average since the last call.
  static double Load() {
    Check(PdhCollectQueryData(query));
    uint size = 0, count;
    uint code = PdhGetFormattedCounterArrayW(counter, 0x200, ref size, out count, IntPtr.Zero);
    if (code != 0x800007D2) Check(code);
    if (size == 0) throw new InvalidOperationException("no graphics counter");
    IntPtr items = Marshal.AllocHGlobal((int)size);
    try {
      Check(PdhGetFormattedCounterArrayW(counter, 0x200, ref size, out count, items));
      double sum = 0;
      int width = Marshal.SizeOf(typeof(Item));
      for (int i = 0; i < count; i++) {
        Item item = (Item)Marshal.PtrToStructure(new IntPtr(items.ToInt64() + (long)i * width), typeof(Item));
        // A program that just started or ended has no value yet.
        if (item.status <= 1) sum += item.value;
      }
      return sum;
    } finally { Marshal.FreeHGlobal(items); }
  }

  // Windows does not count a controller as input. Its packet number changes
  // with every button and stick movement.
  static void Controllers() {
    for (uint i = 0; i < 4; i++) {
      Pad pad;
      if (XInputGetState(i, out pad) != 0 || pad.packet == packets[i]) continue;
      packets[i] = pad.packet;
      padTime = Now();
      padSeen = true;
    }
  }

  public static string Line() {
    int state;
    if (SHQueryUserNotificationState(out state) != 0) return "unknown";
    LastInput input = new LastInput();
    input.size = (uint)Marshal.SizeOf(typeof(LastInput));
    if (!GetLastInputInfo(ref input)) return "unknown";
    uint age = unchecked(Now() - input.time);
    Controllers();
    if (padSeen) age = Math.Min(age, unchecked(Now() - padTime));
    // 2 a program fills the screen, 3 a full-screen game, 4 a presentation,
    // 7 a full-screen Store app.
    bool full = state == 2 || state == 3 || state == 4 || state == 7;
    return (full ? 1 : 0) + " " + (int)Math.Round(Load()) + " " + age / 1000;
  }
}
'@

[PlayWatch]::Open()
while ($true) {
  Start-Sleep -Seconds $every
  try { $line = [PlayWatch]::Line() } catch { $line = 'unknown' }
  # Fails when nobody reads any more, which ends this program.
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}
