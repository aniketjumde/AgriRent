[CmdletBinding()]
param(
    [switch]$InstallMissingTools,
    [switch]$AllowRemoteDatabaseMigrations,
    [switch]$UseConfiguredDatabase
)

$ErrorActionPreference = 'Stop'
$entryPoint = Join-Path $PSScriptRoot 'start.ps1'
if (-not (Test-Path -LiteralPath $entryPoint -PathType Leaf)) {
    throw 'start.ps1 was not found. Run restart.ps1 from the AgriRent repository checkout.'
}

$parameters = @{ Action = 'Restart' }
if ($InstallMissingTools) { $parameters['InstallMissingTools'] = $true }
if ($AllowRemoteDatabaseMigrations) { $parameters['AllowRemoteDatabaseMigrations'] = $true }
if ($UseConfiguredDatabase) { $parameters['UseConfiguredDatabase'] = $true }
& $entryPoint @parameters
