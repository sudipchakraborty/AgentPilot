$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
    throw 'Install Node.js 24 or later before starting AgentPilot.'
}

if (-not (Test-Path -LiteralPath 'node_modules/.package-lock.json')) {
    npm.cmd ci
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

npm.cmd run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

npm.cmd start
exit $LASTEXITCODE
