# Only the ordinary account's authorization file is reviewed. The snapshot
# stays in this PowerShell process. No path or SID comes back from the UI.
function Get-KeySnapshot($stream) {
  if ($null -eq ('DshKeyFileInfo' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
[StructLayout(LayoutKind.Sequential)]
public struct DshKeyFileInfo {
  public uint Attributes;
  public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
  public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool GetFileInformationByHandle(SafeFileHandle file, out DshKeyFileInfo info);
}
'@
  }
  $info = [DshKeyFileInfo]::new()
  if (![DshKeyFileInfo]::GetFileInformationByHandle($stream.SafeFileHandle, [ref]$info)) { throw 'DSH_KEY_ID' }
  if ($info.Links -ne 1 -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'DSH_KEY_LINK' }
  $hash = [Security.Cryptography.SHA256]::Create()
  try {
    $stream.Position = 0
    $digest = [BitConverter]::ToString($hash.ComputeHash($stream))
    return (@($info.Volume, $info.IndexHigh, $info.IndexLow, $digest) -join '/')
  } finally { $hash.Dispose() }
}
function Get-KeyReview($stream, $identity) {
  $sid = $identity.User.Value
  $trusted = @($sid, 'S-1-5-18', 'S-1-5-32-544')
  $sidType = [Security.Principal.SecurityIdentifier]
  $sections = [Security.AccessControl.AccessControlSections]'Owner,Access'
  LoginStep 'CHECK'
  $acl = $stream.GetAccessControl()
  $before = $acl.GetSecurityDescriptorSddlForm($sections)
  $rules = @($acl.GetAccessRules($true, $true, $sidType))
  $extra = @($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trusted })
  if ($acl.GetOwner($sidType).Value -ne $sid) { throw 'DSH_ACL_OWNER' }
  if (!$acl.AreAccessRulesCanonical) { throw 'DSH_ACL_ORDER' }
  if (!$extra.Count) { return }
  return @{ Path=$stream.Name; Before=$before; Snapshot=(Get-KeySnapshot $stream); Extra=$extra }
}
function Confirm-KeyAccess($review) {
  $extra = $review.Extra
  $users = @()
  foreach ($rule in $extra) {
    try { $name = $rule.IdentityReference.Translate([Security.Principal.NTAccount]).Value }
    catch { $name = $rule.IdentityReference.Value }
    if ($users -notcontains $name) { $users += $name }
  }
  if ($users.Count -gt 32) { throw 'DSH_ACL_LIMIT' }
  $inherited = $extra.IsInherited -contains $true
  $report = @{ file=$review.Path; users=$users; inherited=$inherited } | ConvertTo-Json -Compress
  LoginStep 'WAIT'
  [Console]::WriteLine('DSH_KEY_ACCESS ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($report)))
  [Console]::Out.Flush()
  if ([Console]::ReadLine() -cne 'CONFIRM_KEY_ACCESS') { throw 'DSH_ACL_CANCELLED' }
}
function Repair-KeyAccess($stream, $identity, $review) {
  LoginStep 'PLAN'
  if ($stream.Name -cne $review.Path -or (Get-KeySnapshot $stream) -cne $review.Snapshot) { throw 'DSH_KEY_CHANGED' }
  $sections = [Security.AccessControl.AccessControlSections]'Owner,Access'
  $acl = $stream.GetAccessControl()
  $before = $review.Before
  if ($acl.GetSecurityDescriptorSddlForm($sections) -cne $before) { throw 'DSH_ACL_CHANGED' }
  $trusted = @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544')
  $sidType = [Security.Principal.SecurityIdentifier]
  $rules = @($acl.GetAccessRules($true, $true, $sidType))
  $extra = $review.Extra
  $inherited = $extra.IsInherited -contains $true
  # A changed descriptor requires a new review. Preserve every deny rule and
  # all grants to the account, SYSTEM and the local Administrators group.
  # Converting inherited entries must preserve their exact masks, including
  # deny entries. Do not recreate grants by name or reset the parent ACL.
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($before)
  $dacl = $raw.DiscretionaryAcl
  if (!$dacl -or $dacl.Count -ne $rules.Count) { throw 'DSH_ACL_COMPLEX' }
  for ($i = $dacl.Count - 1; $i -ge 0; $i--) {
    $ace = $dacl[$i]
    if ($ace.AceType -notin @('AccessAllowed','AccessDenied')) { throw 'DSH_ACL_COMPLEX' }
    if ($ace.AceType -eq 'AccessAllowed' -and $ace.SecurityIdentifier.Value -notin $trusted) {
      $dacl.RemoveAce($i)
    } elseif ($inherited) {
      $ace.AceFlags = [Security.AccessControl.AceFlags]([int]$ace.AceFlags -band (-bnot [int][Security.AccessControl.AceFlags]::Inherited))
    }
  }
  if ($inherited) { $raw.SetFlags($raw.ControlFlags -bor [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) }
  $acl.SetSecurityDescriptorSddlForm($raw.GetSddlForm($sections), [Security.AccessControl.AccessControlSections]::Access)
  if (!$acl.AreAccessRulesCanonical) { throw 'DSH_ACL_COMPLEX' }
  $remaining = @($acl.GetAccessRules($true, $true, $sidType))
  if (!$remaining.Count -or $remaining.Count -ne ($rules.Count - $extra.Count)) { throw 'DSH_ACL_COMPLEX' }
  if (@($remaining | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trusted }).Count) {
    throw 'DSH_ACL_COMPLEX'
  }
  if ($stream.GetAccessControl().GetSecurityDescriptorSddlForm($sections) -cne $before) { throw 'DSH_ACL_CHANGED' }
  LoginStep 'APPLY'
  $stream.SetAccessControl($acl)
  LoginStep 'VERIFY'
  $actual = $stream.GetAccessControl()
  if ($actual.GetSecurityDescriptorSddlForm($sections) -cne $acl.GetSecurityDescriptorSddlForm($sections)) {
    throw 'DSH_ACL_VERIFY'
  }
  LoginStep 'VERIFIED'
}
