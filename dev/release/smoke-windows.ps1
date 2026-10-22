# Install -> smoke -> uninstall for the Windows installers (B20, D030).
#   pwsh dev/release/smoke-windows.ps1 -Kind msi  -File path\to\*.msi
#   pwsh dev/release/smoke-windows.ps1 -Kind nsis -File path\to\*-setup.exe
# MSI installs per machine (needs an elevated shell, as on CI runners); NSIS per user
# (D030). Checks the installed app's own report (THRESHOLD_SMOKE_OUT) and that
# uninstalling removes the executable.
param(
  [Parameter(Mandatory)][ValidateSet('msi', 'nsis')][string]$Kind,
  [Parameter(Mandatory)][string]$File
)
$ErrorActionPreference = 'Stop'
$File = (Resolve-Path $File).Path
$work = New-Item -ItemType Directory -Path (Join-Path $env:TEMP "threshold-smoke-$([guid]::NewGuid())")
$report = Join-Path $work 'smoke.json'

function Find-Exe {
  $roots = @("$env:ProgramFiles\Threshold SQL", "$env:LOCALAPPDATA\Threshold SQL", "$env:LOCALAPPDATA\Programs\Threshold SQL")
  foreach ($r in $roots) {
    $exe = Join-Path $r 'threshold-sql.exe'
    if (Test-Path $exe) { return $exe }
  }
  return $null
}

Write-Host '== install'
if ($Kind -eq 'msi') {
  $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$File`"", '/qn', '/norestart', '/l*v', "`"$work\install.log`"") -Wait -PassThru
} else {
  $p = Start-Process $File -ArgumentList '/S' -Wait -PassThru
}
if ($p.ExitCode -ne 0) { throw "installer exited $($p.ExitCode)" }
$exe = Find-Exe
if (-not $exe) { throw 'threshold-sql.exe not found after install' }
Write-Host "installed: $exe"

Write-Host '== smoke'
$env:THRESHOLD_SMOKE_OUT = $report
$app = Start-Process $exe -PassThru
if (-not $app.WaitForExit(180000)) { $app.Kill(); throw 'smoke timed out' }
Remove-Item Env:\THRESHOLD_SMOKE_OUT
if (-not (Test-Path $report)) { throw "smoke failed: no report (exit $($app.ExitCode))" }
Get-Content $report
$result = Get-Content $report -Raw | ConvertFrom-Json
if (-not $result.ok -or $app.ExitCode -ne 0) { throw "smoke failed (exit $($app.ExitCode))" }

Write-Host '== uninstall'
if ($Kind -eq 'msi') {
  $p = Start-Process msiexec.exe -ArgumentList @('/x', "`"$File`"", '/qn', '/norestart') -Wait -PassThru
} else {
  $uninstaller = Join-Path (Split-Path $exe) 'uninstall.exe'
  $p = Start-Process $uninstaller -ArgumentList '/S' -Wait -PassThru
  # The NSIS uninstaller re-launches itself from a temp copy; give it a moment.
  for ($i = 0; $i -lt 30 -and (Test-Path $exe); $i++) { Start-Sleep -Seconds 1 }
}
if ($p.ExitCode -ne 0) { throw "uninstaller exited $($p.ExitCode)" }
if (Test-Path $exe) { throw "$exe still present after uninstall" }
Write-Host "ok: $Kind installed, smoke-tested and removed"
