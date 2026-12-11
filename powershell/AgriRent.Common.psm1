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

function Get-AgriRentDemoEnvironmentOverrides {
    param([hashtable]$EnvironmentValues = @{})
    $values = @{}
    foreach ($name in $EnvironmentValues.Keys) { $values[$name] = $EnvironmentValues[$name] }
    # This secret is consumed only by the one-shot setup command, never by app services.
    $null = $values.Remove('AGRIRENT_DEMO_ADMIN_PASSWORD')
    # Always discard configured database values. Demo may use test-mode
    # Razorpay credentials only; never pass live keys to the isolated backend.
    foreach ($name in @('DATABASE_URL', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'DB_HOST', 'DB_PORT')) {
        $values[$name] = ''
    }
    $keyId = Get-AgriRentSetting -Name 'RAZORPAY_KEY_ID' -DefaultValue '' -DotEnvValues $EnvironmentValues
    if ($keyId.Trim().StartsWith('rzp_test_', [System.StringComparison]::Ordinal)) {
        foreach ($name in @('RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET')) {
            $values[$name] = Get-AgriRentSetting -Name $name -DefaultValue '' -DotEnvValues $EnvironmentValues
        }
    }
    else {
        foreach ($name in @('RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET')) {
            $values[$name] = ''
        }
    }
    # Override inherited test-mode/settings selection so every setup and service
    # subprocess uses the same isolated demo configuration.
    $values['AGRIRENT_TEST_MODE'] = '0'
    $values['AGRIRENT_USE_DEMO_DB'] = '1'
    $values['DJANGO_SETTINGS_MODULE'] = 'agrirent.settings'
    $values['DEBUG'] = 'True'
    $values['ALLOWED_HOSTS'] = 'localhost,127.0.0.1,[::1]'
    return $values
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
        [int[]]$AllowedExitCodes = @(0),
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
        if ($nativeExitCode -notin $AllowedExitCodes) {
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

    $candidate = $NameOrPath.Trim()
    if ($candidate.Length -ge 2) {
        $first = $candidate[0]
        $last = $candidate[$candidate.Length - 1]
        if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
            $candidate = $candidate.Substring(1, $candidate.Length - 2).Trim()
        }
    }
    $candidate = [System.Environment]::ExpandEnvironmentVariables($candidate)
    if (-not $candidate) {
        return $null
    }

    try {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            $resolvedPath = (Resolve-Path -LiteralPath $candidate -ErrorAction Stop).Path
            return [System.IO.Path]::GetFullPath($resolvedPath)
        }
    }
    catch { }

    $command = Get-Command -Name $candidate -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) {
        if ($command.Path) {
            return [System.IO.Path]::GetFullPath($command.Path)
        }
        if ($command.Source) {
            return [System.IO.Path]::GetFullPath($command.Source)
        }
    }
    return $null
}

function Add-AgriRentPythonCandidate {
    param(
        [System.Collections.Generic.List[object]]$Candidates,
        [hashtable]$Seen,
        [Parameter(Mandatory = $true)]
        [string]$NameOrPath,
        [string[]]$PrefixArguments = @(),
        [ValidateSet('Launcher', 'Executable')]
        [string]$Kind = 'Executable',
        [string]$Source = 'unknown'
    )

    try {
        $resolved = Resolve-AgriRentExecutable -NameOrPath $NameOrPath
    }
    catch {
        return
    }
    if (-not $resolved) {
        return
    }

    $prefix = @($PrefixArguments)
    $key = $resolved.ToLowerInvariant() + '|' + $Kind + '|' + ($prefix -join '|')
    if (-not $Seen.ContainsKey($key)) {
        $Seen[$key] = $true
        $Candidates.Add([pscustomobject]@{
            Executable = $resolved
            PrefixArguments = $prefix
            Kind = $Kind
            Source = $Source
        })
    }
}

function Get-AgriRentPythonRegistryExecutables {
    $executables = New-Object System.Collections.Generic.List[string]
    if (-not (Test-AgriRentWindows)) {
        return $executables.ToArray()
    }

    $hives = @(
        [Microsoft.Win32.RegistryHive]::CurrentUser,
        [Microsoft.Win32.RegistryHive]::LocalMachine
    )
    $views = @(
        [Microsoft.Win32.RegistryView]::Registry64,
        [Microsoft.Win32.RegistryView]::Registry32
    )

    foreach ($hive in $hives) {
        foreach ($view in $views) {
            $baseKey = $null
            try {
                $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
            }
            catch {
                continue
            }

            try {
                $pythonCore = $null
                try {
                    $pythonCore = $baseKey.OpenSubKey('Software\Python\PythonCore')
                }
                catch {
                    continue
                }
                if (-not $pythonCore) {
                    continue
                }

                try {
                    foreach ($versionKeyName in $pythonCore.GetSubKeyNames()) {
                        if ($versionKeyName -notmatch '^3\.(10|11|12)(?:-.*)?$') {
                            continue
                        }

                        $installPathKey = $null
                        try {
                            $installPathKey = $pythonCore.OpenSubKey(($versionKeyName + '\InstallPath'))
                            if (-not $installPathKey) {
                                continue
                            }

                            $executable = [string]$installPathKey.GetValue('ExecutablePath')
                            if (-not $executable) {
                                $installDirectory = [string]$installPathKey.GetValue('')
                                if ($installDirectory) {
                                    $executable = Join-Path $installDirectory 'python.exe'
                                }
                            }
                            if ($executable) {
                                $executable = [System.Environment]::ExpandEnvironmentVariables($executable.Trim())
                                if (Test-Path -LiteralPath $executable -PathType Leaf) {
                                    $executables.Add([System.IO.Path]::GetFullPath($executable))
                                }
                            }
                        }
                        catch { }
                        finally {
                            if ($installPathKey) { $installPathKey.Close() }
                        }
                    }
                }
                finally {
                    $pythonCore.Close()
                }
            }
            catch { }
            finally {
                if ($baseKey) { $baseKey.Close() }
            }
        }
    }

    return $executables.ToArray()
}

function Get-AgriRentPythonCandidates {
    [CmdletBinding()]
    param()

    $candidates = New-Object System.Collections.Generic.List[object]
    $seen = @{}

    # Python's launcher can select supported minor versions even when `python.exe`
    # points at a different release. Check PATH and the launcher's common locations.
    foreach ($launcherName in @('py.exe', 'py')) {
        $launcher = Resolve-AgriRentExecutable -NameOrPath $launcherName
        if ($launcher) {
            Add-AgriRentPythonCandidate -Candidates $candidates -Seen $seen -NameOrPath $launcher `
                -Kind Launcher -Source 'PATH'
            break
        }
    }

    $systemRoot = [System.Environment]::GetEnvironmentVariable('SystemRoot', 'Process')
    $localAppData = [System.Environment]::GetEnvironmentVariable('LOCALAPPDATA', 'Process')
    $programFiles = [System.Environment]::GetEnvironmentVariable('ProgramFiles', 'Process')
    $programFilesX86 = [System.Environment]::GetEnvironmentVariable('ProgramFiles(x86)', 'Process')
    $launcherPaths = @()
    if ($systemRoot) { $launcherPaths += (Join-Path $systemRoot 'py.exe') }
    if ($localAppData) { $launcherPaths += (Join-Path $localAppData 'Programs\Python\Launcher\py.exe') }
    if ($programFiles) { $launcherPaths += (Join-Path $programFiles 'Python Launcher\py.exe') }
    if ($programFilesX86) { $launcherPaths += (Join-Path $programFilesX86 'Python Launcher\py.exe') }
    foreach ($launcherPath in $launcherPaths) {
        Add-AgriRentPythonCandidate -Candidates $candidates -Seen $seen -NameOrPath $launcherPath `
            -Kind Launcher -Source 'standard launcher location'
    }

    # Search executable names on PATH, including per-minor aliases used by some installers.
    foreach ($executableName in @('python.exe', 'python3.exe', 'python3.12.exe', 'python3.11.exe', 'python3.10.exe')) {
        Add-AgriRentPythonCandidate -Candidates $candidates -Seen $seen -NameOrPath $executableName `
            -Kind Executable -Source 'PATH'
    }

    # PEP 514 registry entries cover standard Python.org installations whose
    # install directory was customized or was not added to this terminal's PATH.
    foreach ($registryExecutable in (Get-AgriRentPythonRegistryExecutables)) {
        Add-AgriRentPythonCandidate -Candidates $candidates -Seen $seen -NameOrPath $registryExecutable `
            -Kind Executable -Source 'PythonCore registry'
    }

    # Python.org's standard per-user, all-users, 32-bit, and drive-root folders.
    $searchRoots = @()
    if ($localAppData) { $searchRoots += (Join-Path $localAppData 'Programs\Python') }
    if ($programFiles) { $searchRoots += $programFiles }
    if ($programFilesX86) { $searchRoots += $programFilesX86 }
    $systemDrive = [System.Environment]::GetEnvironmentVariable('SystemDrive', 'Process')
    if ($systemDrive) { $searchRoots += ($systemDrive.TrimEnd('\') + '\') }

    $directoryNames = @()
    foreach ($minor in @(12, 11, 10)) {
        $versionTag = '3.' + [string]$minor
        $compactTag = '3' + ('{0:D2}' -f $minor)
        foreach ($architectureSuffix in @('', '-32', '-64', '-arm64')) {
            $directoryNames += ('Python' + $compactTag + $architectureSuffix)
        }
        $directoryNames += ('Python' + $versionTag)
    }

    foreach ($root in $searchRoots) {
        foreach ($directoryName in $directoryNames) {
            $pythonDirectory = Join-Path $root $directoryName
            $pythonExecutable = Join-Path $pythonDirectory 'python.exe'
            Add-AgriRentPythonCandidate -Candidates $candidates -Seen $seen -NameOrPath $pythonExecutable `
                -Kind Executable -Source 'standard installation location'
        }
    }

    return $candidates.ToArray()
}

function Refresh-AgriRentProcessPath {
    [CmdletBinding()]
    param()

    if (-not (Test-AgriRentWindows)) {
        return
    }

    $pathValues = @(
        [System.Environment]::GetEnvironmentVariable('Path', 'Process'),
        [System.Environment]::GetEnvironmentVariable('Path', 'Machine'),
        [System.Environment]::GetEnvironmentVariable('Path', 'User')
    )
    $allParts = New-Object System.Collections.Generic.List[string]
    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($pathValue in $pathValues) {
        if (-not $pathValue) { continue }
        foreach ($part in ($pathValue -split ';')) {
            $trimmed = [System.Environment]::ExpandEnvironmentVariables($part.Trim())
            if ($trimmed -and $seen.Add($trimmed)) {
                $allParts.Add($trimmed)
            }
        }
    }

    if ($allParts.Count -gt 0) {
        $env:Path = $allParts.ToArray() -join ';'
    }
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
    'Get-AgriRentDemoEnvironmentOverrides',
    'Invoke-AgriRentNativeCommand',
    'Resolve-AgriRentExecutable',
    'Get-AgriRentPythonCandidates',
    'Refresh-AgriRentProcessPath',
    'Get-AgriRentFileSetHash',
    'Invoke-WithAgriRentEnvironment',
    'New-AgriRentControlMutex'
)
