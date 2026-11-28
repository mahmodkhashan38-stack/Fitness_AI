<#
.SYNOPSIS
  Points backend/.env at a separate development database (never the production one).

.DESCRIPTION
  Replaces MONGODB_URI in backend/.env with a connection string for a restricted Atlas database
  user (readWrite on the development database only), on the same cluster host that backend/.env
  already uses. The password is read as hidden input and is never printed, logged or stored
  anywhere but backend/.env (git-ignored). The previous connection string is removed from the file.

  Create the database user in Atlas first (see README, "Development database").

.EXAMPLE
  .\scripts\use-dev-database.ps1 -UserName fitness-ai-dev
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$UserName,
  [string]$DatabaseName = 'fitness_ai_dev',
  # Only needed when backend/.env has no mongodb+srv connection string yet.
  [string]$ClusterHost
)
$ErrorActionPreference = 'Stop'

$productionDatabase = 'fitness_ai'
if ($DatabaseName -notmatch '^[A-Za-z0-9_-]{1,38}$') { throw 'DatabaseName may contain only letters, digits, "_" and "-".' }
if ($DatabaseName -eq $productionDatabase) { throw "Refusing to use '$productionDatabase': that is the production database." }
if ($UserName -notmatch '^[A-Za-z0-9._-]{1,64}$') { throw 'UserName may contain only letters, digits, ".", "_" and "-".' }

$envFile = Join-Path (Split-Path -Parent $PSScriptRoot) 'backend\.env'
if (-not (Test-Path $envFile)) { throw 'backend\.env not found. Copy backend\.env.example to backend\.env first.' }
$lines = [System.IO.File]::ReadAllLines($envFile)
$index = -1
for ($i = 0; $i -lt $lines.Length; $i++) { if ($lines[$i] -match '^\s*MONGODB_URI\s*=') { $index = $i; break } }

if (-not $ClusterHost) {
  if ($index -ge 0 -and $lines[$index] -match '@([A-Za-z0-9.-]+\.mongodb\.net)') { $ClusterHost = $Matches[1] }
  else { throw 'No Atlas cluster host found in backend\.env. Pass -ClusterHost <cluster-host>.mongodb.net.' }
}
if ($ClusterHost -notmatch '^[A-Za-z0-9.-]+\.mongodb\.net$') { throw 'ClusterHost must look like <name>.<id>.mongodb.net.' }

$secure = Read-Host "Password of the Atlas user '$UserName' (input hidden)" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  if ([string]::IsNullOrEmpty($plain)) { throw 'No password entered.' }
  $uri = 'mongodb+srv://{0}:{1}@{2}/{3}?retryWrites=true&w=majority&appName=fitness-ai-dev' -f `
    [Uri]::EscapeDataString($UserName), [Uri]::EscapeDataString($plain), $ClusterHost, $DatabaseName
  $line = "MONGODB_URI=$uri"
  if ($index -ge 0) { $lines[$index] = $line } else { $lines += $line }
  # UTF-8 without a byte order mark: a BOM would corrupt the first variable name for Node.
  [System.IO.File]::WriteAllLines($envFile, $lines, (New-Object System.Text.UTF8Encoding($false)))
}
finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $plain = $null; $uri = $null; $line = $null
}

Write-Host "backend\.env now uses database '$DatabaseName' as user '$UserName' on the same cluster."
Write-Host 'The previous connection string was removed from the file. Restart the API (npm run dev in backend).'
