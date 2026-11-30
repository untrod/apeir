param(
    [Parameter(Mandatory = $true)]
    [string]$RepoRoot,
    [string]$ExpectedVersion = "0.1.0-rc1",
    [string]$ArtifactName = "windows-arm64-nsis",
    [ValidateSet("x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc")]
    [string]$Target = "aarch64-pc-windows-msvc",
    [string]$PackageRoot,
    [string]$EvidencePath
)

$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw "Automatic installer qualification requires a disposable GitHub-hosted runner."
}
$repo = (Resolve-Path -LiteralPath $RepoRoot).Path
$isArm = $Target -eq "aarch64-pc-windows-msvc"
$arch = if ($isArm) { "arm64" } else { "x64" }
$hostArchitecture = if ($isArm) { "Arm64" } else { "X64" }
$desktopMachine = if ($isArm) { 0xAA64 } else { 0x8664 }
if (-not [Runtime.InteropServices.RuntimeInformation]::IsOSPlatform([Runtime.InteropServices.OSPlatform]::Windows) -or
    [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() -ne $hostArchitecture) {
    throw "Installer qualification requires a native $arch Windows host."
}
if ($ExpectedVersion -cnotmatch '^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.]+)?$') {
    throw "A valid package version is required."
}
if (-not $PackageRoot) { $PackageRoot = Join-Path $repo "artifacts\windows-$arch" }
if (-not $EvidencePath) {
    $EvidencePath = Join-Path $repo "RC3-ARM64-ARTIFACT.json"
}
$package = (Resolve-Path -LiteralPath $PackageRoot).Path
$manifest = Get-Content -LiteralPath (Join-Path $package "release-manifest.json") -Raw | ConvertFrom-Json
if ($manifest.target -cne $Target -or $manifest.version -cne $ExpectedVersion -or
    $manifest.frontend_embedded -ne $true) {
    throw "Package manifest does not match the intended native target and version."
}

function Get-CheckedPackageFile {
    param([string]$RelativePath)
    $entries = @($manifest.files | Where-Object { $_.name -ceq $RelativePath })
    if ($entries.Count -ne 1) { throw "Package manifest is missing a unique $RelativePath." }
    $file = Get-Item -LiteralPath (Join-Path $package $RelativePath)
    if ($file.Length -ne $entries[0].size_bytes -or
        (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $entries[0].sha256) {
        throw "Package digest or size mismatch: $RelativePath."
    }
    return $file
}

function Get-InstalledExecutable {
    param([string]$Name)
    $matches = @(Get-ChildItem -LiteralPath $installRoot -Recurse -File -Filter $Name)
    if ($matches.Count -ne 1) { throw "Expected one installed $Name in the test directory." }
    return $matches[0]
}

$installer = Get-CheckedPackageFile -RelativePath "APEIR_${ExpectedVersion}_$arch-setup.exe"
# The portable sidecar bytes are checked during admission. Verify they are also
# the bytes installed by this NSIS package before running the existing smoke.
$sidecarHashes = @{}
foreach ($name in @("nous-runtime.exe", "nousd.exe", "nous-provider-worker.exe")) {
    $portableFile = Get-CheckedPackageFile -RelativePath "APEIR-Portable/$name"
    $sidecarHashes[$name] = (Get-FileHash -LiteralPath $portableFile.FullName -Algorithm SHA256).Hash
}
$installerHash = (Get-FileHash -LiteralPath $installer.FullName -Algorithm SHA256).Hash

$installRoot = Join-Path ([IO.Path]::GetTempPath()) ("apeir-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $installRoot | Out-Null
$installCompleted = $false
$installedPaths = @()
$qualificationFailed = $false
try {
    try {
        $install = Start-Process -FilePath $installer.FullName -ArgumentList @("/S", "/D=$installRoot") -Wait -PassThru
        if ($install.ExitCode -ne 0) {
            throw "NSIS silent installation failed with exit code $($install.ExitCode)."
        }
        $installCompleted = $true

        $installedDesktop = Get-InstalledExecutable "apeir-control-center.exe"
        $installedSidecar = Get-InstalledExecutable "nous-runtime.exe"
        $installedKernel = Get-InstalledExecutable "nousd.exe"
        $installedWorker = Get-InstalledExecutable "nous-provider-worker.exe"
        $installedPaths = @($installedDesktop, $installedSidecar, $installedKernel, $installedWorker).FullName

        $bytes = [IO.File]::ReadAllBytes($installedDesktop.FullName)
        if ($bytes.Length -lt 0x40 -or $bytes[0] -ne 0x4D -or $bytes[1] -ne 0x5A) {
            throw "Installed Desktop is not a PE executable."
        }
        $pe = [BitConverter]::ToInt32($bytes, 0x3c)
        if ($pe -lt 0 -or $pe -gt $bytes.Length - 6 -or
            [BitConverter]::ToUInt32($bytes, $pe) -ne 0x00004550 -or
            [BitConverter]::ToUInt16($bytes, $pe + 4) -ne $desktopMachine) {
            throw "Installed Desktop does not match the expected $arch PE architecture."
        }
        foreach ($file in @($installedSidecar, $installedKernel, $installedWorker)) {
            if ((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ne $sidecarHashes[$file.Name]) {
                throw "$($file.Name) differs from the verified Portable payload."
            }
        }

        & (Join-Path $repo "scripts\ci\verify_windows_native_sidecars.ps1") `
            -SidecarPath $installedSidecar.FullName `
            -KernelPath $installedKernel.FullName `
            -ProviderWorkerPath $installedWorker.FullName `
            -ExpectedVersion $ExpectedVersion `
            -Target $Target | Out-Null
    } catch {
        $qualificationFailed = $true
        throw
    } finally {
        try {
            $uninstallers = @(
                if (Test-Path -LiteralPath $installRoot -PathType Container) {
                    Get-ChildItem -LiteralPath $installRoot -Recurse -File -Filter "uninstall.exe"
                }
            )
            if ($uninstallers.Count -eq 1) {
                $uninstall = Start-Process -FilePath $uninstallers[0].FullName -ArgumentList "/S" -Wait -PassThru
                if ($uninstall.ExitCode -ne 0) { throw "NSIS uninstall failed with exit code $($uninstall.ExitCode)." }
                foreach ($path in $installedPaths) {
                    if (Test-Path -LiteralPath $path) { throw "Uninstall left an installed application executable." }
                }
            } elseif ($installCompleted -or $uninstallers.Count -gt 1) {
                throw "Expected one uninstaller in the test directory."
            }
        } catch {
            if (-not $qualificationFailed) { throw }
            Write-Warning "Installer cleanup also failed. $($_.Exception.Message)"
        }
    }
} finally {
    if (Test-Path -LiteralPath $installRoot) {
        Remove-Item -LiteralPath $installRoot -Recurse -Force
    }
}

$evidence = [ordered]@{
    host_os = (Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, OSArchitecture)
    scope = "disposable hosted $arch NSIS install, installed-sidecar smoke and uninstall"
    windows10_tablet_acceptance = "NOT_RUN"
    windows10_installation_acceptance = "NOT_RUN"
    desktop_gui_acceptance = "NOT_RUN"
    upgrade_acceptance = "NOT_RUN"
    defender_acceptance = "NOT_RUN"
    target = $Target
    version = $ExpectedVersion
    distribution_revision = $manifest.runtime_revision
    artifact_name = $ArtifactName
    installer_name = $installer.Name
    installer_size_bytes = $installer.Length
    installer_sha256 = $installerHash
    desktop_executable = $installedDesktop.Name
    desktop_pe_machine = "0x{0:X4}" -f $desktopMachine
    runtime_sidecar = $installedSidecar.Name
    kernel_sidecar = $installedKernel.Name
    provider_worker_sidecar = $installedWorker.Name
    kernel_sidecars_arm64 = $isArm
    frontend_resources_built = $true
    installed_without_repo_runtime = $true
    installed_sidecar_sha256 = $sidecarHashes
    installed_sidecar_smoke = $true
    uninstall_removed_executables = $true
}
$evidence | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $EvidencePath -Encoding utf8
[pscustomobject]$evidence
