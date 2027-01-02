$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
  throw 'This command is only for Windows branch computers.'
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  $elevated = Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $arguments -Wait -PassThru
  exit $elevated.ExitCode
}

$knownServices = @(Get-Service -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -in @('MariaDB', 'MySQL') -or $_.DisplayName -match 'MariaDB|MySQL'
})

if ($knownServices.Count -eq 0) {
  $winget = Get-Command 'winget.exe' -ErrorAction SilentlyContinue
  if (-not $winget) {
    throw 'WinGet is not available on this computer. Install MariaDB Server from its official Windows MSI, then run this command again.'
  }

  Write-Host 'Starting the MariaDB Server installer. In its setup window, create the database instance, keep TCP port 3306 enabled, install it as a service, and set a strong root password.'
  & $winget.Source install --id MariaDB.Server --exact --source winget --interactive --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0) {
    throw "MariaDB installation did not finish successfully (exit code $LASTEXITCODE)."
  }

  $deadline = (Get-Date).AddSeconds(60)
  do {
    $knownServices = @(Get-Service -ErrorAction SilentlyContinue | Where-Object {
      $_.Name -in @('MariaDB', 'MySQL') -or $_.DisplayName -match 'MariaDB|MySQL'
    })
    if ($knownServices.Count -gt 0) { break }
    Start-Sleep -Seconds 2
  } while ((Get-Date) -lt $deadline)
}

if ($knownServices.Count -eq 0) {
  throw 'No MariaDB or MySQL Windows service was found after installation. Reopen the installer and select Database instance and Install as service.'
}

$service = $knownServices | Select-Object -First 1
if ($service.Status -ne 'Running') {
  Start-Service -Name $service.Name
}
$deadline = (Get-Date).AddSeconds(60)
do {
  $service = Get-Service -Name $service.Name
  if ($service.Status -eq 'Running') { break }
  Start-Sleep -Seconds 1
} while ((Get-Date) -lt $deadline)
if ($service.Status -ne 'Running') {
  throw "Database service '$($service.Name)' did not become ready within 60 seconds. Check Windows Services and the MariaDB error log."
}

$databasePort = 3306
$deadline = (Get-Date).AddSeconds(60)
$portReady = $false
do {
  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $client.Connect('127.0.0.1', $databasePort)
    $portReady = $true
  } catch {
    Start-Sleep -Seconds 1
  } finally {
    $client.Dispose()
  }
} while (-not $portReady -and (Get-Date) -lt $deadline)

if (-not $portReady) {
  throw "Database service '$($service.Name)' is running but port $databasePort is not accepting local connections after 60 seconds. Check the MariaDB instance configuration and confirm TCP port $databasePort is enabled."
}

$firewallRules = @(
  @{ Name = 'ClinicOS Branch API (Private LAN)'; Protocol = 'TCP'; Port = 3001 },
  @{ Name = 'ClinicOS Branch Discovery (Private LAN)'; Protocol = 'UDP'; Port = 3011 }
)
foreach ($rule in $firewallRules) {
  $existingRule = Get-NetFirewallRule -DisplayName $rule.Name -ErrorAction SilentlyContinue
  if ($existingRule) {
    $existingRule | Remove-NetFirewallRule
  }
  New-NetFirewallRule -DisplayName $rule.Name -Direction Inbound -Action Allow -Protocol $rule.Protocol -LocalPort $rule.Port -RemoteAddress LocalSubnet -Profile Private -Enabled True -EdgeTraversalPolicy Block | Out-Null
}

Write-Host "Database service '$($service.Name)' is accepting local connections on port $databasePort. Private-network firewall rules now allow ClinicOS clients on TCP 3001 and discovery on UDP 3011. Continue with npm run branch:setup and enter the root account URL as mysql://root@127.0.0.1:$databasePort/mysql, including the password you set in the installer."
