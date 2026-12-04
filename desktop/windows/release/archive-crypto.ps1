function Invoke-ArchiveCrypto([string]$Mode, [string]$InputFile, [string]$OutputFile, [string]$Passphrase) {
    if ($Mode -notin 'seal','open' -or $Passphrase.Length -lt 32 -or $Passphrase -notmatch '^[!-~]+$') { throw 'Invalid archive settings' }
    $gpg = Join-Path (Split-Path (Split-Path (Get-Command git.exe).Source)) 'usr/bin/gpg.exe'
    if (!(Test-Path $gpg)) { $gpg = (Get-Command gpg.exe).Source }
    $start = [Diagnostics.ProcessStartInfo]::new($gpg)
    $convert = Join-Path (Split-Path $gpg) 'cygpath.exe'
    if (Test-Path $convert) {
        $start.Environment['GNUPGHOME'] = & $convert -u $env:GNUPGHOME
        $InputFile = & $convert -u $InputFile
        $OutputFile = & $convert -u $OutputFile
    }
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    $start.CreateNoWindow = $true
    $options = @('--batch','--no-symkey-cache','--pinentry-mode','loopback','--passphrase-fd','0','--output',$OutputFile)
    if ($Mode -eq 'seal') { $options += '--cipher-algo','AES256','--compress-algo','none','--symmetric' }
    else { $options += '--decrypt' }
    foreach ($item in ($options + $InputFile)) { $start.ArgumentList.Add($item) }
    $process = [Diagnostics.Process]::Start($start)
    try {
        $process.StandardInput.Write($Passphrase + [char]10)
        $process.StandardInput.Close()
        if (!$process.WaitForExit(300000)) {
            $process.Kill($true)
            throw 'Archive operation timed out'
        }
        if ($process.ExitCode) { throw 'Archive encryption or integrity verification failed' }
    } finally { $process.Dispose() }
}
