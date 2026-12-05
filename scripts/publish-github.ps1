<#
  One-time GitHub setup for Deism Studio (run after `gh auth login`):
    powershell -ExecutionPolicy Bypass -File scripts\publish-github.ps1
  1. Uses your GitHub *noreply* address for commits in this repo only
     (your real email is never published).
  2. Links auto-update to github.com/<you>/<repo> in electron-builder.yml.
  3. Commits, creates the PUBLIC repo and pushes.
  4. Tags v<version> so GitHub Actions builds and publishes the first release.
#>
param([string]$RepoName = 'deism-studio')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

gh auth status 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Not signed in. Run: gh auth login' }
$login = (gh api user --jq .login).Trim()
$id = (gh api user --jq .id).Trim()
if (-not $login) { throw 'Could not read your GitHub username.' }

git config user.name $login
git config user.email "$id+$login@users.noreply.github.com"

$yml = Get-Content electron-builder.yml -Raw
if ($yml -notmatch '(?m)^publish:') {
  $yml = $yml.TrimEnd() + "`n# Auto-update source (GitHub Releases)`npublish:`n  provider: github`n  owner: $login`n  repo: $RepoName`n  releaseType: release`n"
  [IO.File]::WriteAllText((Resolve-Path electron-builder.yml), $yml, (New-Object Text.UTF8Encoding($false)))
}

git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
  git commit -m "Deism Studio $((Get-Content package.json -Raw | ConvertFrom-Json).version)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
}

gh repo view "$login/$RepoName" 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  gh repo create $RepoName --public --source . --remote origin --push --description 'Deism Studio - equalizer, game profiles and PC tuning for Windows'
} else {
  if (-not (git remote 2>$null | Select-String -Quiet '^origin$')) { git remote add origin "https://github.com/$login/$RepoName.git" }
  git push -u origin main
}

$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
git tag "v$version" 2>$null
git push origin "v$version"
Write-Host "`nDone. Repo: https://github.com/$login/$RepoName"
Write-Host "The release build is running: https://github.com/$login/$RepoName/actions"
Write-Host "Future updates: npm run release"
