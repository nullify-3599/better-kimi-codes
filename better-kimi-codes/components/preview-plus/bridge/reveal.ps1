param(
  [Parameter(Mandatory = $true)][string]$Path
)

$ErrorActionPreference = 'Stop'
$full = [System.IO.Path]::GetFullPath($Path)
$dir = Split-Path -Parent $full
$name = Split-Path -Leaf $full

Start-Process explorer.exe -ArgumentList ('/select,"' + $full + '"')

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class PvppWin {
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr hWnd, bool fUnknown);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  public static void Focus(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return;
    ShowWindow(hwnd, 9);
    ShowWindowAsync(hwnd, 9);
    IntPtr fg = GetForegroundWindow();
    uint fgPid = 0;
    uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
    uint curThread = GetCurrentThreadId();
    bool attached = false;
    if (fgThread != 0 && fgThread != curThread) {
      attached = AttachThreadInput(curThread, fgThread, true);
    }
    uint flags = 0x0001 | 0x0002 | 0x0040;
    SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, flags);
    SetWindowPos(hwnd, new IntPtr(-2), 0, 0, 0, 0, flags);
    BringWindowToTop(hwnd);
    SetForegroundWindow(hwnd);
    SwitchToThisWindow(hwnd, true);
    if (attached) {
      AttachThreadInput(curThread, fgThread, false);
    }
  }
}
"@

$shell = New-Object -ComObject Shell.Application
$target = $null
for ($i = 0; $i -lt 40; $i++) {
  foreach ($w in @($shell.Windows())) {
    try {
      if ($w.Document.Folder.Self.Path -ieq $dir) {
        $target = $w
        break
      }
    } catch {}
  }
  if ($target) { break }
  Start-Sleep -Milliseconds 150
}
if ($target) {
  try { $target.Document.SelectItem($name, 29) } catch {}
  try { [PvppWin]::Focus([IntPtr]$target.HWND) } catch {}
}
