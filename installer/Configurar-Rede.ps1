param(
    [Parameter(Mandatory = $true)][string]$NomeServidor,
    [string]$EnderecoIP,
    [ValidateRange(1024,65535)][int]$Porta = 41777,
    [string]$FusoHorario = 'America/Sao_Paulo',
    [switch]$RedeGuiada
)
$ErrorActionPreference = 'Stop'
if ($NomeServidor -notmatch '^[a-zA-Z0-9.-]+$') { throw 'Informe um nome de rede valido.' }
$IP = $null
if ($EnderecoIP -and (![Net.IPAddress]::TryParse($EnderecoIP,[ref]$IP) -or $IP.AddressFamily -ne 'InterNetwork' -or $IP.ToString() -ne $EnderecoIP)) {
    throw 'Informe um endereco IPv4 valido.'
}
if ($RedeGuiada -and !$EnderecoIP) { throw 'A configuracao guiada precisa do endereco da rede cabeada.' }
$Pasta = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Dados = Join-Path $Pasta 'dados'
$Arquivo = Join-Path $Dados 'servidor.json'
if (Test-Path -LiteralPath $Arquivo) { throw "Preserve a configuracao atual e edite o arquivo existente: $Arquivo" }
if ([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Porta) { throw 'Encerre primeiro o servidor Agenda Alldev.' }
New-Item -ItemType Directory -Force -Path $Dados | Out-Null
$Bytes = New-Object byte[] 32
$Gerador = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try { $Gerador.GetBytes($Bytes) } finally { $Gerador.Dispose() }
$Senha = [Convert]::ToBase64String($Bytes)
$RSA = [System.Security.Cryptography.RSACng]::new(3072)
$Cert = $null
try {
    $Requisicao = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
        "CN=$NomeServidor", $RSA, [System.Security.Cryptography.HashAlgorithmName]::SHA256,
        [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
    )
    $SAN = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $SAN.AddDnsName('localhost')
    if ($NomeServidor -ne 'localhost') { $SAN.AddDnsName($NomeServidor) }
    if ($IP) { $SAN.AddIpAddress($IP) }
    $Requisicao.CertificateExtensions.Add($SAN.Build())
    $Requisicao.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
    $Uso = [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature -bor [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyEncipherment
    $Requisicao.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($Uso,$true))
    $Finalidades = [System.Security.Cryptography.OidCollection]::new()
    [void]$Finalidades.Add([System.Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
    $Requisicao.CertificateExtensions.Add([System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($Finalidades,$false))
    $Agora = [DateTimeOffset]::UtcNow
    $Cert = $Requisicao.CreateSelfSigned($Agora.AddMinutes(-5),$Agora.AddYears(2))
    $Publico = $Cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)
    $Pfx = $Cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,$Senha)
    [IO.File]::WriteAllBytes((Join-Path $Dados 'agenda-servidor.pfx'),$Pfx)
    [IO.File]::WriteAllBytes((Join-Path $Dados 'agenda-publico.cer'),$Publico)
    $Impressao = $Cert.Thumbprint
} finally {
    if ($Cert) { $Cert.Dispose() }
    $RSA.Dispose()
}
Set-Content -LiteralPath (Join-Path $Dados 'agenda-servidor.senha') -Value $Senha -Encoding Ascii
$Config = @{ host = '0.0.0.0'; port = $Porta; pfx = 'agenda-servidor.pfx'; pfxPasswordFile = 'agenda-servidor.senha'; timezone = $FusoHorario }
if ($RedeGuiada) {
    $Config.host = '127.0.0.1'
    $Config.networkAddress = $EnderecoIP
}
$Config | ConvertTo-Json | Set-Content -LiteralPath $Arquivo -Encoding UTF8
Write-Host "Certificado publico: $(Join-Path $Dados 'agenda-publico.cer')"
$Endereco = if ($RedeGuiada) { $EnderecoIP } else { $NomeServidor }
Write-Host "Endereco na rede: https://$($Endereco):$Porta"
Write-Host "Impressao digital: $Impressao"
