# Used inside the dedicated, non-interactive PowerShell login process.
# Start the watchdog before opening any file. Even a stalled SSH pipe
# cannot extend this process beyond its deadline. No other PID is targeted.
Add-Type -TypeDefinition @'
using System;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class DshLogin {
  public static Timer Deadline(int ms) {
    return new Timer(_ => Environment.Exit(124), null, ms, Timeout.Infinite);
  }
  public static Task<string> Decision() {
    return Task.Factory.StartNew<string>(Console.ReadLine);
  }
}
[StructLayout(LayoutKind.Sequential)]
public struct DshKeyFileInfo {
  public uint Attributes;
  public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
  public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool GetFileInformationByHandle(SafeFileHandle file, out DshKeyFileInfo info);
}
'@

function Get-KeySnapshot($stream, $bytes) {
  $info = [DshKeyFileInfo]::new()
  if (![DshKeyFileInfo]::GetFileInformationByHandle($stream.SafeFileHandle, [ref]$info)) { throw 'DSH_KEY_ID' }
  if ($info.Links -ne 1 -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'DSH_KEY_LINK' }
  $hash = [Security.Cryptography.SHA256]::Create()
  try {
    $digest = [BitConverter]::ToString($hash.ComputeHash($bytes))
    return (@($info.Volume, $info.IndexHigh, $info.IndexLow, $digest) -join '/')
  } finally { $hash.Dispose() }
}

function Check-KeyPath {
  foreach ($path in $keyPaths) {
    if (Test-Path -LiteralPath $path) {
      $item = Get-Item -LiteralPath $path -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType -eq 'HardLink') { throw 'DSH_KEY_LINK' }
    }
  }
}

# Inspection tolerates a pre-existing writer. Every change requires a fresh
# handle that excludes writers, and a match against the inspected snapshot.
function Open-KeyFile($purpose) {
  $delays = @(200, 400, 800, 1200, 1600)
  for ($i = 0; ; $i++) {
    $stream = $null
    $keep = $false
    try {
      Check-KeyPath
      if ($purpose -eq 'Inspect') {
        $stream = [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite')
      } elseif ($purpose -eq 'Create') {
        $stream = [IO.File]::Open($file, 'CreateNew', 'ReadWrite', 'Read')
      } else {
        $rights = switch ($purpose) {
          'Append' { 'Read,Write' }
          'Repair' { 'Read,ChangePermissions' }
          'Both'   { 'Read,Write,ChangePermissions' }
          default  { throw 'DSH_KEY_CHANGED' }
        }
        $stream = [IO.FileStream]::new($file, [IO.FileMode]::Open, [Security.AccessControl.FileSystemRights]$rights, [IO.FileShare]::Read, 4096, [IO.FileOptions]::None)
      }
      Check-KeyPath
      $length = $stream.Length
      if ($length -gt 4MB) { throw 'DSH_KEY_SIZE' }
      # Hash the exact bytes parsed, even if the file changes during inspection.
      $reader = [IO.BinaryReader]::new($stream, [Text.Encoding]::UTF8, $true)
      try { $bytes = $reader.ReadBytes($length + 1) } finally { $reader.Dispose() }
      if ($bytes.Length -gt 4MB) { throw 'DSH_KEY_SIZE' }
      if ($bytes.Length -ne $stream.Length) { throw 'DSH_KEY_CHANGED' }
      $reader = [IO.StreamReader]::new([IO.MemoryStream]::new($bytes), [Text.Encoding]::UTF8, $true)
      try {
        $text = $reader.ReadToEnd()
        if ($reader.CurrentEncoding.CodePage -ne 65001 -or $text.Contains([char]0)) { throw 'DSH_KEY_ENCODING' }
      } finally { $reader.Dispose() }
      $sections = [Security.AccessControl.AccessControlSections]'Owner,Access'
      $acl = $stream.GetAccessControl()
      $result = @{
        Stream=$stream; Text=$text; Acl=$acl
        Before=$acl.GetSecurityDescriptorSddlForm($sections)
        Snapshot=(Get-KeySnapshot $stream $bytes)
      }
      $keep = $true
      return $result
    } catch {
      $hr = $_.Exception.GetBaseException().HResult.ToString('X8')
      if ($hr -in @('80070002','80070003')) {
        if ($purpose -eq 'Inspect' -and $null -eq $stream) { return }
        throw 'DSH_KEY_CHANGED'
      }
      if ($purpose -eq 'Create' -and $hr -in @('80070050','800700B7')) { throw 'DSH_KEY_CHANGED' }
      if ($hr -notin @('80070020','80070021') -or $i -ge $delays.Count -or $purpose -eq 'Create') { throw }
    } finally {
      if (!$keep -and $null -ne $stream) { $stream.Dispose() }
    }
    [Console]::Error.WriteLine(('DSH_KEY_RETRY {0} {1}' -f ($i+1), $delays[$i]))
    Start-Sleep -Milliseconds $delays[$i]
  }
}
