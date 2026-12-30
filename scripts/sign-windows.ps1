# Signs one Windows file with Azure Artifact Signing. Tauri calls it for every
# file it signs (see src-tauri/tauri.windows-sign.conf.json).
#
# Auth is the Azure CLI's sign-in: azure/login (OIDC) in CI, `az login` locally.
# Usage: scripts/sign-windows.ps1 <file>, with these set:
#   AZURE_SIGNING_ENDPOINT  the account's region, https://eus.codesigning.azure.net
#   AZURE_SIGNING_ACCOUNT   Artifact Signing account name
#   AZURE_SIGNING_PROFILE   certificate profile name
param([Parameter(Mandatory)][string]$File)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # Invoke-WebRequest is slow with it on

# Microsoft's signtool plugin, pinned. Raise both together.
$clientVersion = '1.0.151'
$clientSha256 = '35375a4bc4e1102da729fc3d8d9925f774c3baae6b8b7ff6398d948ca9ab0d8a'

foreach ($name in 'ENDPOINT', 'ACCOUNT', 'PROFILE') {
  if (-not [Environment]::GetEnvironmentVariable("AZURE_SIGNING_$name")) {
    throw "Set AZURE_SIGNING_$name (see the README's signed Windows build section)."
  }
}

$signtool = $env:SIGNTOOL_PATH
if (-not $signtool) {
  $signtool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\10.*\x64\signtool.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } |
    Select-Object -Last 1 -ExpandProperty FullName
}
if (-not $signtool) { throw 'signtool.exe not found: install the Windows 11 SDK.' }

$temp = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
$client = Join-Path $temp "artifact-signing-client-$clientVersion"
if (-not (Test-Path $client)) {
  $id = 'microsoft.artifactsigning.client'
  $zip = "$client.zip"
  Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/$id/$clientVersion/$id.$clientVersion.nupkg" -OutFile $zip
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $clientSha256) {
    throw "$id $clientVersion doesn't match its pinned SHA-256."
  }
  # Unpack beside it, then rename, so a killed run can't leave half a client.
  Expand-Archive $zip "$client.partial" -Force
  Move-Item "$client.partial" $client
}

# Only the Azure CLI's sign-in: the default chain tries others first.
$metadata = Join-Path $temp 'artifact-signing-metadata.json'
@{
  Endpoint               = $env:AZURE_SIGNING_ENDPOINT
  CodeSigningAccountName = $env:AZURE_SIGNING_ACCOUNT
  CertificateProfileName = $env:AZURE_SIGNING_PROFILE
  ExcludeCredentials     = @(
    'EnvironmentCredential', 'WorkloadIdentityCredential', 'ManagedIdentityCredential',
    'SharedTokenCacheCredential', 'VisualStudioCredential', 'VisualStudioCodeCredential',
    'AzurePowerShellCredential', 'AzureDeveloperCliCredential', 'InteractiveBrowserCredential'
  )
} | ConvertTo-Json | Set-Content $metadata

# The certificates last three days, so the timestamp is what keeps a signature
# valid. /d is the name the .msi's UAC prompt shows.
$signArgs = @(
  'sign', '/v', '/fd', 'SHA256',
  '/tr', 'http://timestamp.acs.microsoft.com', '/td', 'SHA256',
  '/d', 'NeuroVue', '/du', 'https://github.com/cdrake/neurovue',
  '/dlib', (Join-Path $client 'bin/x64/Azure.CodeSigning.Dlib.dll'),
  '/dmdf', $metadata, $File
)
# Retried: a build signs a dozen or more files, each over the network.
foreach ($attempt in 1..3) {
  & $signtool @signArgs
  if ($LASTEXITCODE -eq 0) { exit 0 }
  Write-Output "signtool exited with $LASTEXITCODE (attempt $attempt of 3)"
  if ($attempt -lt 3) { Start-Sleep -Seconds (5 * $attempt) }
}
throw "Could not sign $File"
