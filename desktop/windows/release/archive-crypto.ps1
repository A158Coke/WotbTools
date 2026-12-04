function Invoke-ArchiveCrypto([string]$Mode, [string]$InputFile, [string]$OutputFile, [string]$Passphrase) {
    if ($Mode -notin 'seal','open' -or $Passphrase.Length -lt 32 -or $Passphrase -notmatch '^[!-~]+$') { throw 'Invalid archive settings' }
    $gpg = Join-Path (Split-Path (Split-Path (Get-Command git.exe).Source)) 'usr/bin/gpg.exe'
    if (!(Test-Path $gpg)) { $gpg = (Get-Command gpg.exe).Source }
    $start = [Diagnostics.ProcessStartInfo]::new($gpg)
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $start.CreateNoWindow = $true
    $options = @('--batch','--pinentry-mode','loopback','--passphrase-fd','0','--output',$OutputFile)
    if ($Mode -eq 'seal') { $options += '--cipher-algo','AES256','--compress-algo','none','--symmetric' }
    else { $options += '--decrypt' }
    foreach ($item in ($options + $InputFile)) { $start.ArgumentList.Add($item) }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $process.StandardInput.Write($Passphrase + [char]10)
        $process.StandardInput.Close()
        $process.WaitForExit()
        if ($process.ExitCode) { throw 'Archive encryption or integrity verification failed' }
    } finally { $process.Dispose() }
}
