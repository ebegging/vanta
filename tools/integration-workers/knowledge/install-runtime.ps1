param(
    [Parameter(Mandatory=$true)][string]$PythonPath,
    [Parameter(Mandatory=$true)][string]$UvPath
)
$ErrorActionPreference = 'Stop'
$runtimeRoot = $PSScriptRoot
foreach ($name in @('cache','temp','logs','data','credentials','static','huggingface','torch','pycache')) {
    New-Item -ItemType Directory -Path (Join-Path $runtimeRoot $name) -Force | Out-Null
}
$credentialRoot = Join-Path $runtimeRoot 'credentials'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
& icacls.exe $credentialRoot /inheritance:r /grant:r "${identity}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not protect the credentials folder.' }
$env:UV_CACHE_DIR = Join-Path $runtimeRoot 'cache'
$env:TEMP = Join-Path $runtimeRoot 'temp'
$env:TMP = $env:TEMP
$venvPython = Join-Path $runtimeRoot 'venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venvPython)) {
    & $UvPath venv --python $PythonPath (Join-Path $runtimeRoot 'venv')
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the Open WebUI Python environment.' }
}
& $UvPath pip install --python $venvPython --requirement (Join-Path $runtimeRoot 'requirements.lock.txt')
if ($LASTEXITCODE -ne 0) { throw 'Open WebUI package installation failed.' }
& $UvPath pip check --python $venvPython
if ($LASTEXITCODE -ne 0) { throw 'Open WebUI dependency validation failed.' }
Write-Output 'Open WebUI 0.14.3 dependencies ready. Existing documents and credentials were preserved.'
