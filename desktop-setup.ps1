param([switch]$Remove, [switch]$VerifyOnly, [string]$PackageDirectory, [switch]$Online,
      [ValidateSet('main','dev')][string]$SwitchTo, [string]$ExpectedManifestHash)
$ErrorActionPreference = 'Stop'
$fromUpdate = !!$PackageDirectory
$switching = !!$SwitchTo
$allowRollback = $false
if (($switching -or $ExpectedManifestHash) -and
    (!$switching -or !$Online -or !$fromUpdate -or $ExpectedManifestHash -cnotmatch '^[a-f0-9]{64}$')) {
  throw '切换通道需要在线核验目标版本和完整清单。'
}
function Test-HelperDowngrade([string]$CurrentVersion,[string]$TargetVersion) {
  $a = $CurrentVersion -split '-beta\.'
  $b = $TargetVersion -split '-beta\.'
  $cmp = ([version]$a[0]).CompareTo([version]$b[0])
  if ($cmp -ne 0) { return $cmp -gt 0 }
  if ($b.Count -eq 1) { return $false }
  return ($a.Count -eq 1 -or [int]$a[1] -gt [int]$b[1])
}
$source = $PSScriptRoot
$sourceFile = Join-Path $PSScriptRoot 'update-source.txt'
if ($Online -and !$fromUpdate) { throw '缺少更新目录。' }
if ($fromUpdate) {
  if ($Remove) { throw '更新时无法移除。' }
  if ($Online) { $trusted = Join-Path $PSScriptRoot 'updates' }
  else {
    if (!(Test-Path -LiteralPath $sourceFile -PathType Leaf)) { throw '未设置助手更新目录。' }
    $trusted = [IO.File]::ReadAllText($sourceFile).Trim()
  }
  $source = [IO.Path]::GetFullPath($PackageDirectory)
  if ($trusted -notmatch '^[a-z]:\\' -or [IO.Path]::GetDirectoryName($source) -ne $trusted -or
      [IO.Path]::GetFileName($source) -notmatch '^desktop-(beta-)?[a-f0-9]{24}$') { throw '更新来源与首次确认的目录不一致。' }
}
$folder = [IO.Path]::GetFileName($source)
$managed = $folder -match '^desktop-(beta-)?[a-f0-9]{24}$'
$parent = [IO.Path]::GetDirectoryName($source)
$files = 'package.json','desktop-setup.ps1','desktop-helper.mjs','desktop-channel.mjs','runner.mjs','wire.mjs','sandbox.mjs','LICENSE','windows-acl-ed8a775ed6f36afb.mjs'
if (!$Remove) {
  $manifestPath = Join-Path $source 'desktop-manifest.json'
  if (!(Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw '请先从 dsh 的「交互桌面通道」或「双通道」下载配套 Windows ZIP 并完整解压。'
  }
  if ($managed) {
    if ($source -notmatch '^[a-z]:\\') { throw '自动更新只支持本机目录。' }
    $part = $source
    while ($part) {
      if ((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '助手来源不能是链接。' }
      $part = [IO.Path]::GetDirectoryName($part)
    }
    $hash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash
    if ($switching -and $hash -ne $ExpectedManifestHash) { throw '切换通道的清单与下载记录不一致。' }
    if (!$folder.EndsWith($hash.Substring(0,24),[StringComparison]::OrdinalIgnoreCase)) { throw '助手清单与来源不一致。' }
  }
  $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($file in $files) {
    $src = Join-Path $source $file
    if (!(Test-Path -LiteralPath $src -PathType Leaf) -or
        ((Get-Item -LiteralPath $src -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash -ne $manifest.hashes.$file) {
      throw "文件缺失或校验失败 $file，请重新下载并解压。"
    }
  }
  $package = Get-Content -LiteralPath (Join-Path $source 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($package.name -ne 'dsh-rustdesk-use' -or $package.version -ne $manifest.version -or
      $package.version -cnotmatch '^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(-beta\.[0-9]{1,6})?$') { throw '助手版本信息不一致。' }
  $beta = $package.version -cmatch '-beta\.'
  $channel = if ($beta) { '测试版（dev）' } else { '稳定版（main）' }
  if ($managed -and (($folder -match '^desktop-beta-') -ne $beta)) { throw '安装包通道与目录不一致。' }
  if ($fromUpdate) {
    $running = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($running.name -ne 'dsh-rustdesk-use' -or
        $running.version -cnotmatch '^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(-beta\.[0-9]{1,6})?$') { throw '无法核对当前助手版本。' }
    $changingBranch = ($running.version -cmatch '-beta\.') -ne $beta
    if ($switching -ne $changingBranch -or ($switching -and (($SwitchTo -eq 'dev') -ne $beta))) {
      throw '更新通道不一致。请在助手中按 C 手动切换。'
    }
    $allowRollback = $switching -and $SwitchTo -eq 'main' -and !$beta
    if (!$allowRollback -and (Test-HelperDowngrade $running.version $package.version)) {
      throw '本机助手版本更新，已停止降级。'
    }
  }
  Write-Host '已核对桌面助手文件' $package.version
}
if ($VerifyOnly) { return }
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw '请以普通权限运行此程序。'
}
if (![Environment]::UserInteractive) { throw '请在桌面测试账户下运行。' }
$dest = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'DshDesktop'
if ($switching -and $PSScriptRoot -ne $dest) { throw '请在当前用户已安装的助手中切换通道。' }
$entry = Join-Path $dest 'desktop-helper.mjs'
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'DSH Desktop Tests.lnk'
$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($link)
if ((Test-Path -LiteralPath $link) -and $shortcut.Arguments -ne ('"' + $entry + '"')) {
  throw '同名启动快捷方式属于其他应用，未做修改。'
}
if ($Remove) {
  if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link }
  Write-Host '已取消本账户的登录启动。请在助手中输入 Q 退出。测试文件和程序目录已保留。'
  Write-Host $dest
  return
}

Write-Host 'DSH 桌面测试助手  ·  仅当前 Windows 用户'
Write-Host '助手将在登录时显示终端。配对后，受信任的 dsh 工作区可在此账户下执行命令、读写文件和操作桌面。'
Write-Host 'Computer Use 可截取指定窗口并使用键鼠，授权在 dsh 对话中完成。'
Write-Host '请使用独立的普通测试账户。关闭助手或输入 D 可断开连接。'
$action = '安装'
if (Test-Path -LiteralPath $entry) {
  $action = '更新'
  $current = '旧版'
  $previous = Join-Path $dest 'package.json'
  if (Test-Path -LiteralPath $previous -PathType Leaf) {
    $installed = Get-Content -LiteralPath $previous -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($installed.name -ne 'dsh-rustdesk-use') { throw '目标目录中存在其他程序，请检查目录。' }
    $current = $installed.version
    if ($current -eq $package.version) {
      if ($fromUpdate) { return }
      $action = '重新安装'
    } elseif ($current -match '^\d+\.\d+\.\d+(-beta\.\d+)?$') {
      if (!$allowRollback -and (Test-HelperDowngrade $current $package.version)) { throw '本机助手版本更新，已停止降级。' }
    }
  }
  if (!$fromUpdate) { Write-Host '当前版本' $current '。请先在旧助手中输入 Q 并回车，正在运行的测试可能被中断。' }
}
if ($switching) {
  if (!$current -or $current -ne $running.version) { throw '当前安装版本已变化，请重新启动助手后再切换。' }
  $action = if (Test-HelperDowngrade $current $package.version) { '回退到稳定版' } else { '切换更新通道' }
}
Write-Host $action $package.version '到' $dest
$message = "将$action DSH 桌面测试助手 $($package.version) 到 $dest。`n更新通道 $channel。"
if ($current) { $message += "`n当前版本 $current。" }
if ($Online) { $message += "`n本次更新来自 GitHub · ulooln/dsh-rustdesk-use。保留原来的本机更新目录。" }
elseif ($managed) { $message += "`n仅信任自己的测试主机。以后从下列目录检查更新，每次仍需你确认。`n$parent" }
$message += "`n助手首次启动时会检查写入沙箱。缺少 Koffi 3.1.1 时会从 registry.npmjs.org 下载并校验。"
$message += "`n`n助手随当前用户登录可见启动。配对后允许该工作区执行命令、操作桌面和传输文件。`n`n是否确认$action？"
if ($switching) {
  $fromChannel = if ($beta) { '稳定版（main）' } else { '测试版（dev）' }
  $message = "当前助手 $fromChannel $current`n目标助手 $channel $($package.version)`n安装位置 $dest`n`n仅切换当前账户的 Windows 助手。DSH 插件来源不会改变。两端版本不同可能导致部分功能不可用。`n将保留工作目录和原更新目录。`n`n确认安装从 GitHub 下载的版本并重启助手吗？"
}
if ($wsh.Popup($message,0,"DSH 桌面助手 · $action",305) -ne 1) { return }
if ($switching) {
  if ((Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash -ne $ExpectedManifestHash -or
      (Get-Content -LiteralPath $previous -Raw -Encoding UTF8 | ConvertFrom-Json).version -ne $current) {
    throw '安装清单或本机版本已变化，请重新检查。'
  }
}

[void][IO.Directory]::CreateDirectory($dest)
if ((Get-Item -LiteralPath $dest -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '安装目录不能是链接。' }

$cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
switch ($cpu) {
  'AMD64' { $arch = 'x64'; $digest = 'd702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5' }
  'ARM64' { $arch = 'arm64'; $digest = '8bea91dc437fe01e7d92ef0efc6c9eaf654369aaba9b2d3e9841552ea7b95a00' }
  default { throw '需要 Windows x64 或 ARM64。' }
}
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$systemNode = $false
if ((Test-Path -LiteralPath $node -PathType Leaf) -and (Get-Item -LiteralPath $node).VersionInfo.ProductMajorPart -ge 22) {
  $signature = Get-AuthenticodeSignature -LiteralPath $node
  $systemNode = $signature.Status -eq 'Valid' -and $signature.SignerCertificate.Subject -match '^CN=OpenJS Foundation,'
  if (!$systemNode) { Write-Warning '系统 Node.js 未通过签名检查，将使用固定版本并核对摘要。' }
}
if (!$systemNode) {
  $node = Join-Path $dest 'node-v24.22.1.exe'
  if (!(Test-Path -LiteralPath $node)) {
    $tmp = Join-Path $dest ([Guid]::NewGuid().ToString() + '.part')
    try {
      $local = Join-Path $source 'node.exe'
      if ($managed) {
        $candidate = Join-Path $parent 'node.exe'
        if ((Test-Path -LiteralPath $candidate -PathType Leaf) -and (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash -eq $digest) { $local = $candidate }
      }
      if (Test-Path -LiteralPath $local -PathType Leaf) { [IO.File]::Copy($local,$tmp) }
      else {
        Write-Host '正在从 nodejs.org 下载 Node.js 24.22.1 …'
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $client = New-Object Net.WebClient
        try { $client.DownloadFile("https://nodejs.org/dist/v24.22.1/win-$arch/node.exe",$tmp) }
        finally { $client.Dispose() }
      }
      if ((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -ne $digest) { throw 'Node.js 校验失败。' }
      [IO.File]::Move($tmp,$node)
    } finally { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp } }
  }
  if ((Get-FileHash -LiteralPath $node -Algorithm SHA256).Hash -ne $digest) { throw '本地 Node.js 校验失败。' }
}
foreach ($file in $files) {
  $to = Join-Path $dest $file
  if ((Test-Path -LiteralPath $to) -and ((Get-Item -LiteralPath $to -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw "安装文件不能是链接 $file"
  }
  if ((Test-Path -LiteralPath $to) -and !(Test-Path -LiteralPath $to -PathType Leaf)) { throw "安装文件存在冲突 $file" }
}
foreach ($file in $files) {
  $to = Join-Path $dest $file
  [IO.File]::Copy((Join-Path $source $file),$to,$true)
  if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne $manifest.hashes.$file) { throw "安装后校验失败 $file" }
}
$record = Join-Path $dest 'update-source.txt'
if ((Test-Path -LiteralPath $record) -and ((Get-Item -LiteralPath $record -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
  throw '更新目录记录不能是链接。'
}
if ($Online) { Write-Host '保留现有更新来源。' }
elseif ($managed) {
  [IO.File]::WriteAllText($record,$parent,[Text.UTF8Encoding]::new($false))
} elseif (Test-Path -LiteralPath $record -PathType Leaf) {
  [IO.File]::WriteAllText($record,'',[Text.UTF8Encoding]::new($false))
}
$shortcut.TargetPath = $node
$shortcut.Arguments = '"' + $entry + '"'
$shortcut.WorkingDirectory = $dest
$shortcut.Description = 'Visible DSH desktop test helper'
$shortcut.WindowStyle = 1
$shortcut.Save()
Write-Host "$action 完成。" '以后登录此账户时会自动打开助手。运行 Remove-Desktop.cmd 可取消。'
Start-Process -FilePath $link -WindowStyle Normal
if ($fromUpdate) { Write-Output 'DSH_UPDATED' }
