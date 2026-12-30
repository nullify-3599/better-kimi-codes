param(
  [Parameter(Mandatory = $true)][ValidateSet('word', 'excel', 'ppt')][string]$Kind,
  [Parameter(Mandatory = $true)][string]$InputPath,
  [Parameter(Mandatory = $true)][string]$OutputPath
)

$ErrorActionPreference = 'Stop'
$in = [System.IO.Path]::GetFullPath($InputPath)
$out = [System.IO.Path]::GetFullPath($OutputPath)
$dir = Split-Path -Parent $out
if (!(Test-Path -LiteralPath $dir)) {
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
}
if (Test-Path -LiteralPath $out) {
  Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue
}

$app = $null
try {
  switch ($Kind) {
    'word' {
      $app = New-Object -ComObject Word.Application
      $app.Visible = $false
      $app.DisplayAlerts = 0
      try { $app.AutomationSecurity = 3 } catch {}
      $doc = $app.Documents.Open($in, $false, $true, $false)
      try {
        $doc.ExportAsFixedFormat($out, 17)
      } finally {
        try { $doc.Close(0) } catch {}
      }
    }
    'excel' {
      $app = New-Object -ComObject Excel.Application
      $app.Visible = $false
      $app.DisplayAlerts = $false
      $app.ScreenUpdating = $false
      $wb = $app.Workbooks.Open($in, 0, $true)
      try {
        $wb.ExportAsFixedFormat(0, $out)
      } finally {
        try { $wb.Close($false) } catch {}
      }
    }
    'ppt' {
      $app = New-Object -ComObject PowerPoint.Application
      $pres = $app.Presentations.Open($in, $true, $false, $false)
      try {
        $pres.SaveAs($out, 32)
      } finally {
        try { $pres.Close() } catch {}
      }
    }
  }
  if (!(Test-Path -LiteralPath $out)) {
    throw 'Office did not produce a PDF file'
  }
} finally {
  if ($null -ne $app) {
    try { $app.Quit() } catch {}
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null } catch {}
  }
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
