# SentriX - cria a PHONE_KEY_ENC_KEY no .env do backend (32 bytes aleatorios, em base64).
# Nao mostra a chave e nao faz nada se ela ja existir. Nao altera mais nenhuma linha do .env.
$envFile = 'C:\Users\user\SENTRIX\backend\.env'
if (-not (Test-Path $envFile)) { Write-Host "Nao encontrei $envFile" -ForegroundColor Red; exit 1 }
if (Select-String -Path $envFile -Pattern '^PHONE_KEY_ENC_KEY=' -Quiet) {
  Write-Host 'A chave ja existe no .env: nada feito.' -ForegroundColor Yellow
  exit 0
}
$b = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
$raw = [IO.File]::ReadAllText($envFile)
$sep = if ($raw.Length -gt 0 -and -not $raw.EndsWith("`n")) { "`r`n" } else { '' }
[IO.File]::AppendAllText($envFile, $sep + 'PHONE_KEY_ENC_KEY=' + [Convert]::ToBase64String($b) + "`r`n")
[Array]::Clear($b, 0, $b.Length)
Write-Host 'Chave criada no .env.' -ForegroundColor Green
Write-Host 'Agora abra o .env, copie o valor de PHONE_KEY_ENC_KEY e guarde-o num gestor de palavras-passe.'
