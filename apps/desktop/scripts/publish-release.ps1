<#
.SYNOPSIS
  一键计算哈希、Ed25519 签名、直传 Cloudflare R2 并发布桌面客户端版本到 Sub2API。

.EXAMPLE
  .\apps\desktop\scripts\publish-release.ps1 -Token "<管理员Token>"

.EXAMPLE
  .\apps\desktop\scripts\publish-release.ps1 -Token "<管理员Token>" -Notes "修复登录与自动更新问题"

.EXAMPLE
  .\apps\desktop\scripts\publish-release.ps1 -Token "<管理员Token>" -Target mac-arm64 -ArtifactsDir "D:\Downloads\mac-arm64"
#>
param(
  [string]$Token = $env:SUB2API_ADMIN_TOKEN,
  [ValidateSet('win-x64', 'mac-arm64', 'mac-x64')]
  [string]$Target = 'win-x64',
  [ValidateSet('stable', 'nightly')]
  [string]$Channel = 'stable',
  [string]$Origin = 'https://api.waibibabo.com',
  [string]$Notes = '',
  [string]$ArtifactsDir = '',
  [string]$PrivateKey = '',
  [string]$Version = '',
  [switch]$Draft
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$PublishScript = Join-Path $PSScriptRoot 'publish-desktop-release.mjs'

if ([string]::IsNullOrWhiteSpace($PrivateKey)) {
  $PrivateKey = Join-Path $RepoRoot 'apps\desktop\.desktop-build\update-signing-private.pem'
}
if (-not (Test-Path -LiteralPath $PrivateKey)) {
  throw "未找到 Ed25519 私钥文件：$PrivateKey"
}

if ([string]::IsNullOrWhiteSpace($Token)) {
  $secure = Read-Host -Prompt '请输入 Sub2API 管理员 Token（输入时不回显）' -AsSecureString
  $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    $Token = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}
$Token = $Token.Trim()
if ([string]::IsNullOrWhiteSpace($Token)) {
  throw 'Token 不能为空'
}

if ([string]::IsNullOrWhiteSpace($Notes)) {
  $Notes = Read-Host -Prompt '更新日志（直接回车跳过）'
}

# 优先使用内置 Node 24，回退系统 PATH 中的 node
$BundledNode = Join-Path $env:USERPROFILE '.waibibabo\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$NodeExe = if (Test-Path -LiteralPath $BundledNode) { $BundledNode } else { 'node' }

$nodeArgs = @(
  $PublishScript,
  '--origin', $Origin,
  '--admin-token', $Token,
  '--private-key', $PrivateKey,
  '--target', $Target,
  '--channel', $Channel
)
if (-not [string]::IsNullOrWhiteSpace($Notes)) {
  $nodeArgs += @('--notes', $Notes)
}
if (-not [string]::IsNullOrWhiteSpace($ArtifactsDir)) {
  $nodeArgs += @('--artifacts-dir', $ArtifactsDir)
}
if (-not [string]::IsNullOrWhiteSpace($Version)) {
  $nodeArgs += @('--version', $Version)
}
if (-not $Draft) {
  $nodeArgs += '--publish'
}

Write-Host "开始发布: target=$Target channel=$Channel origin=$Origin" -ForegroundColor Cyan
& $NodeExe @nodeArgs
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}
