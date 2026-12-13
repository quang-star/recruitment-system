<#
.SYNOPSIS
Orchestrates multi-plan k6 load tests (portal-ramp, kafka-burst, ocr-heavy-scale,
mixed-isolation, soak-stability), heavy multi-tier PDF fixture generation,
optional Docker resource collection, and Vietnamese chart/Markdown generation for Section 3.7.5.
.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/load-test/run-load-test.ps1 -Plan kafka-burst -PlanOnly
.EXAMPLE
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/load-test/run-load-test.ps1 -Plan ocr-heavy-scale -WorkerLabel "2-workers" -CollectDockerStats
#>
[CmdletBinding()]
param(
    [ValidateSet('', 'smoke', 'portal-ramp', 'rps-breakpoint', 'rps-spike', 'capacity-max', 'kafka-burst', 'kafka-firehose', 'ocr-heavy-scale', 'mixed-isolation', 'soak-stability', 'standard-all')]
    [string]$Plan = '',

    [ValidateSet('read', 'async', 'mixed', 'rps', 'firehose', 'capacity', 'all')]
    [string]$Scenario = 'all',

    [ValidateSet('smoke', 'standard', 'portal-ramp')]
    [string]$Profile = 'standard',

    [ValidateNotNullOrEmpty()]
    [string]$BaseUrl = 'http://127.0.0.1:8080',

    [string]$OutputDir = '',

    [string]$FixturesDir = '',

    [string]$WorkerLabel = '',

    [int]$BurstCount = 100,

    [int]$OcrCount = 30,

    [int]$PeakRps = 600,

    [int]$SpikeRps = 700,

    [int]$MaxRps = 2000,

    [int]$MaxVus = 1000,

    [int]$FirehoseCount = 300,

    [int]$FirehoseVus = 30,

    [switch]$StressLogin,

    [switch]$NoAbortOnCollapse,

    [switch]$SkipConfirm,

    [switch]$CollectDockerStats,

    [switch]$AllowRemoteQa,

    [string]$EnvironmentLabel = 'Local Docker QA (2 AI Workers)',

    [ValidateNotNullOrEmpty()]
    [string]$Python = 'python',

    [ValidateNotNullOrEmpty()]
    [string]$K6 = 'k6',

    [switch]$PlanOnly
)

$ErrorActionPreference = 'Stop'
$scriptDir = $PSScriptRoot
$repoRoot = Split-Path -Parent (Split-Path -Parent $scriptDir)

if (Test-Path -LiteralPath $Python -PathType Leaf) {
    $Python = (Resolve-Path -LiteralPath $Python).Path
}

$trimmedUrl = $BaseUrl.TrimEnd('/')
if ($trimmedUrl -notmatch '^https?://([^/:?#]+|\[[^\]]+\])(?::\d+)?(?:/.*)?$') {
    throw "Invalid -BaseUrl '$BaseUrl'. Expected http(s)://host[:port]."
}
$targetHost = $Matches[1]
$isLoopback = $targetHost -match '^(localhost|127\.0\.0\.1|\[::1\]|::1)$'
if (-not $isLoopback -and -not $AllowRemoteQa) {
    throw "Refusing non-loopback BaseUrl '$trimmedUrl' without -AllowRemoteQa. Load tests must target an authorized isolated QA stack."
}

if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $OutputDir = Join-Path $repoRoot ".qa\load-test\$stamp"
}
if ([string]::IsNullOrWhiteSpace($FixturesDir)) {
    $FixturesDir = Join-Path $repoRoot '.qa\load-test\fixtures'
}

$effectiveProfile = $Profile
$effectivePlan = $Plan
$runs = [System.Collections.Generic.List[hashtable]]::new()

if ($Plan -eq 'smoke') {
    $effectiveProfile = 'smoke'
    $runs.Add(@{ key = 'read'; js = 'k6-read-portal.js'; plan = 'smoke' })
    $runs.Add(@{ key = 'async'; js = 'k6-async-kafka.js'; plan = 'smoke' })
    $runs.Add(@{ key = 'mixed'; js = 'k6-mixed-isolation.js'; plan = 'smoke' })
    $runs.Add(@{ key = 'rps'; js = 'k6-rps-stress.js'; plan = 'smoke' })
    $runs.Add(@{ key = 'capacity'; js = 'k6-rps-stress.js'; plan = 'capacity-smoke' })
    $runs.Add(@{ key = 'firehose'; js = 'k6-kafka-firehose.js'; plan = 'smoke' })
} elseif ($Plan -eq 'portal-ramp') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'read'; js = 'k6-read-portal.js'; plan = 'portal-ramp' })
} elseif ($Plan -eq 'rps-breakpoint') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'rps'; js = 'k6-rps-stress.js'; plan = 'rps-breakpoint' })
} elseif ($Plan -eq 'rps-spike') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'rps'; js = 'k6-rps-stress.js'; plan = 'rps-spike' })
} elseif ($Plan -eq 'capacity-max') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'capacity'; js = 'k6-rps-stress.js'; plan = 'capacity-max' })
} elseif ($Plan -eq 'kafka-burst') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'async'; js = 'k6-async-kafka.js'; plan = 'kafka-burst' })
} elseif ($Plan -eq 'kafka-firehose') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'firehose'; js = 'k6-kafka-firehose.js'; plan = 'kafka-firehose' })
} elseif ($Plan -eq 'ocr-heavy-scale') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'async'; js = 'k6-async-kafka.js'; plan = 'ocr-heavy-scale' })
} elseif ($Plan -eq 'mixed-isolation') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'mixed'; js = 'k6-mixed-isolation.js'; plan = 'mixed-isolation' })
} elseif ($Plan -eq 'soak-stability') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'mixed'; js = 'k6-mixed-isolation.js'; plan = 'soak-stability' })
} elseif ($Plan -eq 'standard-all') {
    $effectiveProfile = 'standard'
    $runs.Add(@{ key = 'read'; js = 'k6-read-portal.js'; plan = 'standard' })
    $runs.Add(@{ key = 'async'; js = 'k6-async-kafka.js'; plan = 'standard' })
    $runs.Add(@{ key = 'mixed'; js = 'k6-mixed-isolation.js'; plan = 'mixed-isolation' })
    $runs.Add(@{ key = 'rps'; js = 'k6-rps-stress.js'; plan = 'rps-breakpoint' })
    $runs.Add(@{ key = 'firehose'; js = 'k6-kafka-firehose.js'; plan = 'kafka-firehose' })
} else {
    $selected = if ($Scenario -eq 'all') { @('read', 'async') } else { @($Scenario) }
    foreach ($sc in $selected) {
        if ($sc -eq 'read') {
            $runs.Add(@{ key = 'read'; js = 'k6-read-portal.js'; plan = $Profile })
        } elseif ($sc -eq 'async') {
            $runs.Add(@{ key = 'async'; js = 'k6-async-kafka.js'; plan = $Profile })
        } elseif ($sc -eq 'mixed') {
            $runs.Add(@{ key = 'mixed'; js = 'k6-mixed-isolation.js'; plan = $(if ($Profile -eq 'smoke') { 'smoke' } else { 'mixed-isolation' }) })
        } elseif ($sc -eq 'rps') {
            $runs.Add(@{ key = 'rps'; js = 'k6-rps-stress.js'; plan = $(if ($Profile -eq 'smoke') { 'smoke' } else { 'rps-breakpoint' }) })
        } elseif ($sc -eq 'capacity') {
            $runs.Add(@{ key = 'capacity'; js = 'k6-rps-stress.js'; plan = $(if ($Profile -eq 'smoke') { 'capacity-smoke' } else { 'capacity-max' }) })
        } elseif ($sc -eq 'firehose') {
            $runs.Add(@{ key = 'firehose'; js = 'k6-kafka-firehose.js'; plan = $(if ($Profile -eq 'smoke') { 'smoke' } else { 'kafka-firehose' }) })
        }
    }
}

$plannedSteps = [System.Collections.Generic.List[string]]::new()
$plannedSteps.Add("Target BaseUrl: $trimmedUrl (loopback=$isLoopback, allowRemote=$($AllowRemoteQa.IsPresent))")
$plannedSteps.Add("Plan: $(if ($effectivePlan) { $effectivePlan } else { "$Scenario/$effectiveProfile" }) | FixturesDir: $FixturesDir | OutputDir: $OutputDir")
$plannedSteps.Add("Generate heavy PDFs: $Python $scriptDir\generate_fixtures.py --output-dir $FixturesDir")
if ($CollectDockerStats) {
    $plannedSteps.Add("Background Docker stats: $Python $scriptDir\collect_docker_stats.py --output-csv $OutputDir\docker-stats.csv --output-summary $OutputDir\docker-stats-summary.json")
}
foreach ($r in $runs) {
    $key = $r.key
    $jsFile = $r.js
    $subPlan = $r.plan
    $plannedSteps.Add("k6 ($key / $subPlan): $K6 run --out json=$OutputDir\raw-$key.ndjson $scriptDir\$jsFile (K6_WEB_DASHBOARD_EXPORT=$OutputDir\k6-dashboard-$key.html)")
}
$plannedSteps.Add("Report generator: $Python $scriptDir\generate_report.py --output-dir $OutputDir --environment-label `"$EnvironmentLabel`"")

if ($PlanOnly) {
    Write-Output '==> Load test execution plan (PlanOnly: nothing executed)'
    foreach ($line in $plannedSteps) {
        Write-Output "  - $line"
    }
    exit 0
}

$k6Cmd = Get-Command $K6 -ErrorAction SilentlyContinue
if (-not $k6Cmd) {
    throw "k6 executable '$K6' was not found in PATH."
}

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
$resolvedOutputDir = (Resolve-Path -LiteralPath $OutputDir).Path

Write-Output "==> Ensuring multi-tier synthetic PDF fixtures in $FixturesDir..."
& $Python (Join-Path $scriptDir 'generate_fixtures.py') --output-dir $FixturesDir
if ($LASTEXITCODE -ne 0) {
    throw "generate_fixtures.py exited with code $LASTEXITCODE"
}
$resolvedFixturesDir = ((Resolve-Path -LiteralPath $FixturesDir).Path -replace '\\', '/')

$dockerCsvPath = Join-Path $resolvedOutputDir 'docker-stats.csv'
$dockerSummaryPath = Join-Path $resolvedOutputDir 'docker-stats-summary.json'
$dockerStopFile = Join-Path $resolvedOutputDir 'docker-stats.stop'
$collectorProc = $null

if ($CollectDockerStats) {
    if (Test-Path -LiteralPath $dockerStopFile) {
        Remove-Item -LiteralPath $dockerStopFile -Force
    }
    $collectorArgs = @(
        (Join-Path $scriptDir 'collect_docker_stats.py'),
        '--output-csv', $dockerCsvPath,
        '--output-summary', $dockerSummaryPath,
        '--interval', '2',
        '--stop-file', $dockerStopFile
    )
    $collectorProc = Start-Process -FilePath $Python -ArgumentList $collectorArgs -NoNewWindow -PassThru
    Write-Output "==> Started Docker stats collector (PID $($collectorProc.Id))"
}

$envKeys = @(
    'LOAD_BASE_URL', 'LOAD_PROFILE', 'LOAD_PLAN', 'LOAD_ALLOW_REMOTE_QA',
    'LOAD_SUMMARY_PATH', 'LOAD_FIXTURES_DIR', 'LOAD_WORKER_LABEL',
    'LOAD_BURST_COUNT', 'LOAD_OCR_COUNT', 'LOAD_PEAK_RPS', 'LOAD_SPIKE_RPS',
    'LOAD_MAX_RPS', 'LOAD_MAX_VUS', 'LOAD_NO_ABORT',
    'LOAD_FIREHOSE_COUNT', 'LOAD_FIREHOSE_VUS', 'LOAD_STRESS_LOGIN', 'LOAD_SKIP_CONFIRM',
    'K6_WEB_DASHBOARD', 'K6_WEB_DASHBOARD_EXPORT', 'K6_WEB_DASHBOARD_PERIOD', 'K6_WEB_DASHBOARD_PORT'
)
$savedEnv = @{}
foreach ($k in $envKeys) {
    $savedEnv[$k] = [Environment]::GetEnvironmentVariable($k, 'Process')
}

$summaryPaths = @{}
$ndjsonPaths = @{}
$k6Failed = $false

try {
    $env:LOAD_BASE_URL = $trimmedUrl
    $env:LOAD_PROFILE = $effectiveProfile
    $env:LOAD_ALLOW_REMOTE_QA = if ($AllowRemoteQa) { 'true' } else { 'false' }
    $env:LOAD_FIXTURES_DIR = $resolvedFixturesDir
    $env:LOAD_WORKER_LABEL = $WorkerLabel
    $env:LOAD_BURST_COUNT = [string]$BurstCount
    $env:LOAD_OCR_COUNT = [string]$OcrCount
    $env:LOAD_PEAK_RPS = [string]$PeakRps
    $env:LOAD_SPIKE_RPS = [string]$SpikeRps
    $env:LOAD_MAX_RPS = [string]$MaxRps
    $env:LOAD_MAX_VUS = [string]$MaxVus
    $env:LOAD_NO_ABORT = if ($NoAbortOnCollapse) { 'true' } else { 'false' }
    $env:LOAD_FIREHOSE_COUNT = [string]$FirehoseCount
    $env:LOAD_FIREHOSE_VUS = [string]$FirehoseVus
    $env:LOAD_STRESS_LOGIN = if ($StressLogin) { 'true' } else { 'false' }
    $env:LOAD_SKIP_CONFIRM = if ($SkipConfirm) { 'true' } else { 'false' }
    $env:K6_WEB_DASHBOARD = 'true'
    $env:K6_WEB_DASHBOARD_PERIOD = '1s'
    $env:K6_WEB_DASHBOARD_PORT = '-1'

    foreach ($r in $runs) {
        $key = $r.key
        $jsPath = Join-Path $scriptDir $r.js
        $summaryPath = Join-Path $resolvedOutputDir "summary-$key.json"
        $ndjsonPath = Join-Path $resolvedOutputDir "raw-$key.ndjson"
        $dashboardPath = (Join-Path $resolvedOutputDir "k6-dashboard-$key.html") -replace '\\', '/'

        $env:LOAD_PLAN = $r.plan
        $env:LOAD_SUMMARY_PATH = $summaryPath
        $env:K6_WEB_DASHBOARD_EXPORT = $dashboardPath

        Write-Output "==> Running k6 '$key' (plan=$($r.plan))..."
        & $k6Cmd.Source run --summary-trend-stats "min,avg,med,p(90),p(95),p(99),max" --out "json=$ndjsonPath" $jsPath
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "k6 '$key' exited with code $LASTEXITCODE (thresholds may have failed, continuing report generation)."
            $k6Failed = $true
        }

        $summaryPaths[$key] = $summaryPath
        $ndjsonPaths[$key] = $ndjsonPath
    }
} finally {
    foreach ($entry in $savedEnv.GetEnumerator()) {
        if ($null -eq $entry.Value) {
            Remove-Item -Path ("Env:" + $entry.Key) -ErrorAction SilentlyContinue
        } else {
            Set-Item -Path ("Env:" + $entry.Key) -Value $entry.Value
        }
    }

    if ($null -ne $collectorProc) {
        New-Item -ItemType File -Path $dockerStopFile -Force | Out-Null
        if (-not $collectorProc.HasExited) {
            $null = $collectorProc.WaitForExit(10000)
            if (-not $collectorProc.HasExited) {
                Stop-Process -Id $collectorProc.Id -Force -ErrorAction SilentlyContinue
            }
        }
        Remove-Item -LiteralPath $dockerStopFile -ErrorAction SilentlyContinue
    }
}

$reportArgs = @(
    (Join-Path $scriptDir 'generate_report.py'),
    '--output-dir', $resolvedOutputDir,
    '--environment-label', $EnvironmentLabel
)
if ($summaryPaths.ContainsKey('read') -and (Test-Path -LiteralPath $summaryPaths['read'])) {
    $reportArgs += @('--read-summary', $summaryPaths['read'])
}
if ($ndjsonPaths.ContainsKey('read') -and (Test-Path -LiteralPath $ndjsonPaths['read'])) {
    $reportArgs += @('--read-ndjson', $ndjsonPaths['read'])
}
if ($summaryPaths.ContainsKey('async') -and (Test-Path -LiteralPath $summaryPaths['async'])) {
    $reportArgs += @('--async-summary', $summaryPaths['async'])
}
if ($ndjsonPaths.ContainsKey('async') -and (Test-Path -LiteralPath $ndjsonPaths['async'])) {
    $reportArgs += @('--async-ndjson', $ndjsonPaths['async'])
}
if ($summaryPaths.ContainsKey('mixed') -and (Test-Path -LiteralPath $summaryPaths['mixed'])) {
    $reportArgs += @('--mixed-summary', $summaryPaths['mixed'])
}
if ($ndjsonPaths.ContainsKey('mixed') -and (Test-Path -LiteralPath $ndjsonPaths['mixed'])) {
    $reportArgs += @('--mixed-ndjson', $ndjsonPaths['mixed'])
}
if ($summaryPaths.ContainsKey('rps') -and (Test-Path -LiteralPath $summaryPaths['rps'])) {
    $reportArgs += @('--rps-summary', $summaryPaths['rps'])
}
if ($ndjsonPaths.ContainsKey('rps') -and (Test-Path -LiteralPath $ndjsonPaths['rps'])) {
    $reportArgs += @('--rps-ndjson', $ndjsonPaths['rps'])
}
if ($summaryPaths.ContainsKey('firehose') -and (Test-Path -LiteralPath $summaryPaths['firehose'])) {
    $reportArgs += @('--firehose-summary', $summaryPaths['firehose'])
}
if ($summaryPaths.ContainsKey('capacity') -and (Test-Path -LiteralPath $summaryPaths['capacity'])) {
    $reportArgs += @('--capacity-summary', $summaryPaths['capacity'])
}
if ($ndjsonPaths.ContainsKey('capacity') -and (Test-Path -LiteralPath $ndjsonPaths['capacity'])) {
    $reportArgs += @('--capacity-ndjson', $ndjsonPaths['capacity'])
}
if ($CollectDockerStats -and (Test-Path -LiteralPath $dockerCsvPath)) {
    $reportArgs += @('--docker-stats-csv', $dockerCsvPath)
}

Write-Output "==> Generating Vietnamese charts & report-3.7.5.md in $resolvedOutputDir..."
& $Python @reportArgs
if ($LASTEXITCODE -ne 0) {
    throw "generate_report.py exited with code $LASTEXITCODE"
}

Write-Output "==> Load test artifacts ready in: $resolvedOutputDir"
if ($k6Failed) {
    exit 1
}
