param([switch]$SemNavegador)
$ErrorActionPreference = 'Stop'
$Pasta = Split-Path -Parent $MyInvocation.MyCommand.Path
$Runtime = Join-Path $Pasta 'runtime\node.exe'
if (!(Test-Path -LiteralPath $Runtime)) { $Runtime = (Get-Command node.exe).Source }
$Dados = Join-Path $Pasta 'dados'
$Arquivo = Join-Path $Dados 'servidor.json'
$Config = @{ port = 41777 }
if (Test-Path -LiteralPath $Arquivo) { $Config = Get-Content -Raw -LiteralPath $Arquivo | ConvertFrom-Json }
$Porta = if ($Config.port) { $Config.port } else { 41777 }
$Protocolo = if ($Config.pfx -or $Config.cert) { 'https' } else { 'http' }
$Endereco = "http://127.0.0.1:$Porta"
if ($Protocolo -eq 'https') { $Endereco = "https://localhost:$Porta" }
function Testar-Porta {
    $Cliente = New-Object System.Net.Sockets.TcpClient
    try { $Cliente.Connect('127.0.0.1', $Porta); return $true }
    catch { return $false }
    finally { $Cliente.Dispose() }
}
if (!(Testar-Porta)) {
    $Anterior = $env:ALLDEV_LOCAL_CONTROL
    $env:ALLDEV_LOCAL_CONTROL = '1'
    try {
        Start-Process -FilePath $Runtime -ArgumentList 'server.mjs' -WorkingDirectory $Pasta -WindowStyle Hidden -RedirectStandardOutput (Join-Path $Pasta 'servidor.log') -RedirectStandardError (Join-Path $Pasta 'servidor-erros.log')
    } finally {
        $env:ALLDEV_LOCAL_CONTROL = $Anterior
    }
    for ($i = 0; $i -lt 25; $i++) {
        if (Testar-Porta) { break }
        Start-Sleep -Milliseconds 200
    }
}
if (!$SemNavegador) { Start-Process $Endereco }
