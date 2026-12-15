param(
    [Parameter(Mandatory = $true)][string]$NodeLicense,
    [Parameter(Mandatory = $true)][string]$BuildDirectory,
    [Parameter(Mandatory = $true)][string]$OutputFile,
    [string]$NodeExe = (Get-Command node.exe).Source
)
$ErrorActionPreference = 'Stop'
$Source = Split-Path -Parent $PSScriptRoot
$BuildDirectory = [IO.Path]::GetFullPath($BuildDirectory)
$OutputFile = [IO.Path]::GetFullPath($OutputFile)
$Payload = Join-Path $BuildDirectory 'payload'
$Zip = Join-Path $BuildDirectory 'agenda.zip'
if (Test-Path -LiteralPath $Payload) { throw 'Informe um diretorio de build novo.' }
if (!(Test-Path -LiteralPath $NodeLicense)) { throw 'Informe o LICENSE da distribuicao Node.js indicada.' }
$Version = & $NodeExe -p 'process.version + " " + process.arch'
if ($Version -notmatch '^v(\d+)\.\d+\.\d+ x64$' -or [int]$Matches[1] -lt 26) { throw 'Use Node.js 26+ para Windows x64.' }
New-Item -ItemType Directory -Path (Join-Path $Payload 'runtime') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Payload 'installer') -Force | Out-Null
foreach ($Name in 'package.json','server.mjs','network-discovery.mjs','schema.sql','maintenance.mjs','README.md','MANUAL.md','public') {
    Copy-Item -LiteralPath (Join-Path $Source $Name) -Destination $Payload -Recurse
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-Agenda.ps1') -Destination $Payload
foreach ($Name in 'Configurar-Rede.ps1','Compartilhar-Agenda.ps1','Liberar-Ethernet.ps1') {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $Name) -Destination (Join-Path $Payload 'installer')
}
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $Payload 'runtime/node.exe')
Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $Payload 'runtime/LICENSE.txt')
Compress-Archive -Path (Join-Path $Payload '*') -DestinationPath $Zip -CompressionLevel Optimal
$Compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
& $Compiler '/nologo' '/target:winexe' '/platform:x64' '/codepage:65001' '/optimize+' "/out:$OutputFile" "/resource:$Zip,agenda.zip" '/r:System.IO.Compression.dll' '/r:System.IO.Compression.FileSystem.dll' '/r:System.Management.dll' '/r:System.Web.Extensions.dll' '/r:Microsoft.CSharp.dll' (Join-Path $PSScriptRoot 'WindowsInstaller.cs') (Join-Path $PSScriptRoot 'AgendaConnection.cs')
if ($LASTEXITCODE -ne 0) { throw 'Falha ao compilar o instalador.' }
Get-Item -LiteralPath $OutputFile
