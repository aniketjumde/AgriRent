[CmdletBinding()]
param(
    [ValidateSet('Start', 'Stop', 'Restart')]
    [string]$Action = 'Start',
    [switch]$InstallMissingTools,
    [switch]$AllowRemoteDatabaseMigrations,
    [switch]$UseConfiguredDatabase
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

$rootDirectory = [System.IO.Path]::GetFullPath($PSScriptRoot)
$commonModule = Join-Path $rootDirectory 'powershell\AgriRent.Common.psm1'
Import-Module -Name $commonModule -Force -ErrorAction Stop

function ConvertTo-WindowsCommandLineArgument {
    param([AllowEmptyString()][string]$Value)

    if ($null -eq $Value) { $Value = '' }
    $builder = New-Object System.Text.StringBuilder
    [void]$builder.Append([char]34)
    $backslashCount = 0
    for ($index = 0; $index -lt $Value.Length; $index++) {
        $character = $Value[$index]
        if ([int][char]$character -eq 92) {
            $backslashCount++
            continue
        }
        if ([int][char]$character -eq 34) {
            for ($slashIndex = 0; $slashIndex -lt (2 * $backslashCount) + 1; $slashIndex++) {
                [void]$builder.Append([char]92)
            }
            [void]$builder.Append([char]34)
            $backslashCount = 0
            continue
        }
        for ($slashIndex = 0; $slashIndex -lt $backslashCount; $slashIndex++) {
            [void]$builder.Append([char]92)
        }
        $backslashCount = 0
        [void]$builder.Append($character)
    }
    for ($slashIndex = 0; $slashIndex -lt (2 * $backslashCount); $slashIndex++) {
        [void]$builder.Append([char]92)
    }
    [void]$builder.Append([char]34)
    return $builder.ToString()
}

function Get-ValidatedPort {
    param(
        [string]$Name,
        [string]$Value
    )
    if ($Value -notmatch '^\d{1,5}$') {
        throw "$Name must be an integer from 1 to 65535."
    }
    $port = [int]$Value
    if ($port -lt 1 -or $port -gt 65535) {
        throw "$Name must be an integer from 1 to 65535."
    }
    return $port
}

function Get-ValidatedHost {
    param(
        [string]$Name,
        [string]$Value
    )
    $hostValue = $Value.Trim()
    if ($hostValue.StartsWith('[') -and $hostValue.EndsWith(']')) {
        $hostValue = $hostValue.Substring(1, $hostValue.Length - 2)
    }
    if (-not $hostValue -or $hostValue -notmatch '^[A-Za-z0-9._:-]+$') {
        throw "$Name must be a hostname, IPv4 address, or IPv6 address."
    }
    return $hostValue
}

function Format-UrlHost {
    param([string]$HostValue)
    if ($HostValue.Contains(':') -and -not $HostValue.StartsWith('[')) {
        return "[$HostValue]"
    }
    return $HostValue
}

function Format-DjangoBindAddress {
    param(
        [string]$HostValue,
        [int]$Port
    )
    if ($HostValue.Contains(':')) {
        return "[$HostValue]:$Port"
    }
    return "$HostValue`:$Port"
}

function Get-ResolvedProjectPath {
    param(
        [string]$PathValue,
        [string]$Root
    )
    if ([System.IO.Path]::IsPathRooted($PathValue)) {
        return [System.IO.Path]::GetFullPath($PathValue)
    }
    return [System.IO.Path]::GetFullPath((Join-Path $Root $PathValue))
}

function Test-HttpEndpoint {
    param([string]$Url)
    try {
        $response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec 3 -UseBasicParsing -ErrorAction Stop
        return ([int]$response.StatusCode -ge 200 -and [int]$response.StatusCode -lt 400)
    }
    catch {
        return $false
    }
}

function Test-TcpPortListening {
    param(
        [string]$HostValue,
        [int]$Port
    )

    $normalizedHost = $HostValue.Trim('[', ']')
    $address = $null
    if ([System.Net.IPAddress]::TryParse($normalizedHost, [ref]$address)) {
        $client = New-Object System.Net.Sockets.TcpClient($address.AddressFamily)
    }
    else {
        $client = New-Object System.Net.Sockets.TcpClient
    }
    try {
        $task = $client.ConnectAsync($normalizedHost, $Port)
        if (-not $task.Wait(700)) {
            return $false
        }
        return $client.Connected
    }
    catch {
        return $false
    }
    finally {
        $client.Dispose()
    }
}

function Test-TcpPortBindable {
    param(
        [string]$HostValue,
        [int]$Port
    )

    try {
        if ($HostValue -eq '0.0.0.0') {
            $address = [System.Net.IPAddress]::Any
        }
        elseif ($HostValue -eq '::') {
            $address = [System.Net.IPAddress]::IPv6Any
        }
        else {
            $address = $null
            if (-not [System.Net.IPAddress]::TryParse($HostValue, [ref]$address)) {
                $addresses = [System.Net.Dns]::GetHostAddresses($HostValue)
                $address = $addresses | Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork } | Select-Object -First 1
                if (-not $address) {
                    $address = $addresses | Select-Object -First 1
                }
            }
        }

        $listener = New-Object System.Net.Sockets.TcpListener($address, $Port)
        try {
            $listener.Start()
            return $true
        }
        finally {
            $listener.Stop()
        }
    }
    catch [System.Net.Sockets.SocketException] {
        return $false
    }
    catch {
        throw "Could not safely check whether port $Port is available on '$HostValue': $($_.Exception.Message)"
    }
}

function Test-ServiceHealth {
    param(
        [string]$Service,
        [string]$BackendHealthUrl,
        [string]$FrontendHealthUrl
    )

    if ($Service -eq 'backend') {
        return (Test-HttpEndpoint -Url $BackendHealthUrl)
    }
    if ($Service -eq 'frontend') {
        $rootHealthy = Test-HttpEndpoint -Url $FrontendHealthUrl
        $viteClientHealthy = Test-HttpEndpoint -Url ($FrontendHealthUrl.TrimEnd('/') + '/@vite/client')
        return ($rootHealthy -and $viteClientHealthy)
    }
    if ($Service -eq 'workflow-worker') {
        # Process identity and liveness are verified by the managed-service record.
        return $true
    }
    return $false
}

function Write-ServiceRecord {
    param(
        [string]$RecordPath,
        [string]$Service,
        [System.Diagnostics.Process]$Process,
        [string]$ExecutablePath,
        [string]$CommandMarker,
        [int]$Port,
        [string]$BindHost,
        [string]$ConnectHost,
        [string]$HealthUrl
    )

    $Process.Refresh()
    $startTicks = $Process.StartTime.ToUniversalTime().Ticks
    $record = [ordered]@{
        SchemaVersion = 1
        Service = $Service
        ProcessId = $Process.Id
        ExecutablePath = [System.IO.Path]::GetFullPath($ExecutablePath)
        CommandMarker = [System.IO.Path]::GetFullPath($CommandMarker)
        StartTimeUtcTicks = $startTicks
        Port = $Port
        BindHost = $BindHost
        ConnectHost = $ConnectHost
        HealthUrl = $HealthUrl
        StartedAtUtc = [DateTime]::UtcNow.ToString('o')
    }

    $temporaryPath = $RecordPath + '.tmp.' + [Guid]::NewGuid().ToString('N')
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    try {
        [System.IO.File]::WriteAllText($temporaryPath, ($record | ConvertTo-Json -Depth 4), $utf8NoBom)
        Move-Item -LiteralPath $temporaryPath -Destination $RecordPath -Force
    }
    finally {
        if (Test-Path -LiteralPath $temporaryPath -PathType Leaf) {
            Remove-Item -LiteralPath $temporaryPath -Force
        }
    }
}

function Remove-StaleRecord {
    param(
        [string]$RecordPath,
        [string]$Message
    )
    if (Test-Path -LiteralPath $RecordPath -PathType Leaf) {
        Remove-Item -LiteralPath $RecordPath -Force
        Write-Host $Message -ForegroundColor Yellow
    }
}

function Get-ManagedServiceState {
    param(
        [string]$Service,
        [string]$RecordPath,
        [string]$ExpectedCommandMarker
    )

    if (-not (Test-Path -LiteralPath $RecordPath -PathType Leaf)) {
        return [pscustomobject]@{ Status = 'Missing'; Record = $null; Process = $null }
    }

    try {
        $record = [System.IO.File]::ReadAllText($RecordPath) | ConvertFrom-Json -ErrorAction Stop
        if ($record.SchemaVersion -ne 1 -or $record.Service -ne $Service -or
            [int]$record.ProcessId -le 0 -or [long]$record.StartTimeUtcTicks -le 0 -or
            -not $record.ExecutablePath -or -not $record.CommandMarker -or
            $null -eq $record.Port -or -not $record.HealthUrl) {
            throw 'invalid record fields'
        }
        $recordPort = [int]$record.Port
        if ($Service -eq 'workflow-worker') {
            if ($recordPort -ne 0) { throw 'invalid workflow worker port' }
        }
        elseif ($recordPort -lt 1 -or $recordPort -gt 65535) {
            throw 'invalid recorded port'
        }
        $savedMarker = [System.IO.Path]::GetFullPath([string]$record.CommandMarker)
        $expectedMarker = [System.IO.Path]::GetFullPath($ExpectedCommandMarker)
        if (-not $savedMarker.Equals($expectedMarker, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw 'record belongs to a different project path'
        }
    }
    catch {
        Remove-StaleRecord -RecordPath $RecordPath -Message "Removed a malformed or foreign $Service process record; no process was signaled."
        return [pscustomobject]@{ Status = 'Missing'; Record = $null; Process = $null }
    }

    $process = $null
    try {
        $process = [System.Diagnostics.Process]::GetProcessById([int]$record.ProcessId)
        # Hold a real process handle before checking metadata so a reused PID cannot redirect a later kill.
        $null = $process.Handle
        $process.Refresh()
        $actualStartTicks = $process.StartTime.ToUniversalTime().Ticks
    }
    catch {
        if ($process) { $process.Dispose() }
        Remove-StaleRecord -RecordPath $RecordPath -Message "Removed a stale $Service process record; its process is no longer running."
        return [pscustomobject]@{ Status = 'Missing'; Record = $null; Process = $null }
    }

    try {
        $cimProcess = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = {0}" -f [int]$record.ProcessId) -ErrorAction Stop
        if (-not $cimProcess) {
            throw 'process metadata is unavailable'
        }
    }
    catch {
        $process.Dispose()
        return [pscustomobject]@{ Status = 'Unverifiable'; Record = $record; Process = $null }
    }

    $actualExecutable = [string]$cimProcess.ExecutablePath
    $commandLine = [string]$cimProcess.CommandLine
    $expectedExecutable = [System.IO.Path]::GetFullPath([string]$record.ExecutablePath)
    $executableMatches = $actualExecutable -and $expectedExecutable.Equals(
        [System.IO.Path]::GetFullPath($actualExecutable), [System.StringComparison]::OrdinalIgnoreCase
    )
    $processStartMatches = ([Math]::Abs([double]($actualStartTicks - [long]$record.StartTimeUtcTicks)) -le [TimeSpan]::FromSeconds(3).Ticks)
    $commandLineFlat = (' ' + $commandLine.Replace('"', '').ToLowerInvariant() + ' ')
    $markerFlat = ([System.IO.Path]::GetFullPath($ExpectedCommandMarker)).ToLowerInvariant()
    $commandMatches = $commandLineFlat.Contains($markerFlat)
    if ($Service -eq 'backend') {
        $commandMatches = $commandMatches -and $commandLineFlat.Contains(' runserver ') -and $commandLineFlat.Contains(' --noreload ')
        $expectedName = 'python.exe'
    }
    elseif ($Service -eq 'workflow-worker') {
        $commandMatches = $commandMatches -and $commandLineFlat.Contains(' run_workflow_worker ')
        $expectedName = 'python.exe'
    }
    else {
        $commandMatches = $commandMatches -and $commandLineFlat.Contains(' --strictport ')
        $expectedName = 'node.exe'
    }
    $executableNameMatches = [System.IO.Path]::GetFileName($expectedExecutable).Equals($expectedName, [System.StringComparison]::OrdinalIgnoreCase)

    if (-not $processStartMatches -or -not $executableMatches -or -not $commandMatches -or -not $executableNameMatches) {
        $process.Dispose()
        Remove-StaleRecord -RecordPath $RecordPath -Message "Removed a stale $Service process record after PID, executable, or command-line verification failed; no process was signaled."
        return [pscustomobject]@{ Status = 'Missing'; Record = $null; Process = $null }
    }

    return [pscustomobject]@{ Status = 'Managed'; Record = $record; Process = $process }
}

function Wait-ForService {
    param(
        [string]$Service,
        [string]$RecordPath,
        [string]$ExpectedCommandMarker,
        [string]$BackendHealthUrl,
        [string]$FrontendHealthUrl,
        [int]$TimeoutSeconds
    )

    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    while ($timer.Elapsed.TotalSeconds -lt $TimeoutSeconds) {
        $state = Get-ManagedServiceState -Service $Service -RecordPath $RecordPath -ExpectedCommandMarker $ExpectedCommandMarker
        if ($state.Status -ne 'Managed') {
            return $false
        }
        try {
            if ($state.Process.HasExited) {
                $state.Process.Dispose()
                return $false
            }
            if (Test-ServiceHealth -Service $Service -BackendHealthUrl $BackendHealthUrl -FrontendHealthUrl $FrontendHealthUrl) {
                $state.Process.Dispose()
                return $true
            }
        }
        finally {
            if ($state.Process) { $state.Process.Dispose() }
        }
        Start-Sleep -Milliseconds 300
    }
    return $false
}

function Stop-ManagedService {
    param(
        [string]$Service,
        [string]$RecordPath,
        [string]$ExpectedCommandMarker,
        [int]$TimeoutSeconds
    )

    $state = Get-ManagedServiceState -Service $Service -RecordPath $RecordPath -ExpectedCommandMarker $ExpectedCommandMarker
    if ($state.Status -eq 'Unverifiable') {
        throw "Cannot verify the $Service process identity (PID $($state.Record.ProcessId)); no process was signaled. Check permissions and retry from the same Windows user account."
    }
    if ($state.Status -ne 'Managed') {
        return $false
    }

    $record = $state.Record
    $process = $state.Process
    try {
        # Kill only through the process handle whose start time, executable and command line were verified above.
        $process.Kill()
        if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
            throw "The verified $Service process (PID $($record.ProcessId)) did not exit within $TimeoutSeconds seconds."
        }
    }
    finally {
        $process.Dispose()
    }

    Remove-Item -LiteralPath $RecordPath -Force -ErrorAction SilentlyContinue
    if ($Service -ne 'workflow-worker') {
        $portStillListening = Test-TcpPortListening -HostValue ([string]$record.ConnectHost) -Port ([int]$record.Port)
        if ($portStillListening) {
            if (Test-ServiceHealth -Service $Service -BackendHealthUrl ([string]$record.HealthUrl) -FrontendHealthUrl ([string]$record.HealthUrl)) {
                throw "Stopped the managed $Service process (PID $($record.ProcessId)), but another healthy listener remains on port $($record.Port); it was left untouched."
            }
            throw "Stopped the managed $Service process (PID $($record.ProcessId)), but port $($record.Port) is still occupied by an unverified listener; it was left untouched."
        }
    }

    Write-Host "Stopped $Service (PID $($record.ProcessId))." -ForegroundColor Green
    return $true
}

function Stop-AgriRentServices {
    param([hashtable]$Config)

    $allStopped = $true
    foreach ($service in @('workflow-worker', 'frontend', 'backend')) {
        $recordPath = $Config.RecordPaths[$service]
        $marker = $Config.CommandMarkers[$service]
        try {
            $stopped = Stop-ManagedService -Service $service -RecordPath $recordPath `
                -ExpectedCommandMarker $marker -TimeoutSeconds $Config.StopTimeout
            if ($stopped) {
                continue
            }
            if ($service -eq 'workflow-worker') {
                Write-Host "$service is not running." -ForegroundColor DarkGray
                continue
            }

            $port = $Config.Ports[$service]
            $connectHost = $Config.ConnectHosts[$service]
            if (Test-TcpPortListening -HostValue $connectHost -Port $port) {
                if (Test-ServiceHealth -Service $service -BackendHealthUrl $Config.BackendHealthUrl -FrontendHealthUrl $Config.FrontendHealthUrl) {
                    Write-Warning "$service responds on port $port but has no verifiable AgriRent process record; it was left untouched."
                }
                else {
                    Write-Warning "Port $port is occupied by an unverified listener; it was left untouched."
                }
                $allStopped = $false
            }
            else {
                Write-Host "$service is not running." -ForegroundColor DarkGray
            }
        }
        catch {
            Write-Error -Message $_.Exception.Message -ErrorAction Continue
            $allStopped = $false
        }
    }
    return $allStopped
}

function Start-ManagedService {
    param(
        [string]$Service,
        [hashtable]$Config
    )

    $recordPath = $Config.RecordPaths[$Service]
    $marker = $Config.CommandMarkers[$Service]
    $state = Get-ManagedServiceState -Service $Service -RecordPath $recordPath -ExpectedCommandMarker $marker
    if ($state.Status -eq 'Unverifiable') {
        throw "Cannot verify the existing $Service process record; no duplicate was started."
    }
    if ($state.Status -eq 'Managed') {
        try {
            $processIsRunning = -not $state.Process.HasExited
            if ($processIsRunning -and (Test-ServiceHealth -Service $Service -BackendHealthUrl ([string]$state.Record.HealthUrl) -FrontendHealthUrl ([string]$state.Record.HealthUrl))) {
                if ($Config.DemoMode) { throw "$Service is already running; use .\restart.ps1 to ensure demo configuration is applied." }
                if ($Service -eq 'workflow-worker') {
                    Write-Host "$Service is already running (PID $($state.Record.ProcessId))." -ForegroundColor Green
                }
                else {
                    Write-Host "$Service is already running and healthy (PID $($state.Record.ProcessId), port $($state.Record.Port))." -ForegroundColor Green
                }
                return $false
            }
            if ($processIsRunning) {
                throw "$Service process PID $($state.Record.ProcessId) is already running but failed its health check; not starting a duplicate. Check $($Config.LogPaths[$Service]) and $($Config.ErrorLogPaths[$Service])."
            }
        }
        finally {
            if ($state.Process) { $state.Process.Dispose() }
        }
    }

    $port = $Config.Ports[$Service]
    $bindHost = $Config.BindHosts[$Service]
    $connectHost = $Config.ConnectHosts[$Service]
    $healthUrl = if ($Service -in @('backend', 'workflow-worker')) { $Config.BackendHealthUrl } else { $Config.FrontendHealthUrl }
    if ($Service -ne 'workflow-worker' -and -not (Test-TcpPortBindable -HostValue $bindHost -Port $port)) {
        if (Test-TcpPortListening -HostValue $connectHost -Port $port) {
            if (Test-ServiceHealth -Service $Service -BackendHealthUrl $Config.BackendHealthUrl -FrontendHealthUrl $Config.FrontendHealthUrl) {
                if ($Config.DemoMode) { throw "An unmanaged $Service is listening on port $port; cannot verify its database. Stop it yourself before starting demo mode." }
                Write-Warning "A healthy $Service already responds on port $port but is unmanaged by this checkout. It was left untouched."
                return $false
            }
        }
throw "Cannot start ${Service}: port $port is occupied or cannot be safely bound. No process was signaled."    }

    $executable = $Config.Executables[$Service]
    if (-not $executable -or -not (Test-Path -LiteralPath $executable -PathType Leaf)) {
        throw "Required $Service executable was not found: $executable. Run .\setup.ps1 and try again."
    }
    $arguments = $Config.ProcessArguments[$Service]
    $argumentLine = (@($arguments | ForEach-Object { ConvertTo-WindowsCommandLineArgument ([string]$_) }) -join ' ')
    $stdoutPath = $Config.LogPaths[$Service]
    $stderrPath = $Config.ErrorLogPaths[$Service]
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($stdoutPath, '', $utf8NoBom)
    [System.IO.File]::WriteAllText($stderrPath, '', $utf8NoBom)

    $environmentOverrides = @{}
    if ($Service -in @('backend', 'workflow-worker')) {
        $environmentOverrides = $Config.BackendEnvironmentOverrides
    }
    else {
        foreach ($name in $Config.FrontendEnvironmentOverrides.Keys) {
            $environmentOverrides[$name] = $Config.FrontendEnvironmentOverrides[$name]
        }
        # Enable fictional credential autofill for this local Vite dev process only.
        # This does not select, seed, reset, or change the configured database.
        $environmentOverrides['VITE_ENABLE_PUNE_DEMO'] = if ($Config.DemoMode) { 'true' } else { 'false' }
        if ($Config.DemoMode) { $environmentOverrides['VITE_API_BASE_URL'] = '' }
        $environmentOverrides['AGRIRENT_BACKEND_ORIGIN'] = $Config.BackendOrigin
        $environmentOverrides['AGRIRENT_FRONTEND_BIND_HOST'] = $bindHost
        $environmentOverrides['AGRIRENT_FRONTEND_PORT'] = [string]$port
    }

    # The demo Admin password is used only by the one-shot setup command and
    # must not leak into any managed long-running service.
    $clearServiceSecrets = @('AGRIRENT_DEMO_ADMIN_PASSWORD')
    if ($Service -eq 'frontend') {
        $clearServiceSecrets += @(
            'DJANGO_SECRET_KEY', 'SECRET_KEY', 'DATABASE_URL', 'DB_PASSWORD',
            'EMAIL_HOST_PASSWORD', 'RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET',
            'RAZORPAY_WEBHOOK_SECRET', 'SUPABASE_SERVICE_ROLE_KEY'
        )
    }

    Write-Host "Starting $Service..." -ForegroundColor Cyan
    $process = $null
    try {
        $process = Invoke-WithAgriRentEnvironment -EnvironmentOverrides $environmentOverrides `
            -ClearEnvironmentVariables $clearServiceSecrets -ScriptBlock {
                $startParameters = @{
                    FilePath = $executable
                    ArgumentList = $argumentLine
                    WorkingDirectory = $Config.WorkingDirectories[$Service]
                    RedirectStandardOutput = $stdoutPath
                    RedirectStandardError = $stderrPath
                    WindowStyle = 'Hidden'
                    PassThru = $true
                    ErrorAction = 'Stop'
                }
                Start-Process @startParameters
            }
        Write-ServiceRecord -RecordPath $recordPath -Service $Service -Process $process `
            -ExecutablePath $executable -CommandMarker $marker -Port $port -BindHost $bindHost `
            -ConnectHost $connectHost -HealthUrl $healthUrl
    }
    catch {
        if ($process) {
            try {
                $process.Refresh()
                if (-not $process.HasExited) {
                    $null = $process.Handle
                    $process.Kill()
                    $process.WaitForExit(5000)
                }
            }
            catch { }
            $process.Dispose()
        }
        throw "Could not start $Service. Check $stdoutPath and $stderrPath. $($_.Exception.Message)"
    }
    finally {
        if ($process) { $process.Dispose() }
    }

    if (Wait-ForService -Service $Service -RecordPath $recordPath -ExpectedCommandMarker $marker `
        -BackendHealthUrl $Config.BackendHealthUrl -FrontendHealthUrl $Config.FrontendHealthUrl `
        -TimeoutSeconds $Config.StartTimeout) {
        $saved = [System.IO.File]::ReadAllText($recordPath) | ConvertFrom-Json
        Write-Host "$Service is healthy at $($saved.HealthUrl) (PID $($saved.ProcessId))." -ForegroundColor Green
        return $true
    }

    try {
        $stopped = Stop-ManagedService -Service $Service -RecordPath $recordPath `
            -ExpectedCommandMarker $marker -TimeoutSeconds $Config.StopTimeout
    }
    catch {
        Write-Warning "Startup health check failed and the verified process could not be stopped: $($_.Exception.Message)"
    }
    throw "$Service did not become healthy within $($Config.StartTimeout) seconds. Review $stdoutPath and $stderrPath."
}

function Get-AgriRentRuntimeConfig {
    param([string]$Root)

    $backendDirectory = Join-Path $Root 'backend'
    $frontendDirectory = Join-Path $Root 'frontend'
    $backendEnvironment = Join-Path $backendDirectory '.env'
    $frontendEnvironment = Join-Path $frontendDirectory '.env'
    $rootEnvironment = Join-Path $Root '.env'
    $controlValues = Get-AgriRentDotEnvValues -Files @($backendEnvironment, $rootEnvironment) -Prefix 'AGRIRENT_'

    $backendPort = Get-ValidatedPort -Name 'AGRIRENT_BACKEND_PORT' -Value (Get-AgriRentSetting -Name 'AGRIRENT_BACKEND_PORT' -DefaultValue '8000' -DotEnvValues $controlValues)
    $frontendPort = Get-ValidatedPort -Name 'AGRIRENT_FRONTEND_PORT' -Value (Get-AgriRentSetting -Name 'AGRIRENT_FRONTEND_PORT' -DefaultValue '5173' -DotEnvValues $controlValues)
    $backendBindHost = Get-ValidatedHost -Name 'AGRIRENT_BACKEND_BIND_HOST' -Value (Get-AgriRentSetting -Name 'AGRIRENT_BACKEND_BIND_HOST' -DefaultValue '127.0.0.1' -DotEnvValues $controlValues)
    $backendConnectHost = Get-ValidatedHost -Name 'AGRIRENT_BACKEND_CONNECT_HOST' -Value (Get-AgriRentSetting -Name 'AGRIRENT_BACKEND_CONNECT_HOST' -DefaultValue '127.0.0.1' -DotEnvValues $controlValues)
    $frontendBindHost = Get-ValidatedHost -Name 'AGRIRENT_FRONTEND_BIND_HOST' -Value (Get-AgriRentSetting -Name 'AGRIRENT_FRONTEND_BIND_HOST' -DefaultValue '0.0.0.0' -DotEnvValues $controlValues)
    $frontendConnectHost = Get-ValidatedHost -Name 'AGRIRENT_FRONTEND_CONNECT_HOST' -Value (Get-AgriRentSetting -Name 'AGRIRENT_FRONTEND_CONNECT_HOST' -DefaultValue '127.0.0.1' -DotEnvValues $controlValues)

    if (-not $UseConfiguredDatabase) {
        # Public demo credentials are available only to this machine.
        $backendBindHost = '127.0.0.1'
        $backendConnectHost = '127.0.0.1'
        $frontendBindHost = '127.0.0.1'
        $frontendConnectHost = '127.0.0.1'
    }

    $startTimeoutText = Get-AgriRentSetting -Name 'AGRIRENT_START_TIMEOUT' -DefaultValue '30' -DotEnvValues $controlValues
    $stopTimeoutText = Get-AgriRentSetting -Name 'AGRIRENT_STOP_TIMEOUT' -DefaultValue '10' -DotEnvValues $controlValues
    if ($startTimeoutText -notmatch '^\d{1,3}$' -or [int]$startTimeoutText -lt 1 -or [int]$startTimeoutText -gt 300) {
        throw 'AGRIRENT_START_TIMEOUT must be an integer from 1 to 300.'
    }
    if ($stopTimeoutText -notmatch '^\d{1,3}$' -or [int]$stopTimeoutText -lt 1 -or [int]$stopTimeoutText -gt 300) {
        throw 'AGRIRENT_STOP_TIMEOUT must be an integer from 1 to 300.'
    }

    $backendOrigin = Get-AgriRentSetting -Name 'AGRIRENT_BACKEND_ORIGIN' `
        -DefaultValue ("http://{0}:{1}" -f (Format-UrlHost $backendConnectHost), $backendPort) -DotEnvValues $controlValues
    if (-not $UseConfiguredDatabase) { $backendOrigin = "http://127.0.0.1:$backendPort" }
    $backendOrigin = $backendOrigin.Trim().TrimEnd('/')
    $parsedBackendOrigin = $null
    if (-not [System.Uri]::TryCreate($backendOrigin, [System.UriKind]::Absolute, [ref]$parsedBackendOrigin) -or
        $parsedBackendOrigin.Scheme -notin @('http', 'https') -or $parsedBackendOrigin.UserInfo -or
        $parsedBackendOrigin.Query -or $parsedBackendOrigin.Fragment -or $parsedBackendOrigin.AbsolutePath -ne '/') {
        throw 'AGRIRENT_BACKEND_ORIGIN must be an HTTP(S) origin without credentials, path, query, or fragment.'
    }

    $backendHealthUrl = Get-AgriRentSetting -Name 'AGRIRENT_BACKEND_HEALTH_URL' `
        -DefaultValue ($backendOrigin + '/api/health/') -DotEnvValues $controlValues
    $frontendHealthUrl = Get-AgriRentSetting -Name 'AGRIRENT_FRONTEND_HEALTH_URL' `
        -DefaultValue ("http://{0}:{1}" -f (Format-UrlHost $frontendConnectHost), $frontendPort) -DotEnvValues $controlValues
    if (-not $UseConfiguredDatabase) {
        $backendHealthUrl = $backendOrigin + '/api/health/'
        $frontendHealthUrl = "http://127.0.0.1:$frontendPort"
    }
    foreach ($url in @($backendHealthUrl, $frontendHealthUrl)) {
        $parsedHealth = $null
        if (-not [System.Uri]::TryCreate($url, [System.UriKind]::Absolute, [ref]$parsedHealth) -or
            $parsedHealth.Scheme -notin @('http', 'https') -or $parsedHealth.UserInfo) {
            throw 'Health-check URLs must be absolute HTTP(S) URLs without credentials.'
        }
    }

    $pidDirectory = Get-ResolvedProjectPath -PathValue (Get-AgriRentSetting -Name 'AGRIRENT_PID_DIR' -DefaultValue '.pids' -DotEnvValues $controlValues) -Root $Root
    $logDirectory = Get-ResolvedProjectPath -PathValue (Get-AgriRentSetting -Name 'AGRIRENT_LOG_DIR' -DefaultValue '.logs' -DotEnvValues $controlValues) -Root $Root
    foreach ($directory in @($pidDirectory, $logDirectory)) {
        if (-not (Test-Path -LiteralPath $directory -PathType Container)) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
    }

    $backendPython = Join-Path $backendDirectory '.venv\Scripts\python.exe'
    $viteScript = Join-Path $frontendDirectory 'node_modules\vite\bin\vite.js'
    $frontendNode = Resolve-AgriRentExecutable -NameOrPath (Get-AgriRentSetting -Name 'AGRIRENT_NODE' -DefaultValue 'node.exe' -DotEnvValues $controlValues)
    if (-not $frontendNode) {
        $frontendNode = Resolve-AgriRentExecutable -NameOrPath 'node.exe'
    }
    if (-not $frontendNode) {
        $frontendNode = 'node.exe'
    }

    $backendBindAddress = Format-DjangoBindAddress -HostValue $backendBindHost -Port $backendPort
    $recordPaths = @{
        backend = Join-Path $pidDirectory 'backend.json'
        frontend = Join-Path $pidDirectory 'frontend.json'
        'workflow-worker' = Join-Path $pidDirectory 'workflow-worker.json'
    }
    $logPaths = @{
        backend = Join-Path $logDirectory 'backend.log'
        frontend = Join-Path $logDirectory 'frontend.log'
        'workflow-worker' = Join-Path $logDirectory 'workflow-worker.log'
    }
    $errorLogPaths = @{
        backend = Join-Path $logDirectory 'backend-error.log'
        frontend = Join-Path $logDirectory 'frontend-error.log'
        'workflow-worker' = Join-Path $logDirectory 'workflow-worker-error.log'
    }
    $manageScript = Join-Path $backendDirectory 'manage.py'

    $backendOverrides = Get-AgriRentDotEnvValues -Files @($backendEnvironment, $rootEnvironment)
    if (-not $UseConfiguredDatabase) {
        $backendOverrides = Get-AgriRentDemoEnvironmentOverrides -EnvironmentValues $backendOverrides
    }
    # This credential is only for the one-shot setup command, not app services.
    $null = $backendOverrides.Remove('AGRIRENT_DEMO_ADMIN_PASSWORD')

    return @{
        Root = $Root
        DemoMode = (-not $UseConfiguredDatabase)
        BackendDirectory = $backendDirectory
        FrontendDirectory = $frontendDirectory
        BackendOrigin = $backendOrigin
        BackendHealthUrl = $backendHealthUrl
        FrontendHealthUrl = $frontendHealthUrl
        BackendEnvironmentOverrides = $backendOverrides
        FrontendEnvironmentOverrides = (Get-AgriRentDotEnvValues -Files @($frontendEnvironment, $rootEnvironment) -Prefix 'VITE_')
        Ports = @{ backend = $backendPort; frontend = $frontendPort; 'workflow-worker' = 0 }
        BindHosts = @{ backend = $backendBindHost; frontend = $frontendBindHost; 'workflow-worker' = '' }
        ConnectHosts = @{ backend = $backendConnectHost; frontend = $frontendConnectHost; 'workflow-worker' = '' }
        StartTimeout = [int]$startTimeoutText
        StopTimeout = [int]$stopTimeoutText
        PidDirectory = $pidDirectory
        RecordPaths = $recordPaths
        LogPaths = $logPaths
        ErrorLogPaths = $errorLogPaths
        Executables = @{ backend = $backendPython; frontend = $frontendNode; 'workflow-worker' = $backendPython }
        CommandMarkers = @{ backend = $manageScript; frontend = $viteScript; 'workflow-worker' = $manageScript }
        WorkingDirectories = @{ backend = $backendDirectory; frontend = $frontendDirectory; 'workflow-worker' = $backendDirectory }
        ProcessArguments = @{
            backend = @('-u', $manageScript, 'runserver', '--noreload', $backendBindAddress)
            frontend = @($viteScript, '--host', $frontendBindHost, '--port', [string]$frontendPort, '--strictPort')
            'workflow-worker' = @('-u', $manageScript, 'run_workflow_worker', '--interval', '15')
        }
    }
}

try {
    if (-not (Test-AgriRentWindows)) {
        throw 'These PowerShell scripts are for native Windows. Keep using the existing .sh scripts on Linux/macOS.'
    }
    if ($PSVersionTable.PSVersion -lt [Version]'5.1') {
        throw 'PowerShell 5.1 or PowerShell 7+ is required.'
    }

    $config = Get-AgriRentRuntimeConfig -Root $rootDirectory
    $controlMutex = New-AgriRentControlMutex -RootDirectory $rootDirectory
    try {
        if ($Action -eq 'Stop') {
            $stopped = Stop-AgriRentServices -Config $config
            if (-not $stopped) {
                throw 'One or more services could not be verified/stopped safely. Unverified listeners were left untouched.'
            }
            Write-Host 'AgriRent managed services are stopped.' -ForegroundColor Green
            return
        }

        if ($Action -eq 'Restart') {
            $stopped = Stop-AgriRentServices -Config $config
            if (-not $stopped) {
                throw 'Restart aborted because one or more services could not be stopped safely.'
            }
        }

        $setupScript = Join-Path $rootDirectory 'setup.ps1'
        if (-not (Test-Path -LiteralPath $setupScript -PathType Leaf)) {
            throw 'setup.ps1 is missing from the repository root.'
        }
        $setupParameters = @{}
        if ($InstallMissingTools) { $setupParameters['InstallMissingTools'] = $true }
        if ($AllowRemoteDatabaseMigrations) { $setupParameters['AllowRemoteDatabaseMigrations'] = $true }
        if ($UseConfiguredDatabase) { $setupParameters['UseConfiguredDatabase'] = $true }
        Write-Host 'Checking project dependencies and database setup...' -ForegroundColor Cyan
        & $setupScript @setupParameters

        $config = Get-AgriRentRuntimeConfig -Root $rootDirectory
        Write-Host "Starting AgriRent services from $rootDirectory..." -ForegroundColor Cyan
        $startedServices = @()
        try {
            if (Start-ManagedService -Service 'backend' -Config $config) {
                $startedServices += 'backend'
            }
            if (Start-ManagedService -Service 'workflow-worker' -Config $config) {
                $startedServices += 'workflow-worker'
            }
            if (Start-ManagedService -Service 'frontend' -Config $config) {
                $startedServices += 'frontend'
            }
        }
        catch {
            for ($index = $startedServices.Count - 1; $index -ge 0; $index--) {
                $service = $startedServices[$index]
                try {
                    $null = Stop-ManagedService -Service $service -RecordPath $config.RecordPaths[$service] `
                        -ExpectedCommandMarker $config.CommandMarkers[$service] -TimeoutSeconds $config.StopTimeout
                }
                catch {
                    Write-Warning "Startup rollback could not safely stop the newly started ${service}: $($_.Exception.Message)"
                }
            }
            throw
        }

        Write-Host ''
        Write-Host 'AgriRent is running.' -ForegroundColor Green
        Write-Host "  Frontend: http://$(Format-UrlHost $config.ConnectHosts.frontend):$($config.Ports.frontend)"
        Write-Host "  Backend:  $($config.BackendOrigin) (health: $($config.BackendHealthUrl))"
        Write-Host "  Worker:   dispatch and expiry sweeps every 15 seconds."
        Write-Host "  Logs:     $($config.LogPaths.backend), $($config.LogPaths['workflow-worker']), $($config.LogPaths.frontend)"
        Write-Host 'Stop with .\stop.ps1 or restart with .\restart.ps1.'
    }
    finally {
        if ($controlMutex) {
            try { $controlMutex.ReleaseMutex() } catch { }
            $controlMutex.Dispose()
        }
    }
}
catch {
    [Console]::Error.WriteLine(('AgriRent ' + $Action.ToLowerInvariant() + ' failed: ' + $_.Exception.Message))
    throw
}
