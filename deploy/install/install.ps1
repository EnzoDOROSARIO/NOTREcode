<#
.SYNOPSIS
Installs the `notre` Windows binary and opens the web UI's setup page. One line, no administrator, no WSL:

    irm https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/install.ps1 | iex

.DESCRIPTION
The Windows counterpart of `install.sh`, in the same order: reads `cli/latest.txt` for the newest version, downloads
`notre-windows-x64.exe`, verifies it against that version's `SHA256SUMS` and refuses on a mismatch, then installs it as
`notre.exe` in `$env:NOTRE_INSTALL_DIR` (default `%LOCALAPPDATA%\Programs\notrecode\bin`), replacing an existing one.
Re-running is the update path. A running `notre.exe` cannot be overwritten on Windows, so the old file is renamed to
`notre.old.exe` first and removed on the next run. It writes nothing outside that directory and the user `PATH` (which
it adds the directory to, saying so; `-NoPathUpdate` prints the command instead), and never asks to be elevated.

Windows on Arm runs the x64 binary through the system's emulation. Runs in Windows PowerShell 5.1 and PowerShell 7.

The release workflow publishes this file as `cli/install.ps1` and `cli/<version>/install.ps1`
(.github/workflows/release-cli.yml), beside the assets it installs. `windows.ps1` remains the WSL setup.

Environment (each one is also a parameter):
  NOTRE_INSTALL_DIR        where `notre.exe` goes (default %LOCALAPPDATA%\Programs\notrecode\bin)
  NOTRE_RELEASE_BASE_URL   the release root, no version directory (default the public mirror above)
  NOTRE_RELEASE_VERSION    install this version instead of reading `latest.txt` (`0.0.1` or `cli-v0.0.1`)
  NOTRE_NO_SETUP=1         do not start `notre setup --web`; print it as the next command
  NOTRE_SETUP=1            start it even when the session is not interactive
  CI                       set: treated as non-interactive, like -NoSetup

A machine with no release binary can run from a checkout instead: pnpm install; node apps/cli/src/main.ts setup --web
#>
[CmdletBinding()]
param(
    # Install into this directory instead of $env:NOTRE_INSTALL_DIR or %LOCALAPPDATA%\Programs\notrecode\bin.
    [string] $Dir = '',

    # Install this version instead of the newest one (`latest.txt`).
    [string] $Version = '',

    # Read the release from this root instead of the public mirror.
    [string] $BaseUrl = '',

    # Do not start `notre setup --web`; print it as the next command.
    [switch] $NoSetup,

    # Start it even when the session is not interactive.
    [switch] $Setup,

    # Do not add the directory to the user PATH; print the command that would.
    [switch] $NoPathUpdate,

    # This message.
    [switch] $Help
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$defaultBaseUrl = 'https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev'

function Write-Line([string] $Text) { Write-Host $Text }

# Every refusal says what to do next and ends the install with 1, like `install.sh`'s `die`. It never calls `exit`
# itself: under `irm … | iex` the script runs in the person's own session, which `exit` would close.
$stopMarker = 'notre-installer-stopped'
function Stop-Install([string] $Text) {
    [Console]::Error.WriteLine("notre installer: $Text")
    throw $stopMarker
}

# Run from a file (`-File install.ps1`, a test) the exit code is the process's; pasted through `iex` it is $LASTEXITCODE.
function Complete-Install([int] $Code) {
    $global:LASTEXITCODE = $Code
    if ($PSCommandPath) { exit $Code }
}

if ($Help) {
    Write-Line @'
Installs notre for Windows, verifies it against the release SHA256SUMS and opens the web UI's setup page.

  irm <release-root>/cli/install.ps1 | iex

Options (as a script: & ([scriptblock]::Create((irm <release-root>/cli/install.ps1))) -NoSetup):
  -Dir <path>         install into <path> instead of $env:NOTRE_INSTALL_DIR or %LOCALAPPDATA%\Programs\notrecode\bin
  -Version <version>  install <version> instead of the newest one (latest.txt)
  -BaseUrl <url>      read the release from <url> instead of the public mirror
  -NoSetup            do not start `notre setup --web`; print it as the next command
  -Setup              start it even when the session is not interactive
  -NoPathUpdate       do not add the directory to the user PATH; print the command that would
  -Help               this message

Re-running updates notre.exe in place. Windows x64 is covered, and Windows on Arm through x64 emulation.
'@
    Complete-Install 0
    return
}

function Install-Notre {
    if ($env:OS -ne 'Windows_NT') {
        Stop-Install 'this installer is for Windows; on macOS and Linux run: curl -fsSL <release-root>/cli/install.sh | sh'
    }

    function Get-Setting([string] $Value, [string] $Variable, [string] $Default) {
        if (-not [string]::IsNullOrWhiteSpace($Value)) { return $Value }
        $fromEnvironment = [Environment]::GetEnvironmentVariable($Variable)
        if (-not [string]::IsNullOrWhiteSpace($fromEnvironment)) { return $fromEnvironment }
        return $Default
    }

    $installDir = Get-Setting $Dir 'NOTRE_INSTALL_DIR' (Join-Path $env:LOCALAPPDATA 'Programs\notrecode\bin')
    $base = (Get-Setting $BaseUrl 'NOTRE_RELEASE_BASE_URL' $defaultBaseUrl).TrimEnd('/')
    $requestedVersion = Get-Setting $Version 'NOTRE_RELEASE_VERSION' ''
    if ($installDir.StartsWith('~')) { $installDir = Join-Path $HOME $installDir.Substring(1).TrimStart('\', '/') }

    # Windows PowerShell 5.1 negotiates TLS 1.0 by default, which the release bucket refuses.
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

    $target = 'windows-x64'
    $asset = "notre-$target.exe"

    function Get-Text([string] $Url, [string] $What) {
        try {
            return (Invoke-WebRequest -Uri $Url -UseBasicParsing).Content
        } catch {
            Stop-Install "cannot read ${Url}: $What"
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($requestedVersion)) {
        $releaseUrl = "$base/cli/$($requestedVersion -replace '^cli-v', '')/"
    } else {
        $latestUrl = "$base/cli/latest.txt"
        $latest = Get-Text $latestUrl 'check the network and any proxy settings, or pass -Version with -BaseUrl'
        if ($latest -is [byte[]]) { $latest = [Text.Encoding]::UTF8.GetString($latest) }
        $releaseUrl = "$latest".Trim()
        if ([string]::IsNullOrWhiteSpace($releaseUrl)) { Stop-Install "$latestUrl is empty: pass -Version to name a release directory" }
    }
    $releaseUrl = $releaseUrl.TrimEnd('/') + '/'
    $versionLabel = ($releaseUrl.TrimEnd('/') -split '/')[-1]

    Write-Line "installing notre $versionLabel ($target) into $installDir"

    $sums = Get-Text "${releaseUrl}SHA256SUMS" 'the release is incomplete, so nothing is installed without a checksum'
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
    $expected = ''
    foreach ($line in ("$sums" -split "`r?`n")) {
        $fields = $line.Trim() -split '\s+'
        if ($fields.Count -ge 2 -and ($fields[1] -eq $asset -or $fields[1] -eq "*$asset")) { $expected = $fields[0]; break }
    }
    if ($expected -eq '') { Stop-Install "SHA256SUMS does not list ${asset}: the release has no Windows binary yet, or -BaseUrl points at the wrong directory" }
    if ($expected -notmatch '^[0-9a-f]{64}$') { Stop-Install "SHA256SUMS lists $asset with a hash that is not 64 lowercase hex characters: the release is broken, so nothing is installed" }

    try {
        New-Item -ItemType Directory -Force -Path $installDir | Out-Null
    } catch {
        Stop-Install "cannot create ${installDir}: pass -Dir (or set NOTRE_INSTALL_DIR) to a directory you own; this installer never asks to be elevated"
    }

    $installed = Join-Path $installDir 'notre.exe'
    $previous = Join-Path $installDir 'notre.old.exe'
    # What the last update renamed aside while it ran; gone now unless that notre still runs.
    if (Test-Path $previous) { Remove-Item -Force $previous -ErrorAction SilentlyContinue }

    $current = ''
    if (Test-Path $installed) { $current = (Get-FileHash -Algorithm SHA256 -Path $installed).Hash.ToLowerInvariant() }

    if ($current -eq $expected) {
        Write-Line "notre $versionLabel is already installed at $installed and matches SHA256SUMS: nothing to download"
    } else {
        # Same directory, so the swap below is a rename: a failed download leaves the previous binary alone.
        $staged = Join-Path $installDir ".notre.$([Guid]::NewGuid().ToString('N')).exe"
        try {
            try {
                Invoke-WebRequest -Uri "${releaseUrl}${asset}" -OutFile $staged -UseBasicParsing
            } catch {
                Stop-Install "downloading ${releaseUrl}${asset} failed: check the network and any proxy settings, then run the installer again"
            }
            $actual = (Get-FileHash -Algorithm SHA256 -Path $staged).Hash.ToLowerInvariant()
            if ($actual -ne $expected) {
                Stop-Install "the downloaded $asset does not match SHA256SUMS ($actual is not $expected): nothing was installed. Run the installer again; if it keeps failing the published asset is wrong"
            }
            # Windows will not overwrite a running program, but it renames one: the old file steps aside first.
            if (Test-Path $installed) {
                try { Move-Item -Force -Path $installed -Destination $previous } catch { Stop-Install "cannot replace ${installed}: close the notre that holds it, then run the installer again" }
            }
            Move-Item -Force -Path $staged -Destination $installed
        } finally {
            if (Test-Path $staged) { Remove-Item -Force $staged -ErrorAction SilentlyContinue }
        }
        Write-Line "installed notre $versionLabel at $installed (SHA256 ok)"
    }

    # The user PATH, not the machine's: no elevation, and only this account sees the change. A new terminal reads it.
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = @("$userPath" -split ';' | Where-Object { $_ -ne '' })
    $onPath = $entries | Where-Object { $_.TrimEnd('\') -ieq $installDir.TrimEnd('\') }
    if (-not $onPath) {
        if ($NoPathUpdate) {
            Write-Line ''
            Write-Line "$installDir is not on your PATH. Add it, then open a new terminal:"
            Write-Line "  [Environment]::SetEnvironmentVariable('Path', `"$installDir;`" + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')"
        } else {
            $next = (@($installDir) + $entries) -join ';'
            [Environment]::SetEnvironmentVariable('Path', $next, 'User')
            Write-Line "added $installDir to your user PATH: a new terminal finds notre (this one now does too)"
        }
    }
    if (-not (($env:Path -split ';') | Where-Object { $_.TrimEnd('\') -ieq $installDir.TrimEnd('\') })) { $env:Path = "$installDir;$env:Path" }

    # `irm … | iex` runs in the person's own session, so it is interactive unless CI says otherwise; -NoSetup and
    # NOTRE_NO_SETUP=1 skip the setup server, -Setup and NOTRE_SETUP=1 force it.
    $interactive = [Environment]::UserInteractive -and [string]::IsNullOrWhiteSpace($env:CI)
    if ($NoSetup -or -not [string]::IsNullOrWhiteSpace($env:NOTRE_NO_SETUP)) { $interactive = $false }
    if ($Setup -or -not [string]::IsNullOrWhiteSpace($env:NOTRE_SETUP)) { $interactive = $true }

    if ($interactive) {
        Write-Line ''
        # The setup server owns the console from here: Ctrl+C stops it, and its exit code is this script's.
        & $installed setup --web | Out-Host
        return $LASTEXITCODE
    }

    Write-Line ''
    Write-Line 'next: notre setup --web   # serves the setup page and opens it in your browser'
    return 0
}

try {
    $code = Install-Notre
} catch {
    if ("$($_.Exception.Message)" -ne $stopMarker) { throw }
    $code = 1
}
Complete-Install ([int] ($code | Select-Object -Last 1))
