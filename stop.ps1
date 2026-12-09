[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$entryPoint = Join-Path $PSScriptRoot 'start.ps1'
if (-not (Test-Path -LiteralPath $entryPoint -PathType Leaf)) {
    throw 'start.ps1 was not found. Run stop.ps1 from the AgriRent repository checkout.'
}

& $entryPoint -Action Stop
