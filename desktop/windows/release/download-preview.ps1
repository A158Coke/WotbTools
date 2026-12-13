#Requires -Version 7.4
param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
& "$PSScriptRoot/draft.ps1" read $Source preview $Destination
Write-Output 'Upload the verified installer and public notice only after release authorization.'
