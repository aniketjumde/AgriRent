[CmdletBinding()]
param(
    [switch]$InstallMissingTools,
    [switch]$AllowRemoteDatabaseMigrations,
    [switch]$UseConfiguredDatabase
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$rootDirectory = [System.IO.Path]::GetFullPath($PSScriptRoot)
$commonModule = Join-Path $rootDirectory 'powershell\AgriRent.Common.psm1'
Import-Module -Name $commonModule -Force -ErrorAction Stop
$script:SensitiveEnvironmentVariables = @(
    'DJANGO_SECRET_KEY', 'SECRET_KEY', 'DATABASE_URL', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'DB_HOST', 'DB_PORT',
    'EMAIL_HOST', 'EMAIL_PORT', 'EMAIL_USE_TLS', 'EMAIL_HOST_USER', 'EMAIL_HOST_PASSWORD', 'AGRIRENT_DEMO_ADMIN_PASSWORD',
    'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
    'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_STORAGE_BUCKET'
)


function Get-PythonVersionInfo {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Executable,
        [string[]]$PrefixArguments = @()
    )

    try {
        $arguments = @($PrefixArguments) + @('--version')

        $output = & $Executable @arguments
        $exitCode = $LASTEXITCODE

        if ($exitCode -ne 0) {
            throw "Python exited with code $exitCode"
        }

        $versionText = ($output -join "`n").Trim()

        $match = [regex]::Match(
            $versionText,
            'Python\s+(\d+\.\d+\.\d+)'
        )

        if (-not $match.Success) {
            throw "Invalid Python version output: $versionText"
        }

        $version = [version]$match.Groups[1].Value

        return [pscustomobject]@{
            Executable = $Executable
            PrefixArguments = @($PrefixArguments)
            Major = $version.Major
            Minor = $version.Minor
            Patch = $version.Build
            Text = $version.ToString()
        }
    }
    catch {
        Write-Warning "Python detection failed: $($_.Exception.Message)"
        return $null
    }
}


function Test-SupportedPython {
    param([object]$PythonInfo)
    return ($null -ne $PythonInfo -and $PythonInfo.Major -eq 3 -and $PythonInfo.Minor -in @(10, 11, 12))
}

function Get-SystemPython {
    param([hashtable]$ControlValues)

    $configuredPython = Get-AgriRentSetting -Name 'AGRIRENT_PYTHON' -DefaultValue '' -DotEnvValues $ControlValues
    if ($configuredPython) {
        $explicitPath = Resolve-AgriRentExecutable -NameOrPath $configuredPython
        if (-not $explicitPath) {
            throw 'AGRIRENT_PYTHON is set, but the configured Python executable could not be found.'
        }
        $info = Get-PythonVersionInfo -Executable $explicitPath
        if ($null -eq $info) {
            throw 'AGRIRENT_PYTHON resolved to an executable, but its sys.version_info probe returned no valid version data. Ensure it points to python.exe.'
        }
        if (-not (Test-SupportedPython $info)) {
            throw "AGRIRENT_PYTHON resolved to Python $($info.Text); Python 3.10, 3.11, or 3.12 is required."
        }
        return $info
    }

    # The shared discovery helper checks py.exe, PATH, PEP 514 registry
    # entries, and standard per-user/all-users Python.org install folders.
    foreach ($candidate in (Get-AgriRentPythonCandidates)) {
        if ($candidate.Kind -eq 'Launcher') {
            foreach ($minor in @(12, 11, 10)) {
                $info = Get-PythonVersionInfo -Executable $candidate.Executable -PrefixArguments @("-3.$minor")
                if (Test-SupportedPython $info) {
                    return $info
                }
            }
            continue
        }

        $info = Get-PythonVersionInfo -Executable $candidate.Executable `
            -PrefixArguments $candidate.PrefixArguments
        if (Test-SupportedPython $info) {
            return $info
        }
    }
    return $null
}

function Get-NodeInfo {
    param([hashtable]$ControlValues)

    $configuredNode = Get-AgriRentSetting -Name 'AGRIRENT_NODE' -DefaultValue '' -DotEnvValues $ControlValues
    if ($configuredNode) {
        $nodePath = Resolve-AgriRentExecutable -NameOrPath $configuredNode
        if (-not $nodePath) {
            throw 'AGRIRENT_NODE is set, but the configured Node.js executable could not be found.'
        }
    }
    else {
        $nodePath = Resolve-AgriRentExecutable -NameOrPath 'node.exe'
    }
    if (-not $nodePath) {
        return $null
    }

    try {
        $versionOutput = & $nodePath --version 2>$null
        if ($LASTEXITCODE -ne 0) {
            return $null
        }
        $versionText = ($versionOutput | Select-Object -Last 1).ToString().Trim()
        if ($versionText -notmatch '^v?(\d+)\.(\d+)\.(\d+)') {
            return $null
        }
        $major = [int]$Matches[1]
        $minor = [int]$Matches[2]
        $patch = [int]$Matches[3]
        $supported = ($major -gt 22) -or ($major -eq 22 -and $minor -ge 12) -or ($major -eq 20 -and $minor -ge 19)
        if (-not $supported) {
            return [pscustomobject]@{
                Executable = $nodePath
                Version = $versionText
                Supported = $false
            }
        }
        return [pscustomobject]@{
            Executable = $nodePath
            Version = $versionText
            Supported = $true
        }
    }
    catch {
        return $null
    }
}

function Ensure-SystemTools {
    param(
        [hashtable]$ControlValues,
        [switch]$ForceInstall
    )

    $python = Get-SystemPython -ControlValues $ControlValues
    $node = Get-NodeInfo -ControlValues $ControlValues
    $missing = @()
    if (-not $python) { $missing += 'Python 3.10-3.12 (recommended: 3.11)' }
    if (-not $node -or -not $node.Supported) { $missing += 'Node.js 20.19+ or 22.12+ (LTS recommended)' }

    if ($missing.Count -gt 0) {
        $shouldInstall = [bool]$ForceInstall
        if (-not $shouldInstall) {
            Write-Host ''
            Write-Host 'Required toolchains not found or unsupported:' -ForegroundColor Yellow
            foreach ($item in $missing) { Write-Host "  - $item" }
            $wingetPath = Resolve-AgriRentExecutable -NameOrPath 'winget.exe'
            if (-not $wingetPath) {
                throw 'Install the required runtimes, reopen the VS Code PowerShell terminal, and run setup.ps1 again. Windows Package Manager (winget) is not available.'
            }
            try {
                $answer = Read-Host 'Install missing runtimes with winget now? [Y/N]'
                $shouldInstall = ($answer -match '^(?i:y|yes)$')
            }
            catch {
                throw 'Required runtimes are missing. Run setup.ps1 interactively or install Python and Node.js manually.'
            }
        }

        if (-not $shouldInstall) {
            throw 'Runtime installation was declined. Install Python and Node.js, then rerun setup.ps1.'
        }

        $wingetPath = Resolve-AgriRentExecutable -NameOrPath 'winget.exe'
        if (-not $wingetPath) {
            throw 'Windows Package Manager (winget) was not found. Install the required runtimes manually.'
        }
        if (-not $python) {
            Write-Host 'Installing Python 3.11 with winget...' -ForegroundColor Cyan
            # 0x8A15002B (-1978335189) means WinGet found no applicable
            # installation/update. Treat it as a possible existing install,
            # then refresh PATH and rerun the full Python discovery before failing.
            Invoke-AgriRentNativeCommand -Executable $wingetPath -Arguments @(
                'install', '--id', 'Python.Python.3.11', '--exact',
                '--accept-source-agreements', '--accept-package-agreements', '--silent'
            ) -WorkingDirectory $rootDirectory -ClearEnvironmentVariables $script:SensitiveEnvironmentVariables `
                -AllowedExitCodes @(0, -1978335189) -Purpose 'Python installation'

            Refresh-AgriRentProcessPath
            $python = Get-SystemPython -ControlValues $ControlValues
            if (-not $python) {
                throw 'Python 3.10-3.12 is still unavailable after WinGet and a PATH, launcher, registry, and standard-install-location recheck. Install a supported version manually or set AGRIRENT_PYTHON to its executable.'
            }
        }
        if (-not $node -or -not $node.Supported) {
            Write-Host 'Installing Node.js LTS with winget...' -ForegroundColor Cyan
            Invoke-AgriRentNativeCommand -Executable $wingetPath -Arguments @(
                'install', '--id', 'OpenJS.NodeJS.LTS', '--exact',
                '--accept-source-agreements', '--accept-package-agreements', '--silent'
            ) -WorkingDirectory $rootDirectory -ClearEnvironmentVariables $script:SensitiveEnvironmentVariables `
                -Purpose 'Node.js installation'
        }

        Refresh-AgriRentProcessPath
        $python = Get-SystemPython -ControlValues $ControlValues
        $node = Get-NodeInfo -ControlValues $ControlValues
        if (-not $python) {
            throw 'Python 3.10-3.12 is not available after installation and environment refresh. Install a supported version manually or set AGRIRENT_PYTHON to its executable.'
        }
        if (-not $node -or -not $node.Supported) {
            throw 'Node.js is not available after installation and environment refresh. Install Node.js 20.19+ or 22.12+, then rerun setup.ps1.'
        }
    }

    Write-Host "Python:  $($python.Text)" -ForegroundColor Green
    Write-Host "Node.js: $($node.Version)" -ForegroundColor Green
    return [pscustomobject]@{
        Python = $python
        Node = $node
    }
}

function New-LocalDjangoSecret {
    $bytes = New-Object byte[] 48
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($bytes)
    }
    finally {
        $generator.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}

function Ensure-EnvironmentFiles {
    param(
        [string]$BackendEnvironment,
        [string]$BackendTemplate,
        [string]$FrontendEnvironment,
        [string]$FrontendTemplate
    )

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    if (-not (Test-Path -LiteralPath $BackendEnvironment -PathType Leaf)) {
        if (-not (Test-Path -LiteralPath $BackendTemplate -PathType Leaf)) {
            throw "Backend environment template is missing: $BackendTemplate"
        }
        $contents = [System.IO.File]::ReadAllText($BackendTemplate)
        if ($contents.Contains('replace-with-a-secure-random-secret-key-for-local-dev')) {
            $secret = New-LocalDjangoSecret
            $contents = $contents.Replace('replace-with-a-secure-random-secret-key-for-local-dev', $secret)
        }
        [System.IO.File]::WriteAllText($BackendEnvironment, $contents, $utf8NoBom)
        Write-Host 'Created backend/.env from the template with a fresh local Django secret.' -ForegroundColor Green
    }
    else {
        Write-Host 'Using the existing backend/.env (its values are not displayed or modified).' -ForegroundColor DarkGray
    }

    if (-not (Test-Path -LiteralPath $FrontendEnvironment -PathType Leaf)) {
        if (-not (Test-Path -LiteralPath $FrontendTemplate -PathType Leaf)) {
            throw "Frontend environment template is missing: $FrontendTemplate"
        }
        [System.IO.File]::Copy($FrontendTemplate, $FrontendEnvironment)
        Write-Host 'Created frontend/.env from the template.' -ForegroundColor Green
    }
}

function Test-RemoteDatabaseConfiguration {
    param([hashtable]$EnvironmentValues)

    $databaseUrl = Get-AgriRentSetting -Name 'DATABASE_URL' -DefaultValue '' -DotEnvValues $EnvironmentValues
    $placeholderParts = @(
        'yourprojectref',
        'your-db-password',
        'replace-with-a-cryptographically',
        'postgres.yourprojectref'
    )
    foreach ($placeholder in $placeholderParts) {
        if ($databaseUrl -and $databaseUrl.IndexOf($placeholder, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $databaseUrl = ''
            break
        }
    }

    $databaseHost = ''
    if ($databaseUrl) {
        $parsed = $null
        if (-not [System.Uri]::TryCreate($databaseUrl, [System.UriKind]::Absolute, [ref]$parsed)) {
            # Treat an unparseable custom URL as external and require explicit consent.
            return $true
        }
        $databaseHost = $parsed.Host
    }
    else {
        $databaseName = Get-AgriRentSetting -Name 'DB_NAME' -DefaultValue '' -DotEnvValues $EnvironmentValues
        $databaseUser = Get-AgriRentSetting -Name 'DB_USER' -DefaultValue '' -DotEnvValues $EnvironmentValues
        if (-not $databaseName -or -not $databaseUser) {
            return $false
        }
        $databaseHost = Get-AgriRentSetting -Name 'DB_HOST' -DefaultValue '' -DotEnvValues $EnvironmentValues
    }

    if (-not $databaseHost) {
        return $false
    }
    $databaseIp = $null
    if ([System.Net.IPAddress]::TryParse($databaseHost, [ref]$databaseIp)) {
        return (-not [System.Net.IPAddress]::IsLoopback($databaseIp))
    }
    return ($databaseHost -notin @('localhost'))
}

try {
    if (-not (Test-AgriRentWindows)) {
        throw 'These PowerShell scripts are for native Windows. Keep using the existing .sh scripts on Linux/macOS.'
    }
    if ($PSVersionTable.PSVersion -lt [Version]'5.1') {
        throw 'PowerShell 5.1 or PowerShell 7+ is required.'
    }

    $backendDirectory = Join-Path $rootDirectory 'backend'
    $frontendDirectory = Join-Path $rootDirectory 'frontend'
    $backendEnvironment = Join-Path $backendDirectory '.env'
    $backendLocalEnvironment = Join-Path $backendDirectory '.env.local'
    $backendTemplate = Join-Path $backendDirectory '.env.example'
    $frontendEnvironment = Join-Path $frontendDirectory '.env'
    $frontendTemplate = Join-Path $frontendDirectory '.env.example'
    $rootEnvironment = Join-Path $rootDirectory '.env'

    if (-not (Test-Path -LiteralPath (Join-Path $backendDirectory 'manage.py') -PathType Leaf)) {
        throw 'Run setup.ps1 from the AgriRent repository checkout; backend/manage.py was not found.'
    }
    if (-not (Test-Path -LiteralPath (Join-Path $frontendDirectory 'package-lock.json') -PathType Leaf)) {
        throw 'Frontend package-lock.json is missing; cannot install the locked npm dependencies.'
    }

    Ensure-EnvironmentFiles -BackendEnvironment $backendEnvironment -BackendTemplate $backendTemplate `
        -FrontendEnvironment $frontendEnvironment -FrontendTemplate $frontendTemplate

    $controlValues = Get-AgriRentDotEnvValues -Files @($backendEnvironment, $rootEnvironment) -Prefix 'AGRIRENT_'
    $tools = Ensure-SystemTools -ControlValues $controlValues -ForceInstall:$InstallMissingTools

    $venvDirectory = Join-Path $backendDirectory '.venv'
    $venvPython = Join-Path $venvDirectory 'Scripts\python.exe'
    if (Test-Path -LiteralPath $venvDirectory -PathType Container) {
        if (-not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
            throw 'backend/.venv exists but is not a Windows virtual environment. Move it aside or remove that generated folder, then rerun setup.ps1.'
        }
        $venvInfo = Get-PythonVersionInfo -Executable $venvPython
        if (-not (Test-SupportedPython $venvInfo)) {
            throw 'backend/.venv uses an unsupported Python version. Recreate it with Python 3.10, 3.11, or 3.12.'
        }
    }
    else {
        Write-Host 'Creating the backend virtual environment...' -ForegroundColor Cyan
        $venvArguments = @($tools.Python.PrefixArguments) + @('-m', 'venv', $venvDirectory)
        Invoke-AgriRentNativeCommand -Executable $tools.Python.Executable -Arguments $venvArguments `
            -WorkingDirectory $backendDirectory -Purpose 'Python virtual environment creation'
        if (-not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
            throw 'Python reported success but backend/.venv/Scripts/python.exe was not created.'
        }
    }

    $requirements = Join-Path $backendDirectory 'requirements.txt'
    $requirementsMarker = Join-Path $venvDirectory '.agrirent-requirements.sha256'
    $requirementsHash = Get-AgriRentFileSetHash -Files @($requirements)
    $installedRequirementsHash = if (Test-Path -LiteralPath $requirementsMarker -PathType Leaf) {
        [System.IO.File]::ReadAllText($requirementsMarker).Trim()
    }
    else { '' }

    if ($installedRequirementsHash -ne $requirementsHash) {
        Write-Host 'Installing Python dependencies from backend/requirements.txt...' -ForegroundColor Cyan
        Invoke-AgriRentNativeCommand -Executable $venvPython -Arguments @('-m', 'pip', 'install', '--upgrade', 'pip') `
            -WorkingDirectory $backendDirectory -Purpose 'pip upgrade'
        Invoke-AgriRentNativeCommand -Executable $venvPython -Arguments @('-m', 'pip', 'install', '-r', $requirements) `
            -WorkingDirectory $backendDirectory -Purpose 'Python dependency installation'
        [System.IO.File]::WriteAllText($requirementsMarker, $requirementsHash + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
    }
    else {
        Write-Host 'Python dependency manifest is unchanged; skipping pip installation.' -ForegroundColor DarkGray
    }

    $npmCommand = Join-Path ([System.IO.Path]::GetDirectoryName($tools.Node.Executable)) 'npm.cmd'
    if (-not (Test-Path -LiteralPath $npmCommand -PathType Leaf)) {
        $npmCommand = Resolve-AgriRentExecutable -NameOrPath 'npm.cmd'
    }
    if (-not $npmCommand) {
        throw 'npm.cmd was not found beside Node.js or on PATH. Reinstall the Node.js LTS distribution and reopen VS Code.'
    }

    $packageManifest = Join-Path $frontendDirectory 'package.json'
    $packageLock = Join-Path $frontendDirectory 'package-lock.json'
    $nodeModules = Join-Path $frontendDirectory 'node_modules'
    $npmMarker = Join-Path $nodeModules '.agrirent-install.sha256'
    $npmHash = Get-AgriRentFileSetHash -Files @($packageManifest, $packageLock)
    $installedNpmHash = if (Test-Path -LiteralPath $npmMarker -PathType Leaf) {
        [System.IO.File]::ReadAllText($npmMarker).Trim()
    }
    else { '' }

    if ($installedNpmHash -ne $npmHash) {
        Write-Host 'Installing frontend dependencies with npm.cmd ci (uses package-lock.json)...' -ForegroundColor Cyan
        Invoke-AgriRentNativeCommand -Executable $npmCommand -Arguments @('ci', '--no-audit', '--no-fund') `
            -WorkingDirectory $frontendDirectory -Purpose 'npm dependency installation'
        if (-not (Test-Path -LiteralPath $nodeModules -PathType Container)) {
            throw 'npm completed but frontend/node_modules was not created.'
        }
        [System.IO.File]::WriteAllText($npmMarker, $npmHash + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
    }
    else {
        Write-Host 'Frontend dependency manifests are unchanged; skipping npm ci.' -ForegroundColor DarkGray
    }

    $backendEnvironmentValues = Get-AgriRentDotEnvValues -Files @($backendEnvironment, $rootEnvironment)
    $remoteDatabase = Test-RemoteDatabaseConfiguration -EnvironmentValues $backendEnvironmentValues
    $backendEnvironmentOverrides = Get-AgriRentDotEnvValues -Files @($backendEnvironment, $rootEnvironment)
    $demoAdminPassword = ''
    if (-not $UseConfiguredDatabase) {
        $adminPasswordEnvironmentValues = Get-AgriRentDotEnvValues -Files @($backendLocalEnvironment) `
            -Names @('AGRIRENT_DEMO_ADMIN_PASSWORD')
        $demoAdminPassword = Get-AgriRentSetting -Name 'AGRIRENT_DEMO_ADMIN_PASSWORD' `
            -DefaultValue '' -DotEnvValues $adminPasswordEnvironmentValues
        $adminPasswordEnvironmentValues = $null
        $backendEnvironmentOverrides = Get-AgriRentDemoEnvironmentOverrides -EnvironmentValues $backendEnvironmentOverrides
        $remoteDatabase = $false
        Write-Host 'Using the isolated local Pune demo database; live payment credentials are not used.' -ForegroundColor Cyan
    }
    else {
        $null = $backendEnvironmentOverrides.Remove('AGRIRENT_DEMO_ADMIN_PASSWORD')
    }

    Write-Host 'Running Django system checks...' -ForegroundColor Cyan
    Invoke-AgriRentNativeCommand -Executable $venvPython -Arguments @('manage.py', 'check') `
        -WorkingDirectory $backendDirectory -EnvironmentOverrides $backendEnvironmentOverrides `
        -ClearEnvironmentVariables @('AGRIRENT_DEMO_ADMIN_PASSWORD') -Purpose 'Django system check'

    if ($remoteDatabase -and -not $AllowRemoteDatabaseMigrations) {
        Write-Warning 'A non-local database is configured. For safety, no migrations were applied. After confirming this is a development/staging database, run .\setup.ps1 -AllowRemoteDatabaseMigrations to opt in.'
    }
    else {
        Write-Host 'Applying pending Django migrations...' -ForegroundColor Cyan
        Invoke-AgriRentNativeCommand -Executable $venvPython -Arguments @('manage.py', 'migrate', '--noinput') `
            -WorkingDirectory $backendDirectory -EnvironmentOverrides $backendEnvironmentOverrides `
            -ClearEnvironmentVariables @('AGRIRENT_DEMO_ADMIN_PASSWORD') -Purpose 'Django migrations'
    }

    if (-not $UseConfiguredDatabase) {
        Write-Host 'Initializing or verifying Pune demo accounts and catalog...' -ForegroundColor Cyan
        Invoke-AgriRentNativeCommand -Executable $venvPython -Arguments @('manage.py', 'reset_seed_pune_demo', '--ensure-quick-accounts') `
            -WorkingDirectory $backendDirectory -EnvironmentOverrides $backendEnvironmentOverrides `
            -ClearEnvironmentVariables @('AGRIRENT_DEMO_ADMIN_PASSWORD') -Purpose 'Pune demo verification'

        # Keep the isolated demo DB selection and sanitized settings for the
        # Admin command as well; only the one-shot password is added here.
        $adminEnvironmentOverrides = @{}
        foreach ($name in $backendEnvironmentOverrides.Keys) {
            $adminEnvironmentOverrides[$name] = $backendEnvironmentOverrides[$name]
        }
        if ($demoAdminPassword) {
            $adminEnvironmentOverrides['AGRIRENT_DEMO_ADMIN_PASSWORD'] = $demoAdminPassword
        }
        Write-Host 'Creating or verifying the local demo Admin account...' -ForegroundColor Cyan
        Invoke-AgriRentNativeCommand -Executable $venvPython -Arguments @('manage.py', 'create_demo_admin') `
            -WorkingDirectory $backendDirectory -EnvironmentOverrides $adminEnvironmentOverrides `
            -ClearEnvironmentVariables @('AGRIRENT_DEMO_ADMIN_PASSWORD') -Purpose 'Local demo Admin setup'
    }
    $demoAdminPassword = $null

    Write-Host ''
    Write-Host 'AgriRent setup completed.' -ForegroundColor Green
    Write-Host 'Start the app with: .\start.ps1'
}
catch {
    [Console]::Error.WriteLine(('AgriRent setup failed: ' + $_.Exception.Message))
    throw
}
