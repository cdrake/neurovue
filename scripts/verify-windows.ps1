# Fails unless the installers in a bundle folder, and every .exe the .msi
# installs (the app and niimath), are signed, trusted and timestamped.
# Usage: scripts/verify-windows.ps1 src-tauri/target/release/bundle
param([Parameter(Mandatory)][string]$Bundle)

$ErrorActionPreference = 'Stop'
$msi = @(Get-ChildItem "$Bundle/msi/*.msi")
$setup = @(Get-ChildItem "$Bundle/nsis/*.exe")
if ($msi.Count -ne 1 -or $setup.Count -ne 1) {
  throw "Expected one .msi and one setup .exe in $Bundle, found $($msi.Count) and $($setup.Count)."
}

# An administrative install only unpacks the files.
$unpacked = Join-Path ([IO.Path]::GetTempPath()) "neurovue-msi-$PID"
$install = Start-Process msiexec -Wait -PassThru -ArgumentList @(
  '/a', "`"$($msi[0].FullName)`"", '/qn', "TARGETDIR=`"$unpacked`""
)
if ($install.ExitCode -ne 0) { throw "msiexec exited with $($install.ExitCode)" }
$installed = @(Get-ChildItem $unpacked -Recurse -Filter *.exe)
foreach ($name in 'neurovue.exe', 'niimath.exe') {
  if ($installed.Name -notcontains $name) { throw "$name isn't in the .msi" }
}

$bad = 0
foreach ($file in $msi + $setup + $installed) {
  $signature = Get-AuthenticodeSignature $file.FullName
  $stamped = $null -ne $signature.TimeStamperCertificate
  $ok = $signature.Status -eq 'Valid' -and $stamped
  if (-not $ok) { $bad++ }
  # Only the signer's name, since the workflow's log is public.
  $signer = if ($signature.SignerCertificate) {
    $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
  } else { 'no signer' }
  Write-Output ('{0} {1}: {2}, timestamped: {3}, {4}' -f $(if ($ok) { 'ok  ' } else { 'FAIL' }),
    $file.Name, $signature.Status, $stamped, $signer)
}
Remove-Item $unpacked -Recurse -Force
if ($bad) { throw "$bad file(s) not properly signed" }
