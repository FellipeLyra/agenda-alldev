$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$Pasta = Split-Path -Parent $PSScriptRoot
$Dados = Join-Path $Pasta 'dados'
$Config = Join-Path $Dados 'servidor.json'
$Certificado = Join-Path $Dados 'agenda-publico.cer'
$Porta = 41777
$Configurando = $false
function Avisar([string]$Mensagem) {
    [System.Windows.Forms.MessageBox]::Show($Mensagem,'Agenda Alldev') | Out-Null
}
function Liberar-Descoberta([string]$IPv4) {
    if ((Get-NetFirewallRule -Name "AgendaAlldev-Ethernet-$IPv4" -ErrorAction SilentlyContinue) -and
        (Get-NetFirewallRule -Name "AgendaAlldev-Descoberta-$IPv4" -ErrorAction SilentlyContinue)) { return }
    $PowerShell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $Firewall = Join-Path $PSScriptRoot 'Liberar-Ethernet.ps1'
    $Entrada = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $Firewall + '" -IPv4 ' + $IPv4
    $Processo = Start-Process -FilePath $PowerShell -ArgumentList $Entrada -Verb RunAs -PassThru -Wait
    if ($Processo.ExitCode -ne 0) { throw 'O Windows nao liberou a conexao da Agenda.' }
}
function Mostrar-Codigo([string]$Codigo) {
    $Janela = New-Object Windows.Forms.Form
    $Janela.Text = 'Agenda Alldev na rede'
    $Janela.StartPosition = 'CenterScreen'
    $Janela.ClientSize = [Drawing.Size]::new(455,155)
    $Titulo = New-Object Windows.Forms.Label
    $Titulo.SetBounds(16,14,424,28)
    $Titulo.Text = 'Envie este codigo para quem vai se conectar.'
    $Campo = New-Object Windows.Forms.TextBox
    $Campo.SetBounds(16,48,422,32)
    $Campo.ReadOnly = $true
    $Campo.Font = [Drawing.Font]::new('Consolas',14)
    $Campo.Text = ($Codigo -replace '(.{4})(?=.)','$1 ')
    $Copiar = New-Object Windows.Forms.Button
    $Copiar.SetBounds(16,104,125,34)
    $Copiar.Text = 'Copiar codigo'
    $Copiar.Add_Click({ [Windows.Forms.Clipboard]::SetText($Campo.Text); $Copiar.Text='Copiado' })
    $Abrir = New-Object Windows.Forms.Button
    $Abrir.SetBounds(310,104,128,34)
    $Abrir.Text = 'Abrir Agenda'
    $Abrir.DialogResult = 'OK'
    $Janela.Controls.AddRange(@($Titulo,$Campo,$Copiar,$Abrir))
    $Janela.AcceptButton = $Abrir
    try { return ($Janela.ShowDialog() -eq 'OK') }
    finally { $Janela.Dispose() }
}
function Encerrar-ServidorAtivo {
    $Portas = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if (!($Portas.Port -contains $Porta)) { return }
    $Controle = Join-Path $Dados 'server-control.json'
    $Instrucao = 'A porta da Agenda ja esta em uso. Se a Agenda estiver aberta, use Configuracoes > Servidor e backup > Encerrar servidor e reabra este assistente.'
    if (!(Test-Path -LiteralPath $Controle)) { throw $Instrucao }
    $Registro = Get-Content -LiteralPath $Controle -Raw | ConvertFrom-Json
    $Token = [string]$Registro.token
    if ($Token -notmatch '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or !$Registro.pid) { throw $Instrucao }
    $Agenda = Get-Process -Id $Registro.pid -ErrorAction SilentlyContinue
    $Runtime = Join-Path $Pasta 'runtime\node.exe'
    if (!$Agenda -or $Agenda.Path -ne $Runtime) { throw $Instrucao }
    $Sinal = Join-Path $Dados "stop-$Token.request"
    New-Item -ItemType File -Path $Sinal -Force | Out-Null
    if (!$Agenda.WaitForExit(30000)) { throw 'A Agenda ainda esta finalizando uma operacao. Tente compartilhar novamente em alguns instantes.' }
}
$Mutex = New-Object System.Threading.Mutex -ArgumentList $false,'Local\AgendaAlldev-Compartilhar'
if (!$Mutex.WaitOne(0)) {
    $Mutex.Dispose()
    Avisar 'O assistente de compartilhamento ja esta aberto.'
    return
}
try {
    if (Test-Path -LiteralPath $Config) {
        $Atual = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json
        if (!$Atual.networkAddress -or !(Test-Path -LiteralPath $Certificado)) {
            throw 'Este servidor ja usa uma configuracao de rede personalizada. Use o endereco HTTPS definido pelo administrador.'
        }
        $IPv4 = [string]$Atual.networkAddress
    } else {
        $Candidatos = @(foreach ($Adaptador in (Get-NetAdapter -Physical | Where-Object { $_.MediaType -eq '802.3' -and $_.Status -eq 'Up' })) {
            Get-NetIPAddress -InterfaceIndex $Adaptador.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
                $_.AddressState -eq 'Preferred' -and $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)'
            }
        })
        if ($Candidatos.Count -eq 0) { throw 'Conecte o servidor a uma rede Ethernet com um endereco IPv4 privado.' }
        $Alvo = $Candidatos[0]
        if ($Candidatos.Count -gt 1) {
            $Escolha = New-Object Windows.Forms.Form
            $Escolha.Text = 'Escolher Ethernet da Agenda'
            $Escolha.StartPosition = 'CenterScreen'
            $Escolha.Width = 420
            $Escolha.Height = 140
            $Lista = New-Object Windows.Forms.ComboBox
            $Lista.SetBounds(15,15,370,27)
            $Lista.DropDownStyle = 'DropDownList'
            foreach ($Candidato in $Candidatos) { [void]$Lista.Items.Add("$($Candidato.InterfaceAlias) - $($Candidato.IPAddress)") }
            $Lista.SelectedIndex = 0
            $Confirmar = New-Object Windows.Forms.Button
            $Confirmar.SetBounds(290,50,95,30)
            $Confirmar.Text = 'Continuar'
            $Confirmar.DialogResult = 'OK'
            $Escolha.Controls.AddRange(@($Lista,$Confirmar))
            $Escolha.AcceptButton = $Confirmar
            if ($Escolha.ShowDialog() -ne 'OK') { $Escolha.Dispose(); return }
            $Alvo = $Candidatos[$Lista.SelectedIndex]
            $Escolha.Dispose()
        }
        $Perfil = Get-NetConnectionProfile -InterfaceIndex $Alvo.InterfaceIndex
        if ($Perfil.NetworkCategory -notin @('Private','DomainAuthenticated')) {
            throw 'O Windows classificou esta Ethernet como rede publica. Em Configuracoes > Rede e Internet > Ethernet, selecione o perfil Privado se for a rede confiavel da empresa. Depois reabra este assistente.'
        }
        $IPv4 = $Alvo.IPAddress
        $Aceite = [System.Windows.Forms.MessageBox]::Show("Compartilhar a Agenda somente na Ethernet $($Alvo.InterfaceAlias) ($IPv4)? A Agenda sera reiniciada. O Windows pedira permissao para liberar a porta local e confiar no certificado.",'Agenda Alldev','OKCancel','Question')
        if ($Aceite -ne 'OK') { return }
        $Configurando = $true
        Liberar-Descoberta $IPv4
        Encerrar-ServidorAtivo
        & (Join-Path $PSScriptRoot 'Configurar-Rede.ps1') -NomeServidor $env:COMPUTERNAME -EnderecoIP $IPv4 -Porta $Porta -RedeGuiada
    }
    $Atual = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json
    $Porta = $Atual.port
    if (!(Get-NetIPAddress -AddressFamily IPv4 -IPAddress $IPv4 -ErrorAction SilentlyContinue)) {
        throw "O servidor nao esta mais no endereco $IPv4. Use um IP reservado no roteador e atualize a configuracao de rede."
    }
    if (!$Configurando) { Liberar-Descoberta $IPv4 }
    $Publico = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList $Certificado
    $Confiavel = "Cert:\CurrentUser\Root\$($Publico.Thumbprint)"
    if (!(Test-Path -LiteralPath $Confiavel)) {
        Import-Certificate -FilePath $Certificado -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
        if (!(Test-Path -LiteralPath $Confiavel)) { throw 'Autorize o certificado da Agenda para concluir a configuracao.' }
    }
    & (Join-Path $Pasta 'Start-Agenda.ps1') -SemNavegador
    $Limite = [DateTime]::UtcNow.AddSeconds(6)
    $Pronto = $false
    $Endereco = "https://$($IPv4):$Porta"
    do {
        try {
            $Saude = Invoke-RestMethod -UseBasicParsing -Uri "$Endereco/api/health" -TimeoutSec 2
            $Local = Invoke-RestMethod -UseBasicParsing -Uri "https://localhost:$Porta/api/health" -TimeoutSec 2
            $Pronto = $Saude.product -eq 'Agenda Alldev' -and $Saude.secure -and $Local.connectionCode -match '^[0-9]{20}$'
        } catch { Start-Sleep -Milliseconds 200 }
    } until ($Pronto -or [DateTime]::UtcNow -ge $Limite)
    if (!$Pronto) { throw "O servidor ainda nao respondeu em $Endereco. Verifique servidor-erros.log na pasta da Agenda." }
    if (Mostrar-Codigo $Local.connectionCode) { Start-Process "https://localhost:$Porta" }
} catch {
    $Mensagem = $_.Exception.Message
    if ($Configurando -and !(Test-Path -LiteralPath $Config)) {
        try { & (Join-Path $Pasta 'Start-Agenda.ps1') -SemNavegador }
        catch { $Mensagem += " Nao foi possivel reiniciar a Agenda: $($_.Exception.Message)" }
    }
    Avisar $Mensagem
} finally {
    $Mutex.ReleaseMutex()
    $Mutex.Dispose()
}
