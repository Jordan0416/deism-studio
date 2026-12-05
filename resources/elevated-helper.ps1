<#
  Deism Studio elevated helper.

  Runs ONLY when the user clicks "Retry with administrator permission" after
  Windows denied a write. It executes a pre-staged plan that may touch
  exactly three paths inside the Equalizer APO config folder registered in
  HKLM\SOFTWARE\EqualizerAPO\ConfigPath:

    config.txt                       (atomic replace, hash-checked)
    DeismStudio\                     (create / remove if empty; grant the
                                      invoking user Modify so later updates
                                      need no elevation)
    DeismStudio\deism-studio.txt     (atomic write / delete, hash-checked)

  It never runs strings from the plan as commands.
#>
param(
  [Parameter(Mandatory = $true)][string]$PlanPath,
  # SHA-256 of plan.json, passed on the (elevated) command line so the plan
  # and staged files cannot be swapped after the app prepared them.
  [string]$PlanSha256,
  [switch]$TestMode
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3

$PlanPath = [IO.Path]::GetFullPath($PlanPath)
$stagingDir = Split-Path -Parent $PlanPath
$resultPath = Join-Path $stagingDir 'result.json'

function Write-Result([bool]$ok, [string]$code, [string]$message) {
  $json = @{ ok = $ok; code = $code; message = $message } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($resultPath, $json, (New-Object Text.UTF8Encoding($false)))
}

function Get-Sha([string]$path) {
  if (Test-Path -LiteralPath $path -PathType Leaf) {
    return (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  return $null
}

function Assert-Expect([string]$path, $op) {
  $cur = Get-Sha $path
  $props = $op.PSObject.Properties.Name
  if ($props -contains 'expectAbsent' -and $op.expectAbsent) {
    if ($null -ne $cur) { throw "CONFLICT: $path appeared unexpectedly" }
  } elseif ($props -contains 'expectSha256' -and $op.expectSha256) {
    if ($cur -ne $op.expectSha256) { throw "CONFLICT: $path changed since it was checked" }
  }
}

try {
  if ($PlanSha256) {
    if ($PlanSha256 -notmatch '^[a-fA-F0-9]{64}$') { throw 'Invalid plan hash' }
    if ((Get-Sha $PlanPath) -ne $PlanSha256.ToLowerInvariant()) { throw 'Plan file does not match the expected hash' }
  } elseif (-not $TestMode) {
    throw 'Plan hash is required'
  }
  $plan = [IO.File]::ReadAllText($PlanPath) | ConvertFrom-Json
  if ($plan.version -ne 1) { throw 'Unsupported plan version' }

  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

  if ($TestMode) {
    # Test mode lets automated tests exercise this script against a temp
    # folder. It is refused when elevated so it can never widen admin scope.
    if ($isAdmin) { throw 'Test mode is not allowed in an elevated session' }
    $root = [IO.Path]::GetFullPath([string]$plan.configRoot)
  } else {
    $reg = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\EqualizerAPO' -Name ConfigPath
    $root = [IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables([string]$reg.ConfigPath))
    $requested = [IO.Path]::GetFullPath([string]$plan.configRoot)
    if ($requested.TrimEnd('\') -ine $root.TrimEnd('\')) {
      throw 'Plan does not target the registered Equalizer APO config folder'
    }
  }
  if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw "Config folder not found: $root" }

  $fileTargets = @('config.txt', 'DeismStudio\deism-studio.txt')
  $dirTarget = 'DeismStudio'

  # Validate the whole plan before touching anything.
  foreach ($op in $plan.ops) {
    $t = [string]$op.target
    switch ([string]$op.type) {
      'write' {
        if ($fileTargets -notcontains $t) { throw "Write target not allowed: $t" }
        if ([string]$op.source -notmatch '^op\d{1,3}\.bin$') { throw 'Invalid staged source name' }
        $src = Join-Path $stagingDir $op.source
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) { throw 'Staged file missing' }
        if ([string]$op.sourceSha256 -notmatch '^[a-f0-9]{64}$') { throw 'Staged file hash missing' }
        if ((Get-Sha $src) -ne [string]$op.sourceSha256) { throw 'Staged file does not match the expected hash' }
      }
      'delete' { if ($t -ne 'DeismStudio\deism-studio.txt') { throw "Delete target not allowed: $t" } }
      'ensureDir' { if ($t -ne $dirTarget) { throw "Directory target not allowed: $t" } }
      'removeDirIfEmpty' { if ($t -ne $dirTarget) { throw "Directory target not allowed: $t" } }
      default { throw "Unknown operation: $($op.type)" }
    }
  }

  $sid = $null
  if ($plan.PSObject.Properties.Name -contains 'userSid' -and $plan.userSid) {
    if ([string]$plan.userSid -notmatch '^S-1-\d+(-\d+){1,14}$') { throw 'Invalid user SID' }
    $sid = [string]$plan.userSid
  }

  foreach ($op in $plan.ops) {
    $target = Join-Path $root ([string]$op.target)
    switch ([string]$op.type) {
      'ensureDir' {
        if (-not (Test-Path -LiteralPath $target -PathType Container)) {
          New-Item -ItemType Directory -Path $target | Out-Null
        }
        if ($sid) {
          & icacls.exe $target /grant "*$($sid):(OI)(CI)M" | Out-Null
          if ($LASTEXITCODE -ne 0) { throw 'Could not grant access to the Deism Studio folder' }
        }
      }
      'write' {
        Assert-Expect $target $op
        $bytes = [IO.File]::ReadAllBytes((Join-Path $stagingDir $op.source))
        $sha = [Security.Cryptography.SHA256]::Create()
        $bytesHash = -join ($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
        if ($bytesHash -ne [string]$op.sourceSha256) { throw 'Staged file changed during the operation' }
        $dir = Split-Path -Parent $target
        $tmp = Join-Path $dir ('.' + (Split-Path -Leaf $target) + '.' + [Guid]::NewGuid().ToString('N').Substring(0, 12) + '.tmp')
        try {
          [IO.File]::WriteAllBytes($tmp, $bytes)
          if (Test-Path -LiteralPath $target -PathType Leaf) {
            [IO.File]::Replace($tmp, $target, [NullString]::Value)
          } else {
            [IO.File]::Move($tmp, $target)
          }
        } finally {
          if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
        }
        if ((Get-Sha $target) -ne [string]$op.sourceSha256) { throw "Verification failed for $target" }
      }
      'delete' {
        Assert-Expect $target $op
        if (Test-Path -LiteralPath $target -PathType Leaf) { Remove-Item -LiteralPath $target -Force }
      }
      'removeDirIfEmpty' {
        if (Test-Path -LiteralPath $target -PathType Container) {
          if (-not (Get-ChildItem -LiteralPath $target -Force)) { Remove-Item -LiteralPath $target }
        }
      }
    }
  }
  Write-Result $true 'OK' 'Done'
  exit 0
} catch {
  $msg = $_.Exception.Message
  $code = 'ELEVATION_FAILED'
  if ($msg -like 'CONFLICT:*') { $code = 'CONFLICT'; $msg = $msg.Substring(9).Trim() }
  try { Write-Result $false $code $msg } catch { }
  exit 1
}
