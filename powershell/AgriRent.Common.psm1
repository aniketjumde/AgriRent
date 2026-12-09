Set-StrictMode -Version 2.0

function Test-AgriRentWindows {
    return ($env:OS -eq 'Windows_NT' -or [System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
}

function Get-AgriRentDotEnvValues {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Files,
        [string]$Prefix,
        [string[]]$Names
    )

    $values = @{}
    foreach ($file in $Files) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            continue
        }

        foreach ($rawLine in [System.IO.File]::ReadAllLines($file)) {
            $line = $rawLine.Trim()
            if (-not $line -or $line.StartsWith('#')) {
                continue
            }
            if ($line -match '^(?i:export)\s+') {
                $line = $line -replace '^(?i:export)\s+', ''
            }

            $equalsAt = $line.IndexOf('=')
            if ($equalsAt -lt 1) {
                continue
            }

            $name = $line.Substring(0, $equalsAt).Trim()
            if ($name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
                continue
            }
            if ($Prefix -and -not $name.StartsWith($Prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
                continue
            }
            if ($Names -and $name -notin $Names) {
                continue
            }
            if ($values.ContainsKey($name)) {
                continue
            }

            # A process-level setting always wins, including an intentionally empty value.
            if ($null -ne [System.Environment]::GetEnvironmentVariable($name, 'Process')) {
                continue
            }

            $value = $line.Substring($equalsAt + 1).Trim()
            if ($value.Length -ge 2) {
                $first = $value[0]
                $last = $value[$value.Length - 1]
                if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
                    $value = $value.Substring(1, $value.Length - 2)
                }
            }
            $values[$name] = $value
        }
    }

    return $values
}

function Get-AgriRentSetting {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name,
        [Parameter(Mandatory = $true)]
        [AllowEmptyString()]
        [string]$DefaultValue,
        [hashtable]$DotEnvValues = @{}
    )

    $processValue = [System.Environment]::GetEnvironmentVariable($Name, 'Process')
    if ($null -ne $processValue) {
        return $processValue
    }
    if ($DotEnvValues.ContainsKey($Name)) {
        return [string]$DotEnvValues[$Name]
    }
    return $DefaultValue
}

function Invoke-AgriRentNativeCommand {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$Executable,
        [string[]]$Arguments = @(),
        [string]$WorkingDirectory,
        [hashtable]$EnvironmentOverrides = @{},
        [string[]]$ClearEnvironmentVariables = @(),
        [Parameter(Mandatory = $true)]
        [string]$Purpose
    )

    $restore = @{}
    $environmentNames = @($EnvironmentOverrides.Keys) + @($ClearEnvironmentVariables)
    foreach ($name in ($environmentNames | Select-Object -Unique)) {
        $restore[$name] = [System.Environment]::GetEnvironmentVariable([string]$name, 'Process')
    }

    $locationChanged = $false
    $previousErrorActionPreference = $ErrorActionPreference
    try {
        if ($WorkingDirectory) {
            Push-Location -LiteralPath $WorkingDirectory
            $locationChanged = $true
        }
        foreach ($name in $ClearEnvironmentVariables) {
            [System.Environment]::SetEnvironmentVariable($name, $null, 'Process')
        }
        foreach ($name in $EnvironmentOverrides.Keys) {
            [System.Environment]::SetEnvironmentVariable([string]$name, [string]$EnvironmentOverrides[$name], 'Process')
        }

        # Windows PowerShell 5.1 promotes native stderr to error records. Keep
        # harmless tool warnings from aborting the install before exit-code validation.
        $ErrorActionPreference = 'Continue'
        & $Executable @Arguments
        $nativeExitCode = $LASTEXITCODE
        $ErrorActionPreference = $previousErrorActionPreference
        if ($nativeExitCode -ne 0) {
            throw "$Purpose failed with exit code $nativeExitCode."
        }
    }
    finally {
        $ErrorActionPreference = $previousErrorActionPreference
        foreach ($name in $restore.Keys) {
            [System.Environment]::SetEnvironmentVariable([string]$name, $restore[$name], 'Process')
        }
        if ($locationChanged) {
            Pop-Location
        }
    }
}

function Resolve-AgriRentExecutable {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$NameOrPath
    )

    $candidate = [System.Environment]::ExpandEnvironmentVariables($NameOrPath.Trim().Trim('"'))
    if (-not $candidate) {
        return $null
    }

    if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        return [System.IO.Path]::GetFullPath((Resolve-Path -LiteralPath $candidate).Path)
    }

    $command = Get-Command -Name $candidate -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        if ($command.Source) {
            return [System.IO.Path]::GetFullPath($command.Source)
        }
        return [System.IO.Path]::GetFullPath($command.Path)
    }
    return $null
}

function Get-AgriRentFileSetHash {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string[]]$Files
    )

    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($file in $Files) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Required dependency manifest is missing: $file"
        }
        $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
        $parts.Add(([System.IO.Path]::GetFileName($file) + ':' + $hash))
    }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes(($parts -join "`n"))
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        return ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }
}

function Invoke-WithAgriRentEnvironment {
    [CmdletBinding()]
    param(
        [hashtable]$EnvironmentOverrides = @{},
        [string[]]$ClearEnvironmentVariables = @(),
        [Parameter(Mandatory = $true)]
        [scriptblock]$ScriptBlock
    )

    $restore = @{}
    $names = @($EnvironmentOverrides.Keys) + @($ClearEnvironmentVariables)
    foreach ($name in ($names | Select-Object -Unique)) {
        $restore[$name] = [System.Environment]::GetEnvironmentVariable([string]$name, 'Process')
    }

    try {
        foreach ($name in $ClearEnvironmentVariables) {
            [System.Environment]::SetEnvironmentVariable($name, $null, 'Process')
        }
        foreach ($name in $EnvironmentOverrides.Keys) {
            [System.Environment]::SetEnvironmentVariable([string]$name, [string]$EnvironmentOverrides[$name], 'Process')
        }
        & $ScriptBlock
    }
    finally {
        foreach ($name in $restore.Keys) {
            [System.Environment]::SetEnvironmentVariable([string]$name, $restore[$name], 'Process')
        }
    }
}

function New-AgriRentControlMutex {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$RootDirectory,
        [int]$WaitSeconds = 10
    )

    $root = [System.IO.Path]::GetFullPath($RootDirectory).TrimEnd('\').ToLowerInvariant()
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hash = ([System.BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($root)))).Replace('-', '')
    }
    finally {
        $sha.Dispose()
    }

    $mutex = New-Object System.Threading.Mutex($false, ('Local\AgriRent-' + $hash))
    try {
        $acquired = $false
        try {
            $acquired = $mutex.WaitOne([System.TimeSpan]::FromSeconds($WaitSeconds))
        }
        catch [System.Threading.AbandonedMutexException] {
            $acquired = $true
        }
        if (-not $acquired) {
            $mutex.Dispose()
            throw "Another AgriRent start/stop/restart command is already running for this checkout."
        }
        return $mutex
    }
    catch {
        if ($mutex) {
            $mutex.Dispose()
        }
        throw
    }
}

Export-ModuleMember -Function @(
    'Test-AgriRentWindows',
    'Get-AgriRentDotEnvValues',
    'Get-AgriRentSetting',
    'Invoke-AgriRentNativeCommand',
    'Resolve-AgriRentExecutable',
    'Get-AgriRentFileSetHash',
    'Invoke-WithAgriRentEnvironment',
    'New-AgriRentControlMutex'
)
