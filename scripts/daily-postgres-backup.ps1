[CmdletBinding()]
param(
    [ValidateSet('Plan','Register','Run')] [string] $Mode = 'Plan',
    [string] $Destination,
    [ValidatePattern('^([01][0-9]|2[0-3]):[0-5][0-9]$')] [string] $At = '20:00'
)
$ErrorActionPreference = 'Stop'
$task = 'Facturly-PostgreSQL-Backup'
$profileDir = Join-Path $env:LOCALAPPDATA 'Facturly'
$config = Join-Path $profileDir 'daily-backup.xml'
if ($Mode -eq 'Plan') {
    Write-Output "Plan only. $task daily at $At, current Windows user, no overlapping runs."
    return
}
if ($Mode -eq 'Register') {
    if ($env:EMISSIONS_ENABLED -cne 'false') { throw 'EMISSIONS_ENABLED=false required' }
    if (-not (Test-Path -LiteralPath $Destination -PathType Container)) { throw 'Missing destination' }
    if ((Test-Path -LiteralPath $config) -or (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)) {
        throw 'Existing profile or task. No changes made.'
    }
    if (-not $env:PGHOST -or -not $env:PGUSER -or -not $env:PGDATABASE -or -not $env:PGPORT -or
        -not $env:PGPASSFILE -or -not (Test-Path -LiteralPath $env:PGPASSFILE -PathType Leaf)) {
        throw 'Explicit PostgreSQL settings and PGPASSFILE required'
    }
    if ($env:PGHOST -ne '127.0.0.1' -and $env:PGSSLMODE -ne 'verify-full') { throw 'TLS verify-full required' }
    if ($env:FACTURLY_BACKUP_KEY -notmatch '^[a-fA-F0-9]{64}$') { throw 'Missing backup key' }
    $settings = @{
        Hostname = $env:PGHOST; Port = $env:PGPORT; Database = $env:PGDATABASE; Username = $env:PGUSER
        Passfile = (Resolve-Path -LiteralPath $env:PGPASSFILE).Path
        SslMode = $env:PGSSLMODE; RootCert = $env:PGSSLROOTCERT
        Destination = (Resolve-Path -LiteralPath $Destination).Path
        Node = (Get-Command node.exe).Source; Bin = Split-Path (Get-Command pg_dump.exe).Source
        Key = ConvertTo-SecureString -String $env:FACTURLY_BACKUP_KEY -AsPlainText -Force
    }
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -File "' + $PSCommandPath + '" -Mode Run')
    $trigger = New-ScheduledTaskTrigger -Daily -At $At
    $options = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew
    $principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
    New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
    $settings | Export-Clixml -LiteralPath $config -NoClobber
    Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $options -Principal $principal
    return
}

# Run in a dedicated, non-interactive process. Windows DPAPI binds the key to this user and machine.
$settings = Import-Clixml -LiteralPath $config
$env:EMISSIONS_ENABLED = 'false'
$env:PGHOST = $settings.Hostname
$env:PGPORT = $settings.Port
$env:PGUSER = $settings.Username
$env:PGDATABASE = $settings.Database
$env:PGPASSWORD = $null
$env:PGPASSFILE = $settings.Passfile
$env:PGSSLMODE = $settings.SslMode
$env:PGSSLROOTCERT = $settings.RootCert
$env:PATH = $settings.Bin + ';' + $env:SystemRoot + '\System32'
try {
    $env:FACTURLY_BACKUP_KEY = [Net.NetworkCredential]::new('', $settings.Key).Password
    & $settings.Node (Join-Path $PSScriptRoot 'postgres-backup.mjs') backup $settings.Destination
    if ($LASTEXITCODE -ne 0) { throw "Facturly backup failed ($LASTEXITCODE)" }
} finally {
    $env:FACTURLY_BACKUP_KEY = $null
}
