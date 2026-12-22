param(
    [Parameter(Mandatory=$true)][string]$BrowserPath,
    [Parameter(Mandatory=$true)][string]$SourcePath,
    [Parameter(Mandatory=$true)][string]$UvPath
)
$ErrorActionPreference = 'Stop'
$runtimeRoot = $PSScriptRoot
$pythonPath = Join-Path $runtimeRoot 'venv\Scripts\python.exe'
$expectedCommit = '1bcba6019da8d70424b801c494d4e33d4993fc68'

if (-not (Test-Path -LiteralPath $uvPath -PathType Leaf)) { throw 'Vanta uv executable is missing' }
if (-not (Test-Path -LiteralPath $BrowserPath -PathType Leaf)) { throw 'Configured Chromium executable is missing' }
$sourceCommit = & git -C $SourcePath rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $sourceCommit.Trim() -ne $expectedCommit) {
    throw 'NOCA source must match the reviewed commit before installing this integration'
}

$savedEnvironment = @{}
$runtimeEnvironment = @{
    UV_CACHE_DIR = (Join-Path $runtimeRoot 'uv-cache')
    UV_PYTHON_INSTALL_DIR = (Join-Path $runtimeRoot 'python')
    TEMP = (Join-Path $runtimeRoot 'temp')
    TMP = (Join-Path $runtimeRoot 'temp')
    PYTHONDONTWRITEBYTECODE = '1'
}
foreach ($name in $runtimeEnvironment.Keys) {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
    [Environment]::SetEnvironmentVariable($name, $runtimeEnvironment[$name], 'Process')
}
try {
    New-Item -ItemType Directory -Path $env:TEMP -Force | Out-Null
    & $uvPath python install 3.12.16 --no-bin
    if ($LASTEXITCODE -ne 0) { throw 'Managed Python installation failed' }
    if (-not (Test-Path -LiteralPath $pythonPath -PathType Leaf)) {
        & $uvPath venv --managed-python --python 3.12.16 (Join-Path $runtimeRoot 'venv')
        if ($LASTEXITCODE -ne 0) { throw 'Virtual environment creation failed' }
    }
    & $uvPath pip install --python $pythonPath -r (Join-Path $runtimeRoot 'requirements-windows.lock')
    if ($LASTEXITCODE -ne 0) { throw 'Controller dependency installation failed' }
    & $uvPath pip check --python $pythonPath
    if ($LASTEXITCODE -ne 0) { throw 'Controller dependency verification failed' }

    $credentialRoot = Join-Path $runtimeRoot 'credentials'
    New-Item -ItemType Directory -Path $credentialRoot -Force | Out-Null
    $ownerSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $allowedSids = @($ownerSid, 'S-1-5-18', 'S-1-5-32-544')
    & icacls.exe $credentialRoot /inheritance:r | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not protect credential ACL inheritance' }
    foreach ($existingRule in @((Get-Acl -LiteralPath $credentialRoot).Access)) {
        $existingSid = $existingRule.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value
        if ($existingSid -notin $allowedSids) {
            & icacls.exe $credentialRoot /remove ('*' + $existingSid) | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'Could not remove broad credential access' }
        }
    }
    & icacls.exe $credentialRoot /grant:r ('*' + $ownerSid + ':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not grant private credential access' }
    & $pythonPath (Join-Path $runtimeRoot 'initialize-runtime.py') --browser $BrowserPath --source $SourcePath
    if ($LASTEXITCODE -ne 0) { throw 'NOCA credential or manifest initialization failed' }
    Write-Output 'NOCA runtime installed. Review noca.config.json for Vanta. No persistent controllers were started.'
}
finally {
    foreach ($name in $savedEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
}
