# Configure only these five Windows USER settings. The running Ollama service
# is never stopped or restarted by this helper, and model storage is untouched.
[CmdletBinding(SupportsShouldProcess = $true, DefaultParameterSetName = 'Configure')]
param(
  [Parameter(ParameterSetName = 'Configure')][ValidateSet(1, 2, 4)][int]$ParallelRequests = 1,
  [Parameter(ParameterSetName = 'Configure')][ValidateRange(2048, 262144)][int]$ContextLength = 8192,
  [Parameter(ParameterSetName = 'Configure')][ValidateSet('f16', 'q8_0', 'q4_0')][string]$KvCacheType = 'f16',
  [Parameter(ParameterSetName = 'Configure')][switch]$Force,
  [string]$BackupPath,
  [Parameter(Mandatory = $true, ParameterSetName = 'Restore')][string]$RestoreBackup
)

$ErrorActionPreference = 'Stop'

function Get-OllamaPerformanceSettingNames {
  @('OLLAMA_NUM_PARALLEL', 'OLLAMA_CONTEXT_LENGTH', 'OLLAMA_KEEP_ALIVE',
    'OLLAMA_FLASH_ATTENTION', 'OLLAMA_KV_CACHE_TYPE')
}

function Get-OllamaUserSetting {
  param([string]$Name)
  [Environment]::GetEnvironmentVariable($Name, 'User')
}

function Set-OllamaUserSetting {
  param([string]$Name, [AllowNull()][object]$Value)
  [Environment]::SetEnvironmentVariable($Name, $Value, 'User')
}

function Get-OllamaPerformanceSnapshot {
  $settings = @()
  foreach ($name in (Get-OllamaPerformanceSettingNames)) {
    $settings += [pscustomobject]@{ name = $name; value = (Get-OllamaUserSetting $name) }
  }
  [pscustomobject]@{
    schema = 1
    kind = 'vanta-ollama-user-environment'
    createdAt = [DateTime]::UtcNow.ToString('o')
    settings = $settings
  }
}

function Read-OllamaPerformanceBackup {
  param([string]$Path)
  $file = Get-Item -LiteralPath $Path -ErrorAction Stop
  if ($file.PSIsContainer -or $file.Length -gt 65536) { throw 'The performance backup must be a JSON file no larger than 64 KiB.' }
  $backup = Get-Content -LiteralPath $file.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
  $rootKeys = @($backup.PSObject.Properties.Name)
  if ($rootKeys.Count -ne 4 -or @($rootKeys | Where-Object { $_ -notin @('schema', 'kind', 'createdAt', 'settings') }).Count -or
      ($backup.schema -isnot [int] -and $backup.schema -isnot [long]) -or $backup.schema -ne 1 -or
      $backup.kind -cne 'vanta-ollama-user-environment') {
    throw 'This is not a supported Vanta Ollama performance backup.'
  }
  $names = @(Get-OllamaPerformanceSettingNames)
  $rows = @($backup.settings)
  if ($rows.Count -ne $names.Count) { throw 'The backup must contain exactly the five known Ollama performance settings.' }
  $seen = @{}
  foreach ($row in $rows) {
    if ($null -eq $row -or @($row.PSObject.Properties.Name | Where-Object { $_ -notin @('name', 'value') }).Count -or
        @($row.PSObject.Properties.Name).Count -ne 2 -or $row.name -isnot [string] -or $row.name -cnotin $names -or $seen.ContainsKey([string]$row.name) -or
        ($null -ne $row.value -and ($row.value -isnot [string] -or $row.value.Length -gt 4096 -or $row.value.IndexOf([char]0) -ge 0))) {
      throw 'The backup contains a duplicate, unknown or invalid setting. No environment settings were changed.'
    }
    $seen[[string]$row.name] = $true
  }
  $backup
}

function Write-OllamaPerformanceBackup {
  param([object]$Snapshot, [string]$Path)
  if (-not $Path) {
    $folder = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../data/performance-backups'))
    $Path = Join-Path $folder ('ollama-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') + '-' + [guid]::NewGuid().ToString('N') + '.json')
  }
  $absolute = [IO.Path]::GetFullPath($Path)
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($absolute)) | Out-Null
  # CreateNew refuses to overwrite a previous backup, including a supplied path.
  $stream = [IO.File]::Open($absolute, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
  try {
    $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes(($Snapshot | ConvertTo-Json -Depth 5))
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
  } finally { $stream.Dispose() }
  $absolute
}

function Invoke-OllamaPerformanceConfiguration {
  [CmdletBinding(SupportsShouldProcess = $true, DefaultParameterSetName = 'Configure')]
  param(
    [Parameter(ParameterSetName = 'Configure')][ValidateSet(1, 2, 4)][int]$ParallelRequests = 1,
    [Parameter(ParameterSetName = 'Configure')][ValidateRange(2048, 262144)][int]$ContextLength = 8192,
    [Parameter(ParameterSetName = 'Configure')][ValidateSet('f16', 'q8_0', 'q4_0')][string]$KvCacheType = 'f16',
    [Parameter(ParameterSetName = 'Configure')][switch]$Force,
    [string]$BackupPath,
    [Parameter(Mandatory = $true, ParameterSetName = 'Restore')][string]$RestoreBackup
  )
  $before = Get-OllamaPerformanceSnapshot
  $targets = @()
  $preserved = @()
  if ($PSCmdlet.ParameterSetName -eq 'Restore') {
    $backup = Read-OllamaPerformanceBackup $RestoreBackup
    foreach ($row in $backup.settings) { $targets += [pscustomobject]@{ name = $row.name; value = $row.value } }
  } else {
    $defaults = @(
      @{ name = 'OLLAMA_NUM_PARALLEL'; value = [string]$ParallelRequests; parameter = 'ParallelRequests' },
      @{ name = 'OLLAMA_CONTEXT_LENGTH'; value = [string]$ContextLength; parameter = 'ContextLength' },
      @{ name = 'OLLAMA_KEEP_ALIVE'; value = '1h'; parameter = $null },
      @{ name = 'OLLAMA_FLASH_ATTENTION'; value = '1'; parameter = $null },
      @{ name = 'OLLAMA_KV_CACHE_TYPE'; value = $KvCacheType; parameter = 'KvCacheType' }
    )
    foreach ($setting in $defaults) {
      $old = @($before.settings | Where-Object { $_.name -eq $setting.name })[0]
      $explicit = $setting.parameter -and $PSBoundParameters.ContainsKey($setting.parameter)
      if ($null -ne $old.value -and -not $Force -and -not $explicit) {
        $preserved += $old.name
        Write-Host ('Preserved existing ' + $old.name + ' = ' + $old.value)
      } else { $targets += [pscustomobject]@{ name = $setting.name; value = $setting.value } }
    }
  }
  $changes = @($targets | Where-Object {
    $target = $_
    $previous = @($before.settings | Where-Object { $_.name -eq $target.name })[0]
    $previous.value -cne $target.value
  })
  if (-not $changes.Count) {
    Write-Host 'No Windows USER environment settings need changing.'
    return [pscustomobject]@{ changed = $false; backup = $null; preserved = $preserved; settings = $before.settings }
  }
  $operation = if ($RestoreBackup) { 'Restore the five recorded Ollama USER settings' } else { 'Back up and apply the requested Ollama USER settings' }
  if (-not $PSCmdlet.ShouldProcess('Windows USER Ollama performance environment', $operation)) {
    return [pscustomobject]@{ changed = $false; whatIf = [bool]$WhatIfPreference; backup = $null; planned = $changes; preserved = $preserved }
  }
  $savedBackup = Write-OllamaPerformanceBackup -Snapshot $before -Path $BackupPath
  Write-Host ('Saved exact previous values, including unset values: ' + $savedBackup)
  try {
    foreach ($setting in $changes) {
      Set-OllamaUserSetting -Name $setting.name -Value $setting.value
      $display = if ($null -eq $setting.value) { '<unset>' } else { $setting.value }
      Write-Host ('  ' + $setting.name + ' = ' + $display)
    }
  } catch {
    $failure = $_.Exception.Message
    $restoreFailures = @()
    foreach ($setting in $changes) {
      $old = @($before.settings | Where-Object { $_.name -eq $setting.name })[0]
      try { Set-OllamaUserSetting -Name $old.name -Value $old.value }
      catch { $restoreFailures += $old.name + ': ' + $_.Exception.Message }
    }
    $rollback = if ($restoreFailures.Count) { 'Rollback also needs attention: ' + ($restoreFailures -join '; ') } else { 'The prior USER values were restored.' }
    throw ('Ollama configuration failed: ' + $failure + '. ' + $rollback + ' Backup: ' + $savedBackup)
  }
  $actual = Get-OllamaPerformanceSnapshot
  $cache = @($actual.settings | Where-Object { $_.name -eq 'OLLAMA_KV_CACHE_TYPE' })[0].value
  if ($cache -in @('q8_0', 'q4_0')) {
    Write-Host ('KV cache ' + $cache + ' is a memory/precision tradeoff and applies to all Ollama models. Model weight files are unchanged.') -ForegroundColor Yellow
  }
  Write-Host 'One parallel request is the latency-oriented default; 2 or 4 is an explicit throughput option that uses more context memory.'
  Write-Host 'The server context default applies only when a client does not send num_ctx. Vanta sends its selected context per request.'
  Write-Host 'NEXT: When current inference is idle, quit Ollama from the system tray and relaunch it to inherit the saved USER values.'
  Write-Host 'This script does not stop Ollama, change model storage, or start a second server.'
  Write-Host ('Restore with: powershell.exe -NoProfile -File "' + $PSCommandPath + '" -RestoreBackup "' + $savedBackup + '"')
  [pscustomobject]@{ changed = $true; backup = $savedBackup; preserved = $preserved; settings = $actual.settings }
}

Invoke-OllamaPerformanceConfiguration @PSBoundParameters
