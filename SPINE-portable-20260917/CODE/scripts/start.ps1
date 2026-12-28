[CmdletBinding()]
param(
    [switch]$Hidden,
    [switch]$NoBrowser,
    [switch]$SelfTest,
    [switch]$Json,
    [switch]$Reconnect,
    [ValidateRange(0, 65535)]
    [int]$Port = 5178,
    [ValidateRange(10, 3600)]
    [int]$StartupTimeoutSeconds = 900
)

$ErrorActionPreference = 'Stop'
function Write-StartupHint {
    param([string]$Message)
    # Plain words for the person who double-clicked the launcher; callers asking for JSON get none.
    if (-not $Json) { Write-Host $Message -ForegroundColor Yellow }
}

if ($Reconnect -and ($NoBrowser -or $SelfTest)) {
    [Console]::Error.WriteLine('Reconnect requires opening the browser with a new one-time session; do not combine it with NoBrowser or SelfTest.')
    exit 18
}
function Get-WorkspaceListenerOwnerProcessIds {
    param([int]$ListenerPort)

    $NetstatExecutable = Join-Path $env:SystemRoot 'System32\netstat.exe'
    if (-not (Test-Path -LiteralPath $NetstatExecutable -PathType Leaf)) {
        throw 'netstat.exe is unavailable.'
    }
    $Pattern = "^\s*TCP\s+127\.0\.0\.1:$ListenerPort\s+\S+\s+LISTENING\s+(\d+)\s*$"
    $NetstatOutput = & $NetstatExecutable -ano -p tcp 2>$null
    if ($LASTEXITCODE -ne 0) { throw "netstat.exe failed with exit code $LASTEXITCODE." }
    @($NetstatOutput | ForEach-Object {
        if ($_ -match $Pattern) { [int]$Matches[1] }
    })
}

function Get-WorkspaceHealthDocument {
    param([string]$BaseUrl)

    # $null while nothing answers; otherwise the health document, also when the host answers 503.
    # Windows PowerShell puts a 503 body with a Content-Length into ErrorDetails and leaves the
    # response stream empty; a chunked body stays in the stream. Read whichever has it.
    try { return Invoke-RestMethod -Uri "$BaseUrl/api/health" -Method Get -TimeoutSec 1 }
    catch {
        $Response = $_.Exception.Response
        if ($null -eq $Response) { return $null }
        $Body = $null
        if ($null -ne $_.ErrorDetails -and $_.ErrorDetails.Message) { $Body = $_.ErrorDetails.Message }
        else {
            try {
                $Reader = New-Object System.IO.StreamReader($Response.GetResponseStream())
                try { $Body = $Reader.ReadToEnd() } finally { $Reader.Dispose() }
            }
            catch { $Body = $null }
        }
        try { if ($Body) { return ($Body | ConvertFrom-Json) } } catch { }
        return [pscustomobject]@{ schemaVersion = $null; runtimeInputFailure = $null }
    }
}

function Test-WorkspaceHealthDocument {
    param($Health)

    return (
        $null -ne $Health -and
        $Health.schemaVersion -eq 'workspace-health-1' -and
        $Health.ok -eq $true -and
        $Health.productMode -eq 'role-production-v3' -and
        $Health.roleProductionReady -eq $true -and
        $Health.recoveryReady -eq $true
    )
}

function Test-WorkspaceHealthContract {
    param([string]$BaseUrl)

    Test-WorkspaceHealthDocument -Health (Get-WorkspaceHealthDocument -BaseUrl $BaseUrl)
}

function Test-WorkspaceHostProcessIdentity {
    param(
        [int]$OwnerProcessId,
        [string]$ExpectedNode,
        [string]$ExpectedHostScript
    )

    try {
        $OwnerProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $OwnerProcessId" -ErrorAction Stop
        if (-not $OwnerProcess) { return $false }
        $OwnerExecutable = [System.IO.Path]::GetFullPath([string]$OwnerProcess.ExecutablePath)
    }
    catch { return $false }
    if (-not $OwnerExecutable.Equals($ExpectedNode, [System.StringComparison]::OrdinalIgnoreCase)) { return $false }
    $NodePattern = [regex]::Escape($ExpectedNode)
    $HostScriptPattern = [regex]::Escape($ExpectedHostScript)
    # Relative arguments cannot prove which checkout owns the running script.
    # The production launcher always passes this absolute Host script path.
    $CommandPattern = "^\s*`"?$NodePattern`"?\s+`"?$HostScriptPattern`"?\s*$"
    [regex]::IsMatch([string]$OwnerProcess.CommandLine, $CommandPattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
}

$ProjectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$Lock = Get-Content -LiteralPath (Join-Path $ProjectRoot 'toolchain.lock.json') -Raw | ConvertFrom-Json
$PrivateNode = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot ($Lock.node.executable -replace '/', '\')))
$NodePrefix = $ProjectRoot.TrimEnd('\') + '\'
if (-not $PrivateNode.StartsWith($NodePrefix, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path -LiteralPath $PrivateNode -PathType Leaf)) {
    [Console]::Error.WriteLine('Private Node is unavailable; run Offline bootstrap first.')
    Write-StartupHint '找不到程序自带的 Node（CODE\.toolchain\node\node.exe）。压缩包可能没解压完整，或被杀毒软件删掉了。请把压缩包解压到短路径（例如 D:\SPINE）后再试。'
    exit 10
}

$HostScript = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'component-workspace-host.mjs'))

# Fast-path reuse: if an already-running, verified healthy SPINE host owns this port and the user
# did not request -Reconnect, reuse it immediately without re-running the ~1.4s toolchain doctor.
if (-not $Reconnect -and $Port -gt 0 -and (Test-Path -LiteralPath (Join-Path $ProjectRoot 'dist\index.html') -PathType Leaf)) {
    try {
        $FastOwners = @(Get-WorkspaceListenerOwnerProcessIds -ListenerPort $Port)
        if (
            $FastOwners.Count -eq 1 -and
            (Test-WorkspaceHostProcessIdentity -OwnerProcessId $FastOwners[0] -ExpectedNode $PrivateNode -ExpectedHostScript $HostScript) -and
            (Test-WorkspaceHealthContract -BaseUrl "http://127.0.0.1:$Port")
        ) {
            $FastPid = [int]$FastOwners[0]
            $FastBaseUrl = "http://127.0.0.1:$Port"
            if (-not $NoBrowser -and -not $SelfTest) {
                try { Start-Process $FastBaseUrl | Out-Null }
                catch {
                    [Console]::Error.WriteLine('Existing workspace is ready, but the browser could not be opened; the existing host was left running.')
                    Write-StartupHint "工作台已在运行，但打不开浏览器。请手动在浏览器里打开 $FastBaseUrl"
                    exit 18
                }
            }
            $FastResult = [ordered]@{ schemaVersion = 'workspace-start-report-2'; ok = $true; reused = $true; processId = $FastPid; host = '127.0.0.1'; port = $Port; baseUrl = $FastBaseUrl; logPath = $null; hidden = [bool]$Hidden; selfTestStopped = $false }
            if ($Json) { [Console]::Out.WriteLine(($FastResult | ConvertTo-Json -Compress)) }
            else { [Console]::Out.WriteLine("Workspace already ready at $FastBaseUrl (PID $FastPid, reused)") }
            exit 0
        }
    }
    catch { }
}

& $PrivateNode (Join-Path $PSScriptRoot 'toolchain-doctor.mjs') "--root=$ProjectRoot" '--json' | Out-Null
if ($LASTEXITCODE -ne 0) {
    $DoctorExitCode = $LASTEXITCODE
    Write-StartupHint '启动前自检没通过：程序文件不完整。常见原因是解压路径太深（超过 Windows 260 字符的限制，系统自带解压会漏掉文件）。请把压缩包解压到短路径（例如 D:\SPINE）后再双击“启动工作台”。'
    exit $DoctorExitCode
}
if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot 'dist\index.html') -PathType Leaf)) {
    [Console]::Error.WriteLine('dist/index.html is missing; run npm run build first.')
    exit 18
}

if ($Port -eq 0) {
    $Listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $Listener.Start()
    $Port = ([System.Net.IPEndPoint]$Listener.LocalEndpoint).Port
    $Listener.Stop()
}
$BaseUrl = "http://127.0.0.1:$Port"
$StartMutex = [System.Threading.Mutex]::new($false, "Local\SPINE-Workspace-Start-$Port")
$StartLockTaken = $false
try {
    try {
        $StartLockTaken = $StartMutex.WaitOne(30000)
    }
    catch [System.Threading.AbandonedMutexException] { $StartLockTaken = $true }
    if (-not $StartLockTaken) {
        [Console]::Error.WriteLine("Timed out waiting for workspace startup lock on port $Port.")
        Write-StartupHint '另一个“启动工作台”窗口正在启动，请等那个窗口完成（完成后会自动打开浏览器），不用再点。'
        exit 18
    }

    try { $ExistingOwnerProcessIds = @(Get-WorkspaceListenerOwnerProcessIds -ListenerPort $Port) }
    catch {
        [Console]::Error.WriteLine("Unable to inspect workspace port $Port; startup failed closed.")
        exit 18
    }
    if ($ExistingOwnerProcessIds.Count -gt 0) {
        if (
            $ExistingOwnerProcessIds.Count -eq 1 -and
            (Test-WorkspaceHostProcessIdentity -OwnerProcessId $ExistingOwnerProcessIds[0] -ExpectedNode $PrivateNode -ExpectedHostScript $HostScript) -and
            (Test-WorkspaceHealthContract -BaseUrl $BaseUrl)
        ) {
            $ProcessId = [int]$ExistingOwnerProcessIds[0]
            if (-not $Reconnect) {
                if (-not $NoBrowser -and -not $SelfTest) {
                    try { Start-Process $BaseUrl | Out-Null }
                    catch {
                        [Console]::Error.WriteLine('Existing workspace is ready, but the browser could not be opened; the existing host was left running.')
                        Write-StartupHint "工作台已在运行，但打不开浏览器。请手动在浏览器里打开 $BaseUrl"
                        exit 18
                    }
                }
                $Result = [ordered]@{ schemaVersion = 'workspace-start-report-2'; ok = $true; reused = $true; processId = $ProcessId; host = '127.0.0.1'; port = $Port; baseUrl = $BaseUrl; logPath = $null; hidden = [bool]$Hidden; selfTestStopped = $false }
                if ($Json) { [Console]::Out.WriteLine(($Result | ConvertTo-Json -Compress)) }
                else { [Console]::Out.WriteLine("Workspace already ready at $BaseUrl (PID $ProcessId, reused)") }
                exit 0
            }

            # Explicit user-requested reconnect only. Preserve the ordinary
            # create-or-reuse path and never stop an unverified listener.
            $ReconnectOwners = @(Get-WorkspaceListenerOwnerProcessIds -ListenerPort $Port)
            if ($ReconnectOwners.Count -ne 1 -or $ReconnectOwners[0] -ne $ProcessId -or
                -not (Test-WorkspaceHostProcessIdentity -OwnerProcessId $ProcessId -ExpectedNode $PrivateNode -ExpectedHostScript $HostScript)) {
                [Console]::Error.WriteLine('Workspace ownership changed before reconnect; no process was stopped.')
                exit 18
            }
            Stop-Process -Id $ProcessId -ErrorAction Stop
            for ($Attempt = 0; $Attempt -lt 50; $Attempt += 1) {
                if (-not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { break }
                Start-Sleep -Milliseconds 100
            }
            if ((Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) -or
                @(Get-WorkspaceListenerOwnerProcessIds -ListenerPort $Port).Count -gt 0) {
                [Console]::Error.WriteLine('Workspace reconnect could not release its previous listener; no replacement was started.')
                exit 18
            }
        }
        else {
            [Console]::Error.WriteLine("Requested workspace port $Port is occupied by a non-SPINE or unhealthy process.")
            Write-StartupHint "端口 $Port 被别的程序占用了，或者上一次的工作台没有正常启动。请先双击“停止工作台”，再双击“启动工作台”；还不行就重启电脑后再试。"
            exit 18
        }
    }

    $TokenBytes = New-Object byte[] 32
    $Generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $Generator.GetBytes($TokenBytes) } finally { $Generator.Dispose() }
    $BootstrapToken = [Convert]::ToBase64String($TokenBytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    [Array]::Clear($TokenBytes, 0, $TokenBytes.Length)

    $LogRoot = [System.IO.Path]::GetFullPath((Join-Path $ProjectRoot '..\outputs\logs'))
    if (-not (Test-Path -LiteralPath $LogRoot)) { New-Item -ItemType Directory -Path $LogRoot -Force | Out-Null }
    $RunId = [Guid]::NewGuid().ToString('N')
    $StdoutPath = Join-Path $LogRoot "workspace-$RunId.jsonl"
    $StderrPath = Join-Path $LogRoot "workspace-$RunId.error.jsonl"
    $PreviousPort = $env:COMPONENT_WORKSPACE_PORT
    $PreviousToken = $env:COMPONENT_WORKSPACE_BOOTSTRAP_TOKEN
    $PreviousProductMode = $env:COMPONENT_WORKSPACE_PRODUCT_MODE
    try {
        $env:COMPONENT_WORKSPACE_PORT = [string]$Port
        $env:COMPONENT_WORKSPACE_BOOTSTRAP_TOKEN = $BootstrapToken
        $env:COMPONENT_WORKSPACE_PRODUCT_MODE = 'role-production-v3'
        $LaunchResultRaw = & $PrivateNode (Join-Path $PSScriptRoot 'host-launcher.mjs') "--port=$Port" "--stdout=$StdoutPath" "--stderr=$StderrPath"
        if ($LASTEXITCODE -ne 0) { exit 18 }
        $LaunchResult = $LaunchResultRaw | ConvertFrom-Json
        $ProcessId = [int]$LaunchResult.processId
    }
    finally {
        $env:COMPONENT_WORKSPACE_PORT = $PreviousPort
        $env:COMPONENT_WORKSPACE_BOOTSTRAP_TOKEN = $PreviousToken
        $env:COMPONENT_WORKSPACE_PRODUCT_MODE = $PreviousProductMode
    }

    # The first start on a new computer builds the local workspace under %LOCALAPPDATA%\SPINE
    # (about 4,000 files, each flushed to disk): about 50 s on a fast SSD and minutes on a slow disk
    # with antivirus. A fixed budget of about 110 s used to stop the host in the middle of that work,
    # which also left its 5-minute workspace lock behind, so later starts failed as well (2026-12-10).
    # Wait while the host is alive and silent. The host listens only once its start-up work is done,
    # so an answer that is not ready is final: stop early then, and when the host exits.
    Write-StartupHint '正在启动工作台……新电脑第一次启动要初始化工作区，可能需要几分钟，请不要关闭这个窗口。'
    $Ready = $false
    $Failure = 'timeout'
    $Health = $null
    $Clock = [System.Diagnostics.Stopwatch]::StartNew()
    $NextHintSeconds = 30
    $NotReadySince = $null
    while ($Clock.Elapsed.TotalSeconds -lt $StartupTimeoutSeconds) {
        if (-not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { $Failure = 'exited'; break }
        $Health = Get-WorkspaceHealthDocument -BaseUrl $BaseUrl
        if (Test-WorkspaceHealthDocument -Health $Health) {
            try { $ListenerOwnerProcessIds = @(Get-WorkspaceListenerOwnerProcessIds -ListenerPort $Port) }
            catch {
                Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
                [Console]::Error.WriteLine("Unable to inspect workspace port $Port; startup failed closed.")
                exit 18
            }
            if ($ListenerOwnerProcessIds -contains $ProcessId -and (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) {
                $Ready = $true
                break
            }
        }
        elseif ($null -ne $Health) {
            if ($null -eq $NotReadySince) { $NotReadySince = $Clock.Elapsed.TotalSeconds }
            elseif ($Clock.Elapsed.TotalSeconds - $NotReadySince -ge 5) { $Failure = 'not-ready'; break }
        }
        if ($Clock.Elapsed.TotalSeconds -ge $NextHintSeconds) {
            Write-StartupHint ('仍在初始化，已等待 {0} 秒……' -f [int]$Clock.Elapsed.TotalSeconds)
            $NextHintSeconds += 30
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $Ready) {
        Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
        $FailureCode = $null
        if ($null -ne $Health -and $null -ne $Health.runtimeInputFailure) { $FailureCode = [string]$Health.runtimeInputFailure.code }
        if ($Failure -eq 'exited') {
            [Console]::Error.WriteLine("Workspace host exited during start-up; see $StderrPath")
            Write-StartupHint "工作台主机启动时意外退出了。请把这个窗口截图，连同日志文件 $StderrPath 发给维护的同事。"
        }
        elseif ($Failure -eq 'not-ready') {
            [Console]::Error.WriteLine("Workspace host started but is not ready ($FailureCode).")
            if ($FailureCode -eq 'WORKSPACE_LOCK_BUSY') {
                Write-StartupHint '上一次启动被中断了，工作区还锁着（最多 5 分钟后自动解锁）。请等 5 分钟再双击“启动工作台”。'
            }
            else {
                Write-StartupHint "工作台启动了但没有就绪（$FailureCode）。请把这个窗口截图，连同日志文件 $StderrPath 发给维护的同事。"
            }
        }
        else {
            [Console]::Error.WriteLine("Workspace host did not finish starting within $StartupTimeoutSeconds seconds.")
            Write-StartupHint ('等了 {0} 分钟工作台还没启动完。请确认杀毒软件没有拦截 CODE\.toolchain 里的 node.exe，等 5 分钟后再双击“启动工作台”。' -f [int]($StartupTimeoutSeconds / 60))
        }
        exit 18
    }

    try { $FinalOwnerProcessIds = @(Get-WorkspaceListenerOwnerProcessIds -ListenerPort $Port) }
    catch {
        Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
        [Console]::Error.WriteLine("Unable to inspect workspace port $Port; startup failed closed.")
        exit 18
    }
    if (
        $FinalOwnerProcessIds -notcontains $ProcessId -or
        -not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) -or
        -not (Test-WorkspaceHealthContract -BaseUrl $BaseUrl)
    ) {
        Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
        [Console]::Error.WriteLine('Workspace host lost ownership or exited after its loopback health check.')
        exit 18
    }

    $SelfTestStopped = $false
    if ($SelfTest) {
        Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
        for ($Attempt = 0; $Attempt -lt 30; $Attempt += 1) {
            if (-not (Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 50
        }
        $SelfTestStopped = -not [bool](Get-Process -Id $ProcessId -ErrorAction SilentlyContinue)
        if (-not $SelfTestStopped) {
            [Console]::Error.WriteLine('Self-test workspace host did not stop cleanly.')
            exit 18
        }
    }
    elseif (-not $NoBrowser) {
        try { Start-Process "$BaseUrl/#bootstrap=$BootstrapToken" | Out-Null }
        catch {
            Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
            [Console]::Error.WriteLine('Workspace host was stopped because the browser could not be opened with its one-time bootstrap session.')
            Write-StartupHint '工作台已经启动，但打不开浏览器。请检查电脑有没有设置默认浏览器（建议 Edge 或 Chrome），然后重新双击“启动工作台”。'
            exit 18
        }
    }
    $BootstrapToken = $null
    $Result = [ordered]@{ schemaVersion = 'workspace-start-report-2'; ok = $true; reused = $false; processId = $ProcessId; host = '127.0.0.1'; port = $Port; baseUrl = $BaseUrl; logPath = $StdoutPath; hidden = [bool]$Hidden; selfTestStopped = $SelfTestStopped }
    if ($Json) { [Console]::Out.WriteLine(($Result | ConvertTo-Json -Compress)) }
    else { [Console]::Out.WriteLine("Workspace ready at $BaseUrl (PID $ProcessId)") }
    exit 0
}
finally {
    if ($StartLockTaken) { $StartMutex.ReleaseMutex() }
    $StartMutex.Dispose()
}
