param([Parameter(Mandatory = $true)][string]$IPv4)
$ErrorActionPreference = 'Stop'
try {
    $IP = Get-NetIPAddress -AddressFamily IPv4 -IPAddress $IPv4
    $Adaptador = Get-NetAdapter -Physical | Where-Object { $_.ifIndex -eq $IP.InterfaceIndex -and $_.MediaType -eq '802.3' -and $_.Status -eq 'Up' }
    if (!$Adaptador) { throw 'Selecione um endereco IPv4 de uma Ethernet fisica.' }
    $Perfil = Get-NetConnectionProfile -InterfaceIndex $IP.InterfaceIndex
    if ($Perfil.NetworkCategory -notin @('Private','DomainAuthenticated')) { throw 'A rede Ethernet precisa usar o perfil Privado ou Dominio.' }
    $Partes = $IPv4.Split('.')
    $Rede = for ($i = 0; $i -lt 4; $i++) {
        $Bits = [Math]::Max(0,[Math]::Min(8,$IP.PrefixLength-8*$i))
        [int]$Partes[$i] -band [int](256 - [Math]::Pow(2,8-$Bits))
    }
    $Runtime = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime\node.exe'
    if (!(Test-Path -LiteralPath $Runtime)) { throw 'Instale a Agenda antes de compartilhar.' }
    $Regra = 'AgendaAlldev-Ethernet-' + $IPv4
    $Atual = Get-NetFirewallRule -Name $Regra -ErrorAction SilentlyContinue
    if (!$Atual) {
        New-NetFirewallRule -Name $Regra -DisplayName "Agenda Alldev - Ethernet ($IPv4)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 41777 -LocalAddress $IPv4 -RemoteAddress "$($Rede -join '.')/$($IP.PrefixLength)" -InterfaceAlias $Adaptador.Name -Profile Private,Domain -Program $Runtime | Out-Null
    }
    $Descoberta = 'AgendaAlldev-Descoberta-' + $IPv4
    if (!(Get-NetFirewallRule -Name $Descoberta -ErrorAction SilentlyContinue)) {
        $Broadcast = for ($i = 0; $i -lt 4; $i++) {
            $Bits = [Math]::Max(0,[Math]::Min(8,$IP.PrefixLength-8*$i))
            [int]$Rede[$i] -bor [int]([Math]::Pow(2,8-$Bits)-1)
        }
        New-NetFirewallRule -Name $Descoberta -DisplayName "Agenda Alldev - Codigo de conexao ($IPv4)" -Direction Inbound -Action Allow -Protocol UDP -LocalPort 41778 -LocalAddress @($IPv4,($Broadcast -join '.'),'255.255.255.255') -RemoteAddress "$($Rede -join '.')/$($IP.PrefixLength)" -InterfaceAlias $Adaptador.Name -Profile Private,Domain -Program $Runtime | Out-Null
    }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'Agenda Alldev') | Out-Null
    exit 1
}
