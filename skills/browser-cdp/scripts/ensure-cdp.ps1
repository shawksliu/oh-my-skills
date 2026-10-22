param(
    [int]$Port = 9222
)

$ErrorActionPreference = "Stop"

$endpoint = "http://127.0.0.1:$Port/json/version"

try {
    $response = Invoke-RestMethod -Uri $endpoint -TimeoutSec 2 -ErrorAction Stop
    $wsUrl = $response.webSocketDebuggerUrl
    if (-not $wsUrl) {
        throw "Missing webSocketDebuggerUrl in response"
    }

    $uri = [System.Uri]$wsUrl
    $activePortContent = "$($uri.Port)`n$($uri.PathAndQuery)"

    $userDataDir = Join-Path $env:LOCALAPPDATA "Google\Chrome\User Data"
    if (-not (Test-Path $userDataDir)) {
        New-Item -ItemType Directory -Path $userDataDir -Force | Out-Null
    }

    $targetFile = Join-Path $userDataDir "DevToolsActivePort"
    [System.IO.File]::WriteAllText($targetFile, $activePortContent, [System.Text.Encoding]::ASCII)

    [PSCustomObject]@{
        status = "ready"
        port = $uri.Port
        wsUrl = $wsUrl
        activePortFile = $targetFile
    } | ConvertTo-Json -Compress
}
catch {
    $launchCmd = "& `"C:\Program Files\Google\Chrome\Application\chrome.exe`" --remote-debugging-port=$Port"
    [PSCustomObject]@{
        status = "not_running"
        port = $Port
        error = $_.Exception.Message
        launchCommand = $launchCmd
    } | ConvertTo-Json -Compress
}
