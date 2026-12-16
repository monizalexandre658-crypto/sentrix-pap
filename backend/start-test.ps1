# Launch backend using sentrix_test database
# Reads DATABASE_URL from .env.test at runtime — no credentials embedded

$envFile = Join-Path $PSScriptRoot ".env.test"
Get-Content $envFile | Where-Object { $_ -match "^[A-Z_]+=.+" } | ForEach-Object {
    $parts = $_ -split "=", 2
    $key = $parts[0]
    $val = $parts[1] -replace '^"', "" -replace '"$', ""
    [System.Environment]::SetEnvironmentVariable($key, $val, "Process")
}

Write-Host "Backend starting with database: sentrix_test"
npm run dev
