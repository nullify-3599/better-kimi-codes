param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$Open = '',
  [string]$Handler = ''
)

$ErrorActionPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Write-Result($obj) {
  $obj | ConvertTo-Json -Compress -Depth 6
}

try {
  $ext = [System.IO.Path]::GetExtension($Path)
  if (-not $ext) {
    Write-Result ([pscustomobject]@{ ok = $true; ext = ''; handlers = @() })
    exit 0
  }
  $ext = $ext.ToLowerInvariant()

  Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class PvppAssoc {
  [ComImport, Guid("973810ae-9599-4b88-9e4d-6ee98c9552da"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEnumAssocHandlers {
    [PreserveSig] int Next(uint celt, out IntPtr rgelt, out uint pceltFetched);
  }

  [ComImport, Guid("f04061ac-1659-4a3f-a954-775aa57fc083"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAssocHandler {
    [PreserveSig] int GetName([MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
    [PreserveSig] int GetUIName([MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
    [PreserveSig] int GetIconLocation([MarshalAs(UnmanagedType.LPWStr)] out string ppszPath, out int piIndex, out uint pwFlags);
    [PreserveSig] int IsRecommended();
    [PreserveSig] int MakeDefault([MarshalAs(UnmanagedType.LPWStr)] string pszDescription);
    [PreserveSig] int Invoke(IntPtr pdo);
  }

  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    [PreserveSig] int BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
  }

  [ComImport, Guid("591209c7-767b-42b2-9fba-44ee4615f2c7")]
  class ApplicationAssociationRegistration { }

  [ComImport, Guid("4e530b0a-e611-4c77-a3ac-9031d022281b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IApplicationAssociationRegistration {
    [PreserveSig] int QueryCurrentDefault([MarshalAs(UnmanagedType.LPWStr)] string pszQuery, int at, int al, [MarshalAs(UnmanagedType.LPWStr)] out string ppszAssociation);
    [PreserveSig] int QueryAppIsDefault([MarshalAs(UnmanagedType.LPWStr)] string pszQuery, int at, int al, [MarshalAs(UnmanagedType.LPWStr)] string pszAppRegistryName, [MarshalAs(UnmanagedType.Bool)] out bool pfDefault);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHAssocEnumHandlers(string pszExtra, int aafFilter, out IEnumAssocHandlers ppEnumHandler);

  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern int SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);

  public static string[] List(string ext) {
    var list = new List<string>();
    IEnumAssocHandlers en;
    if (SHAssocEnumHandlers(ext, 0, out en) != 0 || en == null) return list.ToArray();
    while (true) {
      IntPtr ptr; uint fetched;
      if (en.Next(1, out ptr, out fetched) != 0 || fetched == 0) break;
      var h = (IAssocHandler)Marshal.GetObjectForIUnknown(ptr);
      Marshal.Release(ptr);
      string name = "", ui = "";
      h.GetName(out name);
      h.GetUIName(out ui);
      int rec = h.IsRecommended();
      list.Add((ui ?? "") + "\u001f" + (name ?? "") + "\u001f" + rec);
    }
    return list.ToArray();
  }

  public static string CurrentDefault(string ext) {
    try {
      var reg = (IApplicationAssociationRegistration)new ApplicationAssociationRegistration();
      string cur;
      if (reg.QueryCurrentDefault(ext, 0, 1, out cur) == 0 && cur != null) return cur;
    } catch {}
    return "";
  }

  public static int Open(string ext, string handlerKey, string filePath) {
    IEnumAssocHandlers en;
    if (SHAssocEnumHandlers(ext, 0, out en) != 0 || en == null) return -1;
    IAssocHandler target = null;
    while (true) {
      IntPtr ptr; uint fetched;
      if (en.Next(1, out ptr, out fetched) != 0 || fetched == 0) break;
      var h = (IAssocHandler)Marshal.GetObjectForIUnknown(ptr);
      Marshal.Release(ptr);
      string name = "";
      h.GetName(out name);
      if (name == handlerKey) { target = h; break; }
    }
    if (target == null) return -2;
    Guid iidShellItem = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
    IShellItem item;
    int hr = SHCreateItemFromParsingName(filePath, IntPtr.Zero, ref iidShellItem, out item);
    if (hr != 0 || item == null) return hr;
    Guid bhid = new Guid("b8c0bd9f-ed24-455c-83e6-d5390c4fe8c4");
    Guid iidDataObject = new Guid("0000010e-0000-0000-C000-000000000046");
    IntPtr pdo;
    hr = item.BindToHandler(IntPtr.Zero, ref bhid, ref iidDataObject, out pdo);
    if (hr != 0 || pdo == IntPtr.Zero) return hr;
    hr = target.Invoke(pdo);
    Marshal.Release(pdo);
    return hr;
  }
}
"@

  if ($Open -eq '1') {
    $hr = [PvppAssoc]::Open($ext, $Handler, $Path)
    if ($hr -eq 0) {
      Write-Result ([pscustomobject]@{ ok = $true; opened = $true })
    } else {
      Write-Result ([pscustomobject]@{ ok = $false; error = ('无法通过该打开方式打开文件 (HRESULT ' + $hr + ')') })
    }
    exit 0
  }

  $rows = @([PvppAssoc]::List($ext))
  $defaultProgId = [PvppAssoc]::CurrentDefault($ext)
  $defaultExe = ''
  if ($defaultProgId) {
    $k = [Microsoft.Win32.Registry]::ClassesRoot.OpenSubKey("$defaultProgId\shell\open\command")
    if ($k) {
      $cmd = [string]$k.GetValue('')
      $k.Close()
      if ($cmd) {
        $expanded = [Environment]::ExpandEnvironmentVariables($cmd.Trim())
        if ($expanded.StartsWith('"')) {
          $end = $expanded.IndexOf('"', 1)
          if ($end -gt 1) { $defaultExe = $expanded.Substring(1, $end - 1) }
        } else {
          $m = [regex]::Match($expanded, '^(\S+)')
          if ($m.Success) { $defaultExe = $m.Groups[1].Value }
        }
      }
    }
  }

  $all = New-Object System.Collections.Generic.List[object]
  $seen = New-Object System.Collections.Generic.HashSet[string]
  foreach ($row in $rows) {
    $parts = ([string]$row).Split([char]0x1f)
    if ($parts.Length -lt 3) { continue }
    $uiName = $parts[0].Trim()
    $key = $parts[1].Trim()
    $rec = ($parts[2].Trim() -eq '0')
    if (-not $key) { continue }
    if (-not $seen.Add($key.ToLowerInvariant())) { continue }
    $isDefault = $false
    if ($defaultExe -and [System.IO.Path]::IsPathRooted($key)) {
      $isDefault = ($key -ieq $defaultExe)
    }
    if (-not $uiName) { $uiName = [System.IO.Path]::GetFileNameWithoutExtension($key) }
    $all.Add([pscustomobject]@{
      name = $uiName
      command = $key
      recommended = $rec
      isDefault = $isDefault
    })
  }

  $recommended = @($all | Where-Object { $_.recommended })
  $chosen = @()
  if ($recommended.Count -gt 0) { $chosen = $recommended } else { $chosen = @($all) }
  if ($defaultExe) {
    $hasDefault = @($chosen | Where-Object { $_.isDefault }).Count -gt 0
    if (-not $hasDefault) {
      $def = @($all | Where-Object { $_.isDefault })
      if ($def.Count -gt 0) { $chosen = @($def) + @($chosen) }
    }
  }
  $ordered = @($chosen | Where-Object { $_.isDefault }) + @($chosen | Where-Object { -not $_.isDefault })

  Write-Result ([pscustomobject]@{
    ok = $true
    ext = $ext
    handlers = @($ordered | Select-Object -First 12)
  })
  exit 0
} catch {
  Write-Result ([pscustomobject]@{ ok = $false; error = [string]$_.Exception.Message })
  exit 0
}
