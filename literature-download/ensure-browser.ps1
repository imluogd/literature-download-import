param(
  [string]$Profile = $(if ($env:LIT_CHROME_PROFILE) { $env:LIT_CHROME_PROFILE } else { Join-Path $env:LOCALAPPDATA 'lit-paper-browser\profile-chrome' }),
  [int]$Port = $(if ($env:LIT_CDP_PORT) { [int]$env:LIT_CDP_PORT } else { 9222 }),
  [string]$StartUrl = "https://wvpn.ustc.edu.cn/"
)
$ErrorActionPreference = "Stop"

function Find-Chrome {
  if ($env:LIT_CHROME -and (Test-Path $env:LIT_CHROME)) { return $env:LIT_CHROME }
  $candidates = @(
    (Join-Path ${env:ProgramFiles} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe')
  ) | Where-Object { $_ -and (Test-Path $_) }
  if ($candidates.Count -gt 0) { return $candidates[0] }
  throw "Chrome not found. Set LIT_CHROME to chrome.exe."
}

$chrome = Find-Chrome

# Reuse an existing CDP browser.
try {
  $v = Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 3
  Write-Host "ALREADY_RUNNING $($v.Browser)"
  Write-Host "CDP http://127.0.0.1:$Port"
  exit 0
} catch { }

if (-not (Test-Path $Profile)) {
  New-Item -ItemType Directory -Path $Profile -Force | Out-Null
}

$chromeArgs = @(
  "--remote-debugging-port=$Port",
  "--user-data-dir=$Profile",
  "--profile-directory=Default",
  "--no-first-run",
  "--no-default-browser-check",
  "--hide-crash-restore-bubble",
  "--start-maximized",
  $StartUrl
)
Start-Process -FilePath $chrome -ArgumentList $chromeArgs

for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $v = Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 2
    Write-Host "STARTED $($v.Browser)"
    Write-Host "CDP http://127.0.0.1:$Port"
    Write-Host ""
    Write-Host "If the WebVPN portal asks for authentication, sign in once in this Chrome window."
    Write-Host "The session is stored in this dedicated profile; later downloads reuse it until it expires."
    exit 0
  } catch { }
}
throw "Chrome did not expose CDP on port $Port"
