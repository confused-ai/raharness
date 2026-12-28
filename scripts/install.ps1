# Installs or updates raharness on Windows.
#
#   irm https://github.com/__REPOSITORY__/releases/latest/download/install.ps1 | iex
#
# $env:RAHARNESS_VERSION = "v1.2.3" installs that version instead of the latest.
# $env:RAHARNESS_HOME is another folder for the program.
# $env:RAHARNESS_NO_PATH = "1" does not add that folder to the user's Path.

# In a block of its own, so that nothing here changes the user's session.
& {
  $ErrorActionPreference = "Stop"
  $ProgressPreference = "SilentlyContinue" # Drawing it makes downloads very slow.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repository = "__REPOSITORY__"
  $folder = if ($env:RAHARNESS_HOME) { $env:RAHARNESS_HOME } else { Join-Path $env:LOCALAPPDATA "Programs\raharness" }

  # A 32-bit or emulated shell has the real processor in the second variable.
  $processor = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  $arch = switch ($processor) {
    "AMD64" { "x64" }
    "ARM64" { "arm64" }
    default { throw "There is no build of raharness for $processor processors." }
  }
  $archive = "raharness-windows-$arch.zip"

  $from = if ($env:RAHARNESS_DOWNLOADS) { $env:RAHARNESS_DOWNLOADS } # Another address, for tests and mirrors.
    elseif ($env:RAHARNESS_VERSION) { "https://github.com/$repository/releases/download/$env:RAHARNESS_VERSION" }
    else { "https://github.com/$repository/releases/latest/download" }

  if ((Test-Path $folder) -and -not (Test-Path (Join-Path $folder "raharness.exe"))) {
    throw "$folder exists, but is not an installation of raharness."
  }
  # Next to its final place, so that moving it there is one step.
  $work = "$folder.new." + [Guid]::NewGuid().ToString("N").Substring(0, 8)
  New-Item -ItemType Directory -Path $work -Force | Out-Null
  try {
    Write-Host "Downloading $archive ..."
    $download = Join-Path $work $archive
    $sums = Join-Path $work "SHA256SUMS"
    Invoke-WebRequest "$from/$archive" -OutFile $download -UseBasicParsing
    Invoke-WebRequest "$from/SHA256SUMS" -OutFile $sums -UseBasicParsing
    $line = Get-Content $sums | Where-Object { $_.EndsWith("  $archive") }
    $actual = (Get-FileHash $download -Algorithm SHA256).Hash
    if (-not $line -or ($line -split " ")[0] -ne $actual) {
      throw "The checksum of the download is wrong. Try again."
    }

    Expand-Archive $download -DestinationPath $work
    $new = Join-Path $work "raharness"
    & (Join-Path $new "raharness.exe") --version | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "The program does not start on this computer." }
    if (Test-Path $folder) {
      try { Move-Item $folder (Join-Path $work "old") }
      catch { throw "The installed version is in use. Close raharness and try again." }
    }
    Move-Item $new $folder
  }
  finally {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  }

  if (-not $env:RAHARNESS_NO_PATH) {
    # From the registry, as entries like %USERPROFILE%\bin must stay as they are.
    $key = "HKCU:\Environment"
    $path = (Get-Item $key).GetValue("Path", "", "DoNotExpandEnvironmentNames")
    if (($path -split ";") -notcontains $folder) {
      $new = (@($path.TrimEnd(";"), $folder) | Where-Object { $_ }) -join ";"
      Set-ItemProperty $key -Name Path -Value $new -Type ExpandString
      # Changing any variable this way tells Windows that there is a new Path.
      [Environment]::SetEnvironmentVariable("RAHARNESS_INSTALLED", "1", "User")
      [Environment]::SetEnvironmentVariable("RAHARNESS_INSTALLED", $null, "User")
    }
  }
  if (($env:Path -split ";") -notcontains $folder) { $env:Path += ";$folder" }

  $version = & (Join-Path $folder "raharness.exe") --version
  Write-Host "Installed raharness $version in $folder"
  Write-Host "The agent cannot run shell commands on Windows itself, as there is no sandbox for them. For that, install raharness in WSL."
  $settings = Join-Path $HOME ".raharness\.env"
  if (-not (Test-Path $settings)) {
    Write-Host "Next, add your own API key: raharness setup"
  }
}
