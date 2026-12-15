param(
    [Parameter(Mandatory = $true)][string]$NomeServidor,
    [string]$EnderecoIP,
    [ValidateRange(1024,65535)][int]$Porta = 41777,
    [string]$FusoHorario = 'America/Sao_Paulo',
    [switch]$RedeGuiada
)
$ErrorActionPreference = 'Stop'
if ($NomeServidor -notmatch '^[a-zA-Z0-9.-]+$') { throw 'Informe um nome de rede valido.' }
if ($EnderecoIP -and $EnderecoIP -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { throw 'Informe um endereco IPv4 valido.' }
if ($RedeGuiada -and !$EnderecoIP) { throw 'A configuracao guiada precisa do endereco da rede cabeada.' }
$Pasta = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Dados = Join-Path $Pasta 'dados'
$Arquivo = Join-Path $Dados 'servidor.json'
if (Test-Path -LiteralPath $Arquivo) { throw "Preserve a configuracao atual e edite o arquivo existente: $Arquivo" }
if ([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Porta) { throw 'Encerre primeiro o servidor Agenda Alldev.' }
New-Item -ItemType Directory -Force -Path $Dados | Out-Null
$Nomes = "DNS=localhost&DNS=$NomeServidor"
if ($EnderecoIP) { $Nomes += "&IPAddress=$EnderecoIP" }
$Cert = New-SelfSignedCertificate -Type Custom -Subject "CN=$NomeServidor" -TextExtension @("2.5.29.17={text}$Nomes","2.5.29.37={text}1.3.6.1.5.5.7.3.1","2.5.29.19={critical}{hex}3000") -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256 -KeyUsage DigitalSignature,KeyEncipherment -KeyExportPolicy Exportable -Provider 'Microsoft Enhanced RSA and AES Cryptographic Provider' -CertStoreLocation 'Cert:\CurrentUser\My' -NotAfter (Get-Date).AddYears(2)
$Bytes = New-Object byte[] 32
$Gerador = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $Gerador.GetBytes($Bytes) } finally { $Gerador.Dispose() }
$Senha = [Convert]::ToBase64String($Bytes)
$Protegida = ConvertTo-SecureString -AsPlainText -Force -String $Senha
Export-PfxCertificate -Cert $Cert -FilePath (Join-Path $Dados 'agenda-servidor.pfx') -Password $Protegida | Out-Null
Export-Certificate -Cert $Cert -FilePath (Join-Path $Dados 'agenda-publico.cer') | Out-Null
Set-Content -LiteralPath (Join-Path $Dados 'agenda-servidor.senha') -Value $Senha -Encoding Ascii
$Config = @{ host = '0.0.0.0'; port = $Porta; pfx = 'agenda-servidor.pfx'; pfxPasswordFile = 'agenda-servidor.senha'; timezone = $FusoHorario }
if ($RedeGuiada) {
    $Config.host = '127.0.0.1'
    $Config.networkAddress = $EnderecoIP
}
$Config | ConvertTo-Json | Set-Content -LiteralPath $Arquivo -Encoding UTF8
Write-Host "Certificado publico: $(Join-Path $Dados 'agenda-publico.cer')"
Write-Host "Endereco na rede: https://$($NomeServidor):$Porta"
Write-Host "Impressao digital: $($Cert.Thumbprint)"
