# Deism Studio PC check. Runs only after you agree. Reads; changes nothing.
# Lists downloads, programs in common folders, the Recycle Bin, recently
# opened files, running programs and drivers, and (as administrator) the
# records Windows keeps of programs that ran. Your user name, PC name, IP
# addresses and email addresses are taken out. The report is encrypted so
# that only the person who sent you the link can read it.
param(
  [string]$Code = '__DSPC_CODE__',
  [string]$Relay = '__DSPC_RELAY__',
  [string]$Out = '',
  [string]$Root = '',
  [switch]$Yes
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

if (-not $Yes) {
  Write-Host ''
  Write-Host 'Deism Studio PC check' -ForegroundColor Cyan
  Write-Host ''
  Write-Host 'Someone asked you to run this check. If you agree, it will list:'
  Write-Host '  - files in Downloads, and programs on the Desktop, in Documents, Temp and AppData'
  Write-Host '  - where downloads came from (website name only)'
  Write-Host '  - the Recycle Bin and recently opened files'
  Write-Host '  - running programs and drivers'
  Write-Host '  - as administrator: the lists Windows keeps of programs that ran (Prefetch, BAM)'
  Write-Host ''
  Write-Host 'It does not read the contents of your files, passwords, browser history or messages.'
  Write-Host 'Your user name, PC name, IP addresses and email addresses are removed.'
  Write-Host 'The report is encrypted; only the person who sent the link can open it.'
  Write-Host 'Nothing on this PC is changed.'
  Write-Host ''
  $a = Read-Host 'Type Y and press Enter to run the check'
  if ($a -notmatch '^[Yy]') { Write-Host 'Cancelled. Nothing was checked or sent.'; exit 1 }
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

$processes = New-Object System.Collections.Generic.List[object]
$drivers = New-Object System.Collections.Generic.List[object]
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
    foreach ($n in $key.GetValueNames()) {
      if ($n -notmatch '^\\Device\\') { continue }
      $v = $key.GetValue($n)
      $when = $null
      if ($v -is [byte[]] -and $v.Length -ge 8) { try { $when = Format-When ([datetime]::FromFileTimeUtc([BitConverter]::ToInt64($v, 0))) } catch { } }
      $bam.Add(@{ path = (Protect-Text ($n -replace '^\\Device\\HarddiskVolume\d+', '')); lastRun = $when })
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

$report = @{
  v = 1; checkId = $CheckId; createdAt = (Format-When (Get-Date)); durationMs = [long]((Get-Date) - $started).TotalMilliseconds
  admin = [bool]$isAdmin; system = $system; notes = $notes; files = $files; recycle = $recycle; recent = $recent
  processes = $processes; drivers = $drivers; prefetch = $prefetch; bam = $bam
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
