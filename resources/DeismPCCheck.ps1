# Deism Studio PC check. Runs only after you agree. Reads; changes nothing.
# Lists downloads, programs in common folders, the Recycle Bin, recently
# opened files, cheat-related addresses in browser data (only those),
# running programs and drivers, and (as administrator) the records Windows
# keeps of programs that ran and of program files deleted recently. Your user name, PC name, IP
# addresses and email addresses are taken out. The report is encrypted so
# that only the person who sent you the link can read it.
param(
  [string]$Code = '__DSPC_CODE__',
  [string]$Relay = '__DSPC_RELAY__',
  [string]$Out = '',
  [string]$Root = '',
  [switch]$Yes,
  # Started again as administrator after the person agreed (the agreement isn't asked twice).
  [switch]$Elevated
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Started from PowerShell 7, Windows PowerShell inherits 7's module folders
# and then can't load its own Get-AuthenticodeSignature. Use its own folders
# (this process only).
if ($PSVersionTable.PSVersion.Major -lt 6) {
  $env:PSModulePath = (@("$env:ProgramFiles\WindowsPowerShell\Modules", "$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules") -join ';')
}
if ($Code.StartsWith('__')) { $Code = "$env:DSPC_CODE" }
if ($Relay.StartsWith('__')) { $Relay = "$env:DSPC_RELAY" }
if (-not $Root -and $env:DSPC_ROOT) { $Root = $env:DSPC_ROOT }
if ($Code -notmatch '^([0-9a-f]{32})\.([A-Za-z0-9_-]{87})$') { Write-Host 'This PC check link is incomplete. Ask for a new one.' -ForegroundColor Red; exit 2 }
$CheckId = $Matches[1]
$OwnerPub = $Matches[2]
# No relay: the report is saved to the Desktop for you to send back.
if (-not $Out -and -not $Relay) { $Out = Join-Path ([Environment]::GetFolderPath('Desktop')) "DeismPCCheck-$($CheckId.Substring(0, 8)).dspc" }
if (-not $Out -and $Relay -notmatch '^https?://[A-Za-z0-9.:-]+$') { Write-Host 'This PC check link is incomplete. Ask for a new one.' -ForegroundColor Red; exit 2 }

function Write-Step([string]$t) { Write-Host "  - $t" }

if (-not $Yes -and -not $Elevated) {
  Write-Host ''
  Write-Host 'Deism Studio PC check' -ForegroundColor Cyan
  Write-Host ''
  Write-Host 'Someone asked you to run this check. If you agree, it will list:'
  Write-Host '  - files in Downloads, and programs on the Desktop, in Documents, Temp and AppData'
  Write-Host '  - where downloads came from (website name only)'
  Write-Host '  - the Recycle Bin, recently opened files, and files deleted since'
  Write-Host '  - cheat-related websites and searches found in your browsers (only those:'
  Write-Host '    the rest of your browsing history is not put in the report)'
  Write-Host '  - running programs and drivers'
  Write-Host '  - hardware for the DMA check: the PCI devices in the PC (names and ids), and'
  Write-Host '    only those USB devices that come with DMA cheat cards'
  Write-Host '  - as administrator: the lists Windows keeps of programs that ran (Prefetch, BAM)'
  Write-Host '    and of program and archive files deleted recently (names only)'
  Write-Host ''
  Write-Host 'It does not read the contents of your files, passwords or messages.'
  Write-Host 'Your user name, PC name, IP addresses and email addresses are removed.'
  Write-Host 'The report is encrypted; only the person who sent the link can open it.'
  Write-Host 'Nothing on this PC is changed.'
  Write-Host ''
  $a = Read-Host 'Type Y and press Enter to run the check'
  if ($a -notmatch '^[Yy]') { Write-Host 'Cancelled. Nothing was checked or sent.'; exit 1 }
}

# One step for a fuller check: started from the downloaded file and not yet administrator, ask
# Windows to run it again as administrator. Saying No there still runs the basic check here.
$selfCmd = "$env:DSPC_SELF"
$mySid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
# Started as administrator under another account (an admin typed their password): that would
# check the wrong account, so stop here and let the first window run the basic check.
if ($Elevated -and $env:DSPC_SID -and $env:DSPC_SID -ne $mySid) { exit 4 }
$adminNow = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $Yes -and -not $Elevated -and -not $Root -and -not $adminNow -and $selfCmd -match '(?i)\.cmd$' -and (Test-Path -LiteralPath $selfCmd)) {
  Write-Host ''
  Write-Host 'Windows will now ask to run it as administrator, for a fuller check.' -ForegroundColor Cyan
  Write-Host 'Choose Yes, or No for the basic check.'
  $up = $null
  try {
    $up = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList ('/d /c ""' + $selfCmd + '" elevated ' + $mySid + '"') -Verb RunAs -PassThru -ErrorAction Stop
  } catch { $up = $null }
  if ($up) {
    Write-Host 'The check is running in the administrator window.' -ForegroundColor Green
    $up.WaitForExit()
    $upCode = 0; try { $upCode = [int]$up.ExitCode } catch { }
    if ($upCode -ne 4) { exit $upCode }
    Write-Host 'That was a different Windows account, so the basic check runs here instead.' -ForegroundColor Yellow
  } else {
    Write-Host 'Running the basic check instead.'
  }
}

$started = Get-Date
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$notes = New-Object System.Collections.Generic.List[object]
$givenDir = if ($Root) { (Resolve-Path -LiteralPath $Root).Path.TrimEnd('\') } else { $env:USERPROFILE.TrimEnd('\') }
# .NET expands 8.3 short names (C:\Users\LONGNA~1) when it lists files, so
# use the long form, and take both forms out of the report.
$profileDir = [IO.Path]::GetFullPath($givenDir).TrimEnd('\')

# ---- privacy ---------------------------------------------------------------
$profileRe = (@($profileDir, $givenDir) | Select-Object -Unique | ForEach-Object { [regex]::Escape($_) }) -join '|'
$profileRe = "(?:$profileRe)"
$userName = "$env:USERNAME"
$pcName = "$env:COMPUTERNAME"
function Protect-Text([string]$s) {
  if (-not $s) { return '' }
  $s = [regex]::Replace($s, "(?i)$profileRe", '%USERPROFILE%')
  $s = [regex]::Replace($s, '(?i)\b([a-z]:\\Users\\)(?!Public\\|Default\\|All Users\\)[^\\]+', '$1[user]')
  # Paths without a drive letter (BAM's \Device\HarddiskVolumeN\Users\name\... once the device is taken off).
  $s = [regex]::Replace($s, '(?i)\\Users\\(?!Public\\|Default\\|All Users\\)[^\\]+', '\Users\[user]')
  if ($userName.Length -ge 3) { $s = [regex]::Replace($s, '(?i)' + [regex]::Escape($userName), '[user]') }
  if ($pcName.Length -ge 3) { $s = [regex]::Replace($s, '(?i)' + [regex]::Escape($pcName), '[pc]') }
  $s = [regex]::Replace($s, '\b(?:\d{1,3}\.){3}\d{1,3}\b', '[ip]')
  $s = [regex]::Replace($s, '(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b', '[email]')
  return $s
}
function Format-When($d) { if ($d -is [datetime]) { return $d.ToUniversalTime().ToString('o') } return $null }

# ---- signatures -------------------------------------------------------------
$sigCache = @{}
$sigBudget = 700
function Get-Sig([string]$path) {
  if (-not $path) { return @{ s = $null; p = $null } }
  $k = $path.ToLowerInvariant()
  if ($sigCache.ContainsKey($k)) { return $sigCache[$k] }
  $r = @{ s = $null; p = $null }
  # Checking a signature reads the whole file; big installers would take
  # minutes, and cheats and loaders are small.
  $len = try { (New-Object IO.FileInfo $path).Length } catch { -1 }
  if ($script:sigBudget -gt 0 -and $len -ge 0 -and $len -le 40MB) {
    $script:sigBudget--
    try {
      $g = Get-AuthenticodeSignature -LiteralPath $path
      $r.s = switch ("$($g.Status)") { 'Valid' { 'valid' } 'HashMismatch' { 'invalid' } 'NotTrusted' { 'invalid' } default { 'unsigned' } }
      if ($g.SignerCertificate) { if ($g.SignerCertificate.Subject -match 'CN="?([^,"]+)') { $r.p = $Matches[1] } }
    } catch { }
  }
  $sigCache[$k] = $r
  return $r
}

# ---- files --------------------------------------------------------------------
$skipDirs = @('Microsoft', 'Packages', 'Google', 'Mozilla', 'node_modules', '.git', 'Temp', 'Steam', 'steamapps', 'Epic Games', 'NVIDIA', 'NVIDIA Corporation', 'Spotify', 'Discord', 'Adobe', 'JetBrains', 'pip', 'npm-cache', 'Package Cache', 'CrashDumps', 'D3DSCache', 'Comms', 'ConnectedDevicesPlatform')
function Get-FilesIn([string]$dir, [int]$depth, [string]$match, [int]$max) {
  $found = New-Object System.Collections.Generic.List[object]
  if (-not (Test-Path -LiteralPath $dir -PathType Container)) { return ,$found }
  $stack = New-Object System.Collections.Stack
  $stack.Push(@($dir, 0))
  while ($stack.Count -gt 0 -and $found.Count -lt $max) {
    $item = $stack.Pop()
    try { $entries = (New-Object IO.DirectoryInfo $item[0]).GetFileSystemInfos() } catch { continue }
    foreach ($e in $entries) {
      if ($e -is [IO.DirectoryInfo]) {
        if ($item[1] -lt $depth -and -not ($e.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $skipDirs -notcontains $e.Name) { $stack.Push(@($e.FullName, ($item[1] + 1))) }
      } elseif (-not $match -or $e.Name -match $match) {
        $found.Add($e)
        if ($found.Count -ge $max) { break }
      }
    }
  }
  return ,$found
}
$programRe = '(?i)\.(exe|dll|sys|jar|bat|cmd|ps1|vbs|ahk|scr|msi|zip|rar|7z)$'
$signRe = '(?i)\.(exe|dll|sys|msi)$'
if ($Root) {
  $areas = @(
    @{ a = 'downloads'; d = "$profileDir\Downloads"; depth = 2; m = ''; max = 600 },
    @{ a = 'desktop'; d = "$profileDir\Desktop"; depth = 2; m = $programRe; max = 200 },
    @{ a = 'documents'; d = "$profileDir\Documents"; depth = 2; m = $programRe; max = 200 },
    @{ a = 'temp'; d = "$profileDir\Temp"; depth = 2; m = $programRe; max = 200 },
    @{ a = 'appdata'; d = "$profileDir\AppData\Roaming"; depth = 2; m = $programRe; max = 250 },
    @{ a = 'localappdata'; d = "$profileDir\AppData\Local"; depth = 2; m = $programRe; max = 250 }
  )
} else {
  $docs = [Environment]::GetFolderPath('MyDocuments')
  $desk = [Environment]::GetFolderPath('Desktop')
  $down = try { (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path } catch { "$profileDir\Downloads" }
  $areas = @(
    @{ a = 'downloads'; d = $down; depth = 2; m = ''; max = 600 },
    @{ a = 'desktop'; d = $desk; depth = 2; m = $programRe; max = 200 },
    @{ a = 'documents'; d = $docs; depth = 2; m = $programRe; max = 200 },
    @{ a = 'temp'; d = $env:TEMP; depth = 2; m = $programRe; max = 200 },
    @{ a = 'appdata'; d = $env:APPDATA; depth = 2; m = $programRe; max = 250 },
    @{ a = 'localappdata'; d = $env:LOCALAPPDATA; depth = 2; m = $programRe; max = 250 },
    @{ a = 'programdata'; d = $env:ProgramData; depth = 1; m = $programRe; max = 150 }
  )
}
Write-Host ''
Write-Host 'Checking...' -ForegroundColor Cyan
Write-Step 'Downloads and folders'
$files = New-Object System.Collections.Generic.List[object]
foreach ($ar in $areas) {
  # Look at many more than are listed, then keep the newest: a big Downloads folder
  # would otherwise give the first files found (by name), not the recent ones.
  $all = Get-FilesIn $ar.d $ar.depth $ar.m ($ar.max * 10)
  $list = @($all | Sort-Object LastWriteTime -Descending | Select-Object -First $ar.max)
  if ($all.Count -gt $ar.max) { $notes.Add("$($ar.a): $(if ($all.Count -ge $ar.max * 10) { 'over ' })$($all.Count) files; the newest $($ar.max) are listed.") }
  foreach ($f in $list) {
    $from = $null
    try {
      $z = Get-Content -LiteralPath $f.FullName -Stream Zone.Identifier -ErrorAction Stop
      $u = ($z | Where-Object { $_ -match '^(HostUrl|ReferrerUrl)=' } | Select-Object -First 1)
      if ($u) { $h = ([Uri]($u -replace '^[^=]+=', '')).Host; if ($h -and $h -notmatch '^[\d.]+$' -and $h -notmatch ':') { $from = Protect-Text ($h.ToLowerInvariant()) } }
    } catch { }
    $sig = if ($f.Name -match $signRe) { Get-Sig $f.FullName } else { @{ s = $null; p = $null } }
    $files.Add(@{ area = $ar.a; path = (Protect-Text $f.FullName); name = (Protect-Text $f.Name); size = [long]$f.Length; modified = (Format-When $f.LastWriteTime); created = (Format-When $f.CreationTime); from = $from; signed = $sig.s; publisher = $sig.p })
  }
}

Write-Step 'Recycle Bin'
$recycle = New-Object System.Collections.Generic.List[object]
if (-not $Root) {
  try {
    $bin = (New-Object -ComObject Shell.Application).NameSpace(10)
    foreach ($it in @($bin.Items() | Select-Object -First 500)) {
      $del = $null; try { $del = [datetime]$it.ExtendedProperty('System.Recycle.DateDeleted') } catch { }
      $recycle.Add(@{ name = (Protect-Text $it.Name); from = (Protect-Text "$($it.ExtendedProperty('System.Recycle.DeletedFrom'))"); deleted = (Format-When $del); size = [long]$it.Size })
    }
  } catch { $notes.Add('The Recycle Bin could not be read.') }
}

Write-Step 'Recently opened files'
$recent = New-Object System.Collections.Generic.List[object]
$recentDir = if ($Root) { "$profileDir\Recent" } else { "$env:APPDATA\Microsoft\Windows\Recent" }
try {
  $sh = New-Object -ComObject WScript.Shell
  foreach ($l in @(Get-ChildItem -LiteralPath $recentDir -Filter *.lnk -File -ErrorAction Stop | Sort-Object LastWriteTime -Descending | Select-Object -First 500)) {
    $t = ''; try { $t = $sh.CreateShortcut($l.FullName).TargetPath } catch { }
    if (-not $t) { continue }
    $recent.Add(@{ name = (Protect-Text $l.BaseName); target = (Protect-Text $t); opened = (Format-When $l.LastWriteTime); exists = [bool](Test-Path -LiteralPath $t) })
  }
} catch { if (-not $Root) { $notes.Add('Recently opened files could not be read.') } }

# ---- browsers: only addresses about cheats are kept --------------------------
# The browsers' history databases are read as raw bytes (nothing to install), which also finds
# entries deleted from history that are still in the file. Only addresses of cheat sites, sites
# with cheat words in their name, and searches for cheats go in the report; nothing else.
Write-Step 'Browsers (cheat sites and searches only)'
$browser = New-Object System.Collections.Generic.List[object]
$cheatHosts = 'unknowncheats\.me|mpgh\.net|elitepvpers\.com|guidedhacking\.com|ownedcore\.com|hackforums\.net|aimjunkies\.com|iwantcheats\.net|engineowning\.to|skycheats\.com|wallhax\.com|artificialaiming\.net|interwebz\.cc|securecheats\.com|lavicheats\.com|cheatautomation\.com|battlelog\.co|phantomoverlay\.io|ring-1\.io|veterancheats\.com|d3scene\.com|x22cheats\.com|aimware\.net|onetap\.com|neverlose\.cc|gamesense\.pub|fatality\.win|primordial\.dev|skeet\.cc|vape\.gg|cheatengine\.org|cosmocheats\.com'
$hostWords = 'cheat(?!sheet|ography)|aimbot|wallhack|triggerbot|spoofer|injector'
$queryWords = 'aimbot|wallhack|triggerbot|spoofer|injector|cheats?(?!\+?sheet|%20sheet)|esp(?:\+|%20)hack|no(?:\+|%20)recoil|unlock(?:\+|%20)all|hwid(?:\+|%20)?ban'
$urlChar = '[^\s"''<>\x00-\x1f\x7f-\xff]'
$sitePattern = "(?i)https?://(?:[a-z0-9-]+\.)*(?:$cheatHosts)(?![a-z0-9-])$urlChar{0,200}" +
  "|https?://[a-z0-9.-]*(?:$hostWords)[a-z0-9.-]*$urlChar{0,200}" +
  "|https?://[a-z0-9.-]{3,80}/$urlChar{0,120}?[?&](?:q|query|search_query|p|text|wd)=[^&#\s""'<>\x00-\x1f\x7f-\xff]{0,80}?(?:$queryWords)$urlChar{0,80}"
$siteRx = [Text.RegularExpressions.Regex]::new($sitePattern, [Text.RegularExpressions.RegexOptions]::Compiled)
$siteSeen = @{}
function Search-BrowserFile([string]$name, [string]$path) {
  $fs = $null
  try {
    $fs = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]'ReadWrite, Delete')
    $buf = New-Object byte[] (8MB)
    $enc = [Text.Encoding]::GetEncoding(28591)
    $carry = ''
    while (($n = $fs.Read($buf, 0, $buf.Length)) -gt 0) {
      $txt = $carry + $enc.GetString($buf, 0, $n)
      foreach ($m in $siteRx.Matches($txt)) {
        $u = $m.Value
        if ($u.Length -gt 220) { $u = $u.Substring(0, 220) }
        $k = "$name|$($u.ToLowerInvariant())"
        if ($siteSeen.ContainsKey($k)) { continue }
        $siteSeen[$k] = 1
        $browser.Add(@{ browser = $name; url = (Protect-Text $u) })
        if ($browser.Count -ge 300) { return }
      }
      $carry = if ($txt.Length -gt 600) { $txt.Substring($txt.Length - 600) } else { $txt }
    }
  } catch {
    $notes.Add("$name's history couldn't be read.")
  } finally { if ($fs) { $fs.Dispose() } }
}
$la = if ($Root) { "$profileDir\AppData\Local" } else { "$env:LOCALAPPDATA" }
$ra = if ($Root) { "$profileDir\AppData\Roaming" } else { "$env:APPDATA" }
$histFiles = New-Object System.Collections.Generic.List[object]
foreach ($b in @(@('Chrome', "$la\Google\Chrome\User Data"), @('Edge', "$la\Microsoft\Edge\User Data"), @('Brave', "$la\BraveSoftware\Brave-Browser\User Data"), @('Vivaldi', "$la\Vivaldi\User Data"), @('Chromium', "$la\Chromium\User Data"), @('Opera', "$ra\Opera Software\Opera Stable"), @('Opera GX', "$ra\Opera Software\Opera GX Stable"))) {
  if (-not (Test-Path -LiteralPath $b[1])) { continue }
  $dirs = @($b[1]) + @(Get-ChildItem -LiteralPath $b[1] -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'Default' -or $_.Name -like 'Profile *' } | ForEach-Object { $_.FullName })
  foreach ($d in $dirs) { foreach ($n in @('History', 'History-journal', 'History-wal')) { $p = Join-Path $d $n; if (Test-Path -LiteralPath $p -PathType Leaf) { $histFiles.Add(@($b[0], $p)) } } }
}
$ffDir = "$ra\Mozilla\Firefox\Profiles"
if (Test-Path -LiteralPath $ffDir) {
  foreach ($d in @(Get-ChildItem -LiteralPath $ffDir -Directory -ErrorAction SilentlyContinue)) {
    foreach ($n in @('places.sqlite', 'places.sqlite-wal')) { $p = Join-Path $d.FullName $n; if (Test-Path -LiteralPath $p -PathType Leaf) { $histFiles.Add(@('Firefox', $p)) } }
  }
}
foreach ($h in $histFiles) {
  if ($browser.Count -ge 300) { break }
  if ((Get-Item -LiteralPath $h[1]).Length -gt 512MB) { $notes.Add("$($h[0])'s history is over 512 MB and was skipped."); continue }
  Search-BrowserFile $h[0] $h[1]
}
$browsersFound = @($histFiles | ForEach-Object { $_[0] } | Select-Object -Unique)
if (-not $browsersFound.Count) { $notes.Add('No browser history was found.') }

$processes = New-Object System.Collections.Generic.List[object]
$drivers = New-Object System.Collections.Generic.List[object]
$dma = $null
$prefetch = $null
$bam = $null
$system = @{ os = ''; build = ''; bootTime = $null; installDate = $null }
if (-not $Root) {
  Write-Step 'Running programs'
  $seen = @{}
  foreach ($p in (Get-Process)) {
    $path = $null; try { $path = $p.Path } catch { }
    $key = if ($path) { $path.ToLowerInvariant() } else { $p.ProcessName.ToLowerInvariant() }
    if ($seen.ContainsKey($key) -or $p.Id -le 4) { continue }
    $seen[$key] = 1
    $sig = Get-Sig $path
    $processes.Add(@{ name = (Protect-Text "$($p.ProcessName).exe"); path = (Protect-Text "$path"); signed = $sig.s; publisher = $sig.p })
  }

  Write-Step 'Drivers'
  try {
    foreach ($d in (Get-CimInstance Win32_SystemDriver -Filter "State='Running'")) {
      $dp = "$($d.PathName)" -replace '^\\\?\?\\', '' -replace '^(?i)\\SystemRoot', $env:SystemRoot
      if ($dp -match '^(?i)system32\\') { $dp = "$env:SystemRoot\$dp" }
      $sig = Get-Sig $dp
      $drivers.Add(@{ name = (Protect-Text "$($d.Name)"); path = (Protect-Text $dp); signed = $sig.s; publisher = $sig.p })
    }
  } catch { $notes.Add('Drivers could not be listed.') }

  # >>> dma-scan (Deism Studio also runs this part on its own for its DMA check page)
  # DMA check: every PCI device Windows knows (connected now or before), and only those USB
  # devices that ship on DMA cards or flash them. Other USB devices are left out: their names
  # can be personal ("Sam's phone"). Instance ids are not sent (USB ones hold serial numbers).
  Write-Step 'Hardware (DMA check)'
  $dma = @{ devices = (New-Object System.Collections.Generic.List[object]); dmaProtection = $null; vbsRunning = $null }
  $dmaUsb = '^(0403:601[EF]|1A86:55D[BDE])$'
  $dmaName = '(?i)xilinx|fpga|pcileech|screamer|squirrel|leet ?dma|captain ?dma|enigma|dma ?card|kmbox'
  try {
    $pnp = @(Get-PnpDevice -ErrorAction Stop | Where-Object { $_.InstanceId -match '^(?i)(PCI\\VEN_|USB\\VID_)' -and $_.InstanceId -notmatch '(?i)&MI_' })
    $keep = New-Object System.Collections.Generic.List[object]
    foreach ($d in $pnp) {
      $id = "$($d.InstanceId)"
      $nm = "$($d.FriendlyName)"
      if ($id -match '^(?i)PCI\\VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})(?:&SUBSYS_([0-9A-F]{8}))?') { $bus = 'pci'; $ven = $Matches[1].ToUpperInvariant(); $dv = $Matches[2].ToUpperInvariant(); $sub = "$($Matches[3])".ToUpperInvariant() }
      elseif ($id -match '^(?i)USB\\VID_([0-9A-F]{4})&PID_([0-9A-F]{4})') {
        $bus = 'usb'; $ven = $Matches[1].ToUpperInvariant(); $dv = $Matches[2].ToUpperInvariant(); $sub = ''
        if ("$($ven):$($dv)" -notmatch $dmaUsb -and $nm -notmatch $dmaName) { continue }
      } else { continue }
      $keep.Add(@($d, @{ bus = $bus; name = (Protect-Text $nm); cls = "$($d.Class)"; ven = $ven; dev = $dv; subsys = $sub; problem = [int]$d.ConfigManagerErrorCode; driver = "$($d.Service)"; present = [bool]$d.Present; firstInstall = $null; lastArrival = $null; lastRemoval = $null }))
      if ($keep.Count -ge 400) { break }
    }
    $byId = @{}
    foreach ($k in $keep) { $byId["$($k[0].InstanceId)".ToLowerInvariant()] = $k[1] }
    if ($keep.Count) {
      $keyMap = @{ DEVPKEY_Device_FirstInstallDate = 'firstInstall'; DEVPKEY_Device_LastArrivalDate = 'lastArrival'; DEVPKEY_Device_LastRemovalDate = 'lastRemoval' }
      try {
        foreach ($p in @(Get-PnpDeviceProperty -InstanceId @($keep | ForEach-Object { $_[0].InstanceId }) -KeyName @($keyMap.Keys) -ErrorAction SilentlyContinue)) {
          $row = $byId["$($p.InstanceId)".ToLowerInvariant()]
          if ($row -and $p.Data -is [datetime]) { $row[$keyMap["$($p.KeyName)"]] = Format-When $p.Data }
        }
      } catch { }
    }
    foreach ($k in $keep) { $dma.devices.Add($k[1]) }
  } catch { $notes.Add('Hardware for the DMA check could not be listed.') }
  try {
    $dg = Get-CimInstance -Namespace 'root\Microsoft\Windows\DeviceGuard' -ClassName Win32_DeviceGuard -ErrorAction Stop
    $dma.dmaProtection = [bool](@($dg.AvailableSecurityProperties) -contains 3)
    $dma.vbsRunning = ([int]$dg.VirtualizationBasedSecurityStatus -eq 2)
  } catch { }
  # <<< dma-scan

  Write-Step 'Programs that ran (Prefetch, BAM)'
  try {
    $pf = @(Get-ChildItem -LiteralPath "$env:SystemRoot\Prefetch" -Filter *.pf -File -ErrorAction Stop | Sort-Object LastWriteTime -Descending | Select-Object -First 1500)
    $prefetch = New-Object System.Collections.Generic.List[object]
    foreach ($f in $pf) { $prefetch.Add(@{ name = (Protect-Text $f.Name); lastRun = (Format-When $f.LastWriteTime) }) }
  } catch { $notes.Add('Prefetch needs administrator.') }
  try {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $key = Get-Item -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\bam\State\UserSettings\$sid" -ErrorAction Stop
    $bam = New-Object System.Collections.Generic.List[object]
    # BAM names the disk by its device number; the file still exists if it's on any fixed drive.
    $fixedDrives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady } | ForEach-Object { $_.Name.TrimEnd('\') })
    foreach ($n in $key.GetValueNames()) {
      if ($n -notmatch '^\\Device\\') { continue }
      $v = $key.GetValue($n)
      $when = $null
      if ($v -is [byte[]] -and $v.Length -ge 8) { try { $when = Format-When ([datetime]::FromFileTimeUtc([BitConverter]::ToInt64($v, 0))) } catch { } }
      $rest = $n -replace '^\\Device\\HarddiskVolume\d+', ''
      $there = $false
      if ($rest -match '^\\') { foreach ($dl in $fixedDrives) { if (Test-Path -LiteralPath "$dl$rest" -PathType Leaf) { $there = $true; break } } } else { $there = $true }
      $bam.Add(@{ path = (Protect-Text $rest); lastRun = $when; exists = $there })
      if ($bam.Count -ge 800) { break }
    }
  } catch { $notes.Add('BAM needs administrator.') }

  try {
    $os = Get-CimInstance Win32_OperatingSystem
    $system = @{ os = "$($os.Caption)"; build = "$($os.BuildNumber)"; bootTime = (Format-When $os.LastBootUpTime); installDate = (Format-When $os.InstallDate) }
  } catch { }
} else {
  $notes.Add('Test run on a sample folder.')
}

# ---- files deleted recently (administrator) ----------------------------------
# The drive's change journal (fsutil, read-only) records deletions for the last days or weeks,
# depending on how busy the drive is. Only names of programs, scripts and archives are kept.
$deleted = $null
$usnFile = if ($Root) { "$env:DSPC_USN_FILE" } else { '' }
if (($isAdmin -and -not $Root) -or ($usnFile -and (Test-Path -LiteralPath $usnFile))) {
  Write-Step 'Files deleted recently'
  $deleted = New-Object System.Collections.Generic.List[object]
  $delLatest = @{}
  $proc = $null
  $reader = $null
  try {
    if ($usnFile) { $reader = New-Object IO.StreamReader($usnFile) }
    else {
      $psi = New-Object Diagnostics.ProcessStartInfo
      $psi.FileName = "$env:SystemRoot\System32\fsutil.exe"
      $psi.Arguments = "usn readjournal $env:SystemDrive csv"
      $psi.UseShellExecute = $false
      $psi.RedirectStandardOutput = $true
      $psi.CreateNoWindow = $true
      $proc = [Diagnostics.Process]::Start($psi)
      $reader = $proc.StandardOutput
    }
    $wantRe = '(?i)\.(exe|dll|sys|jar|bat|cmd|ps1|vbs|ahk|scr|msi|zip|rar|7z|pf)"?,'
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $lines = 0
    while ($null -ne ($line = $reader.ReadLine())) {
      $lines++
      if (($lines % 20000) -eq 0 -and $sw.Elapsed.TotalSeconds -gt 90) { $notes.Add('The list of deleted files was cut short after 90 seconds.'); break }
      if ($line -notmatch $wantRe) { continue }
      # Usn, "File name", name length, Reason #, Reason, "Time stamp", ...
      $f = $line -split ',(?=(?:[^"]*"[^"]*")*[^"]*$)'
      if ($f.Count -lt 6) { continue }
      $reason = 0L
      try { $reason = [Convert]::ToInt64($f[3].Trim(), 16) } catch { continue }
      if (-not ($reason -band 0x200)) { continue } # USN_REASON_FILE_DELETE
      $nm = $f[1].Trim().Trim('"')
      if (-not $nm) { continue }
      $when = $null
      try { $when = Format-When ([datetime]::Parse($f[5].Trim().Trim('"'))) } catch { }
      $delLatest[$nm.ToLowerInvariant()] = @{ name = $nm; deleted = $when }
    }
    foreach ($d in @($delLatest.Values | Sort-Object { "$($_.deleted)" } -Descending | Select-Object -First 600)) {
      $deleted.Add(@{ name = (Protect-Text $d.name); deleted = $d.deleted })
    }
  } catch {
    $deleted = $null
    $notes.Add('Deleted files could not be listed.')
  } finally {
    if ($proc -and -not $proc.HasExited) { try { $proc.Kill() } catch { } }
    if ($reader) { $reader.Dispose() }
  }
}

$report = @{
  v = 1; checkId = $CheckId; createdAt = (Format-When (Get-Date)); durationMs = [long]((Get-Date) - $started).TotalMilliseconds
  admin = [bool]$isAdmin; system = $system; notes = $notes; files = $files; recycle = $recycle; recent = $recent
  processes = $processes; drivers = $drivers; prefetch = $prefetch; bam = $bam
  browser = $browser; browsers = $browsersFound; deleted = $deleted; dma = $dma
}

# ---- encrypt ----------------------------------------------------------------
Write-Step 'Encrypting the report'
$sb = New-Object Text.StringBuilder
function Add-Json($v) {
  if ($null -eq $v) { [void]$sb.Append('null'); return }
  if ($v -is [psobject]) { $v = $v.psobject.BaseObject }
  if ($v -is [bool]) { [void]$sb.Append($(if ($v) { 'true' } else { 'false' })); return }
  if ($v -is [int] -or $v -is [long] -or $v -is [double]) { [void]$sb.Append([string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0}', $v)); return }
  if ($v -is [string]) {
    [void]$sb.Append('"')
    foreach ($ch in $v.ToCharArray()) {
      $n = [int]$ch
      if ($ch -eq '"') { [void]$sb.Append('\"') } elseif ($ch -eq '\') { [void]$sb.Append('\\') } elseif ($n -lt 32 -or $n -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $n)) } else { [void]$sb.Append($ch) }
    }
    [void]$sb.Append('"'); return
  }
  if ($v -is [Collections.IDictionary]) {
    [void]$sb.Append('{'); $first = $true
    foreach ($key in $v.Keys) { if (-not $first) { [void]$sb.Append(',') }; $first = $false; Add-Json ([string]$key); [void]$sb.Append(':'); Add-Json $v[$key] }
    [void]$sb.Append('}'); return
  }
  if ($v -is [Collections.IEnumerable]) {
    [void]$sb.Append('['); $first = $true
    foreach ($x in $v) { if (-not $first) { [void]$sb.Append(',') }; $first = $false; Add-Json $x }
    [void]$sb.Append(']'); return
  }
  Add-Json ([string]$v)
}
Add-Json $report
$json = [Text.Encoding]::UTF8.GetBytes($sb.ToString())
$ms = New-Object IO.MemoryStream
$gz = New-Object IO.Compression.GZipStream($ms, [IO.Compression.CompressionMode]::Compress)
$gz.Write($json, 0, $json.Length); $gz.Close()
$plain = $ms.ToArray()

$p64 = $OwnerPub.Replace('-', '+').Replace('_', '/')
$p64 += '=' * ((4 - $p64.Length % 4) % 4)
$pub = [Convert]::FromBase64String($p64)
$blob = New-Object byte[] 72
([byte[]](0x45, 0x43, 0x4B, 0x31, 0x20, 0, 0, 0)).CopyTo($blob, 0)
[Array]::Copy($pub, 1, $blob, 8, 64)
$peer = [Security.Cryptography.CngKey]::Import($blob, [Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
$eph = New-Object Security.Cryptography.ECDiffieHellmanCng 256
$eph.KeyDerivationFunction = [Security.Cryptography.ECDiffieHellmanKeyDerivationFunction]::Hash
$eph.HashAlgorithm = [Security.Cryptography.CngAlgorithm]::Sha256
$k = $eph.DeriveKeyMaterial($peer)
$hk = New-Object Security.Cryptography.HMACSHA256 (, $k)
$encKey = $hk.ComputeHash([Text.Encoding]::ASCII.GetBytes('enc'))
$macKey = $hk.ComputeHash([Text.Encoding]::ASCII.GetBytes('mac'))
$aes = [Security.Cryptography.Aes]::Create()
$aes.Mode = [Security.Cryptography.CipherMode]::CBC
$aes.Padding = [Security.Cryptography.PaddingMode]::PKCS7
$aes.Key = $encKey
$aes.GenerateIV()
$ct = $aes.CreateEncryptor().TransformFinalBlock($plain, 0, $plain.Length)
$ephBlob = $eph.PublicKey.ToByteArray()
$body = New-Object IO.MemoryStream
$body.Write([Text.Encoding]::ASCII.GetBytes('DSPC1'), 0, 5)
$body.WriteByte(4)
$body.Write($ephBlob, 8, 64)
$body.Write($aes.IV, 0, 16)
$body.Write($ct, 0, $ct.Length)
$bodyBytes = $body.ToArray()
$mac = (New-Object Security.Cryptography.HMACSHA256 (, $macKey)).ComputeHash($bodyBytes)
$sealed = New-Object byte[] ($bodyBytes.Length + 32)
$bodyBytes.CopyTo($sealed, 0)
$mac.CopyTo($sealed, $bodyBytes.Length)

if ($Out) {
  [IO.File]::WriteAllBytes($Out, $sealed)
  Write-Host ''
  Write-Host "Saved the encrypted report to $Out" -ForegroundColor Green
  if (-not $Relay -and -not $Yes) {
    Write-Host 'Send that file to the person who asked for the check.'
    $null = Read-Host 'Press Enter to close'
  }
  exit 0
}

Write-Step 'Sending'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $null = Invoke-RestMethod -Method Post -Uri "$Relay/r/$CheckId" -Body ([Convert]::ToBase64String($sealed)) -ContentType 'text/plain' -UseBasicParsing -TimeoutSec 120
  Write-Host ''
  Write-Host 'Done. The report was sent. You can close this window.' -ForegroundColor Green
  $code = 0
} catch {
  $save = Join-Path ([Environment]::GetFolderPath('Desktop')) "DeismPCCheck-$($CheckId.Substring(0, 8)).dspc"
  try { [IO.File]::WriteAllBytes($save, $sealed) } catch { }
  Write-Host ''
  Write-Host "The report couldn't be sent ($($_.Exception.Message))." -ForegroundColor Yellow
  Write-Host "It was saved, encrypted, to $save - send that file instead."
  $code = 3
}
if (-not $Yes) { $null = Read-Host 'Press Enter to close' }
exit $code
