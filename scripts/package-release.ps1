#Requires -Version 7.2
[CmdletBinding()]
param(
    [string] $OutputDir = (Join-Path $PSScriptRoot '../dist'),
    [string] $NodePath = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source,
    [string] $NodeLicensePath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDir)

# https://nodejs.org/dist/v24.19.0/SHASUMS256.txt  (win-x64/node.exe)
$nodeHash = '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237'
$licenseHash = '148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5'
$licenseUrl = 'https://raw.githubusercontent.com/nodejs/node/v24.19.0/LICENSE'

function Read-ReleaseBlob([string] $ObjectId) {
    # Use the raw Git object, unaffected by checkout settings and local edits.
    $info = [Diagnostics.ProcessStartInfo]::new('git')
    $info.WorkingDirectory = $root
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    foreach ($arg in @('cat-file', 'blob', $ObjectId)) { $info.ArgumentList.Add($arg) }
    $process = [Diagnostics.Process]::Start($info)
    $buffer = [IO.MemoryStream]::new()
    try {
        $process.StandardOutput.BaseStream.CopyTo($buffer)
        $process.WaitForExit()
        if ($process.ExitCode) { throw "Cannot read Git blob $ObjectId" }
        return ,$buffer.ToArray()
    } finally {
        $buffer.Dispose()
        $process.Dispose()
    }
}

function Write-ReleaseEntry([IO.Compression.ZipArchive] $Zip, [string] $Name, [IO.Stream] $Source) {
    $entry = $Zip.CreateEntry("OCS_LocalAI/$Name", [IO.Compression.CompressionLevel]::Optimal)
    $entry.LastWriteTime = $timestamp
    $stream = $entry.Open()
    try {
        $Source.Position = 0
        $Source.CopyTo($stream)
    } finally { $stream.Dispose() }
}

function Write-ReleasePackage([string] $Target) {
    $name = "OCS_LocalAI-v$version-$Target.zip"
    $dest = Join-Path $output $name
    $temp = Join-Path $output ([IO.Path]::GetRandomFileName())
    try {
        $archive = [IO.Compression.ZipFile]::Open($temp, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($key in $files.Keys) {
                $bytes = [IO.MemoryStream]::new($files[$key], $false)
                try { Write-ReleaseEntry $archive $key $bytes } finally { $bytes.Dispose() }
            }
            if ($Target -eq 'win-x64') {
                Write-ReleaseEntry $archive 'runtime/node.exe' $runtime
                Write-ReleaseEntry $archive 'runtime/LICENSE' $license
            }
        } finally { $archive.Dispose() }
        [IO.File]::Move($temp, $dest, $true)
    } finally {
        if ([IO.File]::Exists($temp)) { Remove-Item -LiteralPath $temp }
    }
    $hash = (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash.ToLowerInvariant()
    return "$hash  $name"
}

$commit = git -C $root rev-parse --verify HEAD
if ($LASTEXITCODE) { throw 'A committed Git checkout is required.' }
$epoch = git -C $root log -1 --format=%ct $commit
if ($LASTEXITCODE) { throw 'Cannot read commit timestamp.' }
$timestamp = [DateTimeOffset]::FromUnixTimeSeconds([long]$epoch)
$tree = git -C $root ls-tree -r $commit
if ($LASTEXITCODE) { throw 'Cannot read Git tree.' }
$files = [ordered]@{}
$required = @('start.cmd', 'package.json', 'README.md', 'CONTRIBUTING.md', 'src/server.js', 'src/mcp.js', 'public/index.html')
foreach ($line in $tree) {
    if ($line -cnotmatch '^([0-9]+) [a-z]+ ([0-9a-f]+)\t(.+)$') { throw 'Unexpected Git tree entry.' }
    $mode, $objectId, $path = $Matches[1], $Matches[2], $Matches[3]
    if ($path -cnotin $required -and $path -cnotmatch '^(src/[a-z0-9_-]+\.js|public/[a-z0-9_-]+\.(html|css|js|svg)|question-bank/[a-f0-9]{64}\.json)$') { continue }
    if ($mode -notin @('100644','100755')) { throw "Unsupported file type for $path" }
    $contents = Read-ReleaseBlob $objectId
    if ($path -eq 'start.cmd') {
        $contents = [Text.Encoding]::UTF8.GetBytes([Text.Encoding]::UTF8.GetString($contents).ReplaceLineEndings("`r`n"))
    }
    $files[$path] = $contents
}
foreach ($path in $required) {
    if (!$files.Contains($path)) { throw "Missing required file $path" }
}
$version = ([Text.Encoding]::UTF8.GetString($files['package.json']) | ConvertFrom-Json).version
if ($version -cnotmatch '^\d+\.\d+\.\d+$') { throw 'Expected a numeric major.minor.patch version.' }
Write-Host "Packaging v$version from $commit (committed files only)"

$runtime = [IO.File]::OpenRead((Resolve-Path -LiteralPath $NodePath).Path)
try {
    if ((Get-FileHash -Algorithm SHA256 -InputStream $runtime).Hash -ne $nodeHash) {
        throw 'Expected the official Node.js v24.19.0 win-x64/node.exe. See docs/packaging.md.'
    }
    if ($NodeLicensePath) {
        $license = [IO.File]::OpenRead((Resolve-Path -LiteralPath $NodeLicensePath).Path)
    } else {
        $license = (Invoke-WebRequest -Uri $licenseUrl -MaximumRedirection 0 -TimeoutSec 30).RawContentStream
    }
    try {
        $license.Position = 0
        if ((Get-FileHash -Algorithm SHA256 -InputStream $license).Hash -ne $licenseHash) {
            throw 'Unexpected Node.js LICENSE checksum.'
        }
        [void][IO.Directory]::CreateDirectory($output)
        $checksums = @(Write-ReleasePackage 'win-x64'; Write-ReleasePackage 'portable')
        [IO.File]::WriteAllText((Join-Path $output 'SHA256SUMS.txt'), ($checksums -join [char]10) + [char]10)
        $checksums
    } finally { $license.Dispose() }
} finally { $runtime.Dispose() }
