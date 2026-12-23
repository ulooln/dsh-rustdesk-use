# Sent on stdin inside a script block, after a verified runner open.
# Only the versioned directory belongs to this installer. Never change the
# profile, project, runtime, or another user's permissions or login settings.
$who = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.SetOwner($who)
foreach ($sid in @($who.Value, 'S-1-5-18', 'S-1-5-4')) {
  $rights = if ($sid -eq 'S-1-5-4') { 'ReadAndExecute' } else { 'FullControl' }
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    [Security.Principal.SecurityIdentifier]::new($sid), $rights, 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
}
function AssertDirectory($dir) {
  CheckPath $dir
  $actual = [IO.Directory]::GetAccessControl($dir)
  if ($actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $who.Value -or
      $actual.GetSecurityDescriptorSddlForm('Access') -ne $acl.GetSecurityDescriptorSddlForm('Access')) {
    throw 'DSH_SETUP_ACL'
  }
}
function AssertFile($file, $digest) {
  CheckPath $file
  $actual = [IO.File]::GetAccessControl($file)
  if ($actual.AreAccessRulesProtected -or
      $actual.GetAccessRules($true,$false,[Security.Principal.SecurityIdentifier]).Count -ne 0 -or
      (FileHash $file) -ne $digest) { throw 'DSH_SETUP_CONFLICT' }
}
$parent = Join-Path $env:USERPROFILE 'DshVM'
CheckPath $parent
if (!(Test-Path -LiteralPath $parent -PathType Container)) { throw 'DSH_SETUP_PATH' }
$dir = Join-Path $parent $folder
$present = Test-Path -LiteralPath $dir
$missing = @()
if ($present) {
  AssertDirectory $dir
  foreach ($file in [IO.Directory]::GetFileSystemEntries($dir)) {
    $name = [IO.Path]::GetFileName($file)
    if (!$manifest.ContainsKey($name) -and $name -ne 'node.exe') { throw 'DSH_SETUP_CONFLICT' }
  }
}
foreach ($name in $manifest.Keys) {
  $file = Join-Path $dir $name
  if (Test-Path -LiteralPath $file) { AssertFile $file $manifest[$name] }
  else { $missing += $name }
}
$node = Join-Path $dir 'node.exe'
$runtime = Join-Path $runner 'node.exe'
$nodeReady = Test-Path -LiteralPath $node
if ($nodeReady) { AssertFile $node $nodeHash }
$copyNode = $false
if (!$nodeReady) {
  CheckPath $runtime
  $copyNode = (FileHash $runtime) -eq $nodeHash
}
$changed = $missing.Count -gt 0 -or $copyNode
if ($changed -and !$bundle) { Write-Output 'DSH_SETUP MISSING'; return }
if ($changed) {
  # Extract into memory. Only names in the fixed manifest may be written.
  $stream = [IO.MemoryStream]::new([Convert]::FromBase64String($bundle))
  $zip = [IO.Compression.GZipStream]::new($stream,[IO.Compression.CompressionMode]::Decompress)
  $reader = [IO.StreamReader]::new($zip)
  try { $payload = ConvertFrom-Json -InputObject $reader.ReadToEnd() }
  finally { $reader.Dispose() }
  $work = if ($present) { $dir } else { Join-Path $parent ('setup-' + [guid]::NewGuid().ToString('N')) }
  if (!$present) {
    [void][IO.Directory]::CreateDirectory($work,$acl)
    AssertDirectory $work
  }
  $owned = @()
  try {
    if ($copyNode) {
      $to = Join-Path $work 'node.exe'
      [IO.File]::Copy($runtime,$to,$false)
      $owned += $to
      AssertFile $to $nodeHash
      $nodeReady = $true
    }
    foreach ($name in $missing) {
      $bytes = [Convert]::FromBase64String($payload.$name)
      $to = Join-Path $work $name
      $out = [IO.File]::Open($to,'CreateNew','Write','None')
      $owned += $to
      try { $out.Write($bytes,0,$bytes.Length) } finally { $out.Dispose() }
      AssertFile $to $manifest[$name]
    }
    if (!$present) { [IO.Directory]::Move($work,$dir) }
  } catch {
    foreach ($to in $owned) { [IO.File]::Delete($to) }
    if (!$present) { [IO.Directory]::Delete($work,$false) }
    throw
  }
}
$path = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($dir))
Write-Output "DSH_SETUP OK $([int]$changed) $([int]$nodeReady) $path"
