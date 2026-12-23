param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw '请以普通权限运行此程序。'
}
if (![Environment]::UserInteractive) { throw '请在桌面测试账户下运行。' }
$dest = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'DshDesktop'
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
Write-Host '请使用独立的普通测试账户。关闭助手或输入 D 可断开连接。'
Write-Host '安装到' $dest
if ((Read-Host '输入 YES 安装并启用登录启动，其他输入取消') -cne 'YES') { return }

$files = 'desktop-helper.mjs','desktop-channel.mjs','runner.mjs','wire.mjs','sandbox.mjs','LICENSE'
foreach ($file in $files) {
  if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $file) -PathType Leaf)) { throw "缺少 $file，请完整解压后重试。" }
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
if (!(Test-Path -LiteralPath $node -PathType Leaf) -or (Get-Item -LiteralPath $node).VersionInfo.ProductMajorPart -lt 22) {
  $node = Join-Path $dest 'node-v24.22.1.exe'
  if (!(Test-Path -LiteralPath $node)) {
    $tmp = Join-Path $dest ([Guid]::NewGuid().ToString() + '.part')
    try {
      $local = Join-Path $PSScriptRoot 'node.exe'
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
  [IO.File]::Copy((Join-Path $PSScriptRoot $file),$to,$true)
}
$shortcut.TargetPath = $node
$shortcut.Arguments = '"' + $entry + '"'
$shortcut.WorkingDirectory = $dest
$shortcut.Description = 'Visible DSH desktop test helper'
$shortcut.WindowStyle = 1
$shortcut.Save()
Write-Host '安装完成。以后登录此账户时会自动打开助手。运行 Remove-Desktop.cmd 可取消。'
Start-Process -FilePath $link -WindowStyle Normal
