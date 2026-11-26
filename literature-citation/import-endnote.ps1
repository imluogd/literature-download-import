param(
  [Parameter(Mandatory = $true)]
  [string]$EnwPath,
  [int]$TimeoutSeconds = 90,
  [string]$WindowTitle = '',
  [string]$LogPath = '',
  [switch]$InspectOnly
)

$ErrorActionPreference = 'Stop'

$script:LogPath = if ($LogPath) { $LogPath } else { Join-Path $env:TEMP 'import-endnote.log' }
function Write-Log([string]$msg) {
  Add-Content -LiteralPath $script:LogPath -Value ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss.fff'), $msg)
}

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;

public class EndNoteImportNative {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumThreadWindows(uint threadId, EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr hDlg, int id);
  [DllImport("user32.dll")] public static extern bool SetWindowText(IntPtr hWnd, string text);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, StringBuilder lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL, wParamH; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public HARDWAREINPUT hi; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }

  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

  static void KeyDown(ushort vk, ushort scan, uint flags) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1;
    a[0].U.ki.wVk = vk;
    a[0].U.ki.wScan = scan;
    a[0].U.ki.dwFlags = flags;
    SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }

  static void KeyUp(ushort vk, ushort scan, uint flags) {
    INPUT[] a = new INPUT[1];
    a[0].type = 1;
    a[0].U.ki.wVk = vk;
    a[0].U.ki.wScan = scan;
    a[0].U.ki.dwFlags = flags | 0x0002;
    SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void TypeAndEnter(string text) {
    // Ctrl+A
    KeyDown(0x11, 0, 0);
    KeyDown(0x41, 0, 0);
    KeyUp(0x41, 0, 0);
    KeyUp(0x11, 0, 0);
    Thread.Sleep(30);

    // Unicode characters, independent of keyboard layout.
    foreach (char c in text) {
      KeyDown(0, (ushort)c, 0x0004);
      KeyUp(0, (ushort)c, 0x0004);
      Thread.Sleep(1);
    }
    KeyDown(0x0D, 0, 0);
    KeyUp(0x0D, 0, 0);
  }

  static IntPtr _found = IntPtr.Zero;
  static string _needle = "";
  static int _mode = 0;

  static bool FindWindowCallback(IntPtr h, IntPtr l) {
    if (!IsWindowVisible(h)) return true;
    StringBuilder title = new StringBuilder(512);
    GetWindowText(h, title, 512);
    StringBuilder cls = new StringBuilder(256);
    GetClassName(h, cls, 256);
    string t = title.ToString();
    string c = cls.ToString();
    if (_mode == 1 && c.StartsWith("Afx:") && t.Contains(_needle)) {
      _found = h; return false;
    }
    if (_mode == 2 && c == "#32770" && t == "Import File") {
      _found = h; return false;
    }
    if (_mode == 3 && c == "#32770" && t != "Import File") {
      _found = h; return false;
    }
    if (_mode == 5 && c == "#32770" && t == "EndNote") {
      _found = h; return false;
    }
    return true;
  }

  static IntPtr FindOnThread(uint threadId, int mode, string needle) {
    _found = IntPtr.Zero;
    _mode = mode;
    _needle = needle ?? "";
    EnumThreadWindows(threadId, FindWindowCallback, IntPtr.Zero);
    return _found;
  }

  public static IntPtr FindEndNoteWindow(uint threadId, string needle) {
    return FindOnThread(threadId, 1, needle);
  }
  public static IntPtr FindImportDialog(uint threadId) {
    return FindOnThread(threadId, 2, "");
  }
  public static IntPtr FindFileDialog(uint threadId) {
    return FindOnThread(threadId, 3, "");
  }
  public static IntPtr FindResultDialog(uint threadId) {
    return FindOnThread(threadId, 5, "");
  }

  static IntPtr _childFound = IntPtr.Zero;
  static string _childClass = "";
  static int _childId = -1;

  static bool FindChildCallback(IntPtr h, IntPtr l) {
    StringBuilder cls = new StringBuilder(256);
    GetClassName(h, cls, 256);
    if (cls.ToString() == _childClass && GetDlgCtrlID(h) == _childId) {
      _childFound = h; return false;
    }
    return true;
  }

  public static IntPtr FindChild(IntPtr parent, string className, int id) {
    _childFound = IntPtr.Zero;
    _childClass = className;
    _childId = id;
    EnumChildWindows(parent, FindChildCallback, IntPtr.Zero);
    return _childFound;
  }

  static StringBuilder _dialogText = new StringBuilder();

  static bool TextCallback(IntPtr h, IntPtr l) {
    StringBuilder cls = new StringBuilder(256);
    GetClassName(h, cls, 256);
    if (cls.ToString() == "Static") {
      StringBuilder t = new StringBuilder(1024);
      GetWindowText(h, t, 1024);
      if (t.Length > 0) _dialogText.AppendLine(t.ToString());
    }
    return true;
  }

  public static string GetDialogText(IntPtr dlg) {
    _dialogText = new StringBuilder();
    EnumChildWindows(dlg, TextCallback, IntPtr.Zero);
    return _dialogText.ToString();
  }
}
'@

function Get-ImportDialog {
  return [EndNoteImportNative]::FindImportDialog($script:enThreadId)
}

function Find-EndNoteWindow([uint32]$threadId, [string]$needle) {
  return [EndNoteImportNative]::FindEndNoteWindow($threadId, $needle)
}

function Get-FileDialog {
  return [EndNoteImportNative]::FindFileDialog($script:enThreadId)
}

function Get-ResultDialog {
  return [EndNoteImportNative]::FindResultDialog($script:enThreadId)
}

function Find-ChildControl([IntPtr]$parent, [string]$className, [int]$id) {
  return [EndNoteImportNative]::FindChild($parent, $className, $id)
}

function Assert-Foreground([IntPtr]$Expected, [string]$Stage) {
  $actual = [EndNoteImportNative]::GetForegroundWindow()
  Write-Log "FOREGROUND $Stage expected=$Expected actual=$actual"
  if ($actual -ne $Expected) {
    Write-Log "FOREGROUND_MISMATCH $Stage expected=$Expected actual=$actual"
    throw "Foreground window changed before $Stage; aborting import."
  }
}

function Click-At([int]$x, [int]$y, [IntPtr]$Expected, [string]$Stage) {
  Assert-Foreground $Expected $Stage
  [void][EndNoteImportNative]::SetCursorPos($x, $y)
  Start-Sleep -Milliseconds 150
  # Re-check immediately before the global mouse event.
  Assert-Foreground $Expected $Stage
  [EndNoteImportNative]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
  [EndNoteImportNative]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 450
}

function Set-ComboIndex([IntPtr]$dlg, [int]$id, [int]$index) {
  $combo = [EndNoteImportNative]::GetDlgItem($dlg, $id)
  if ($combo -eq [IntPtr]::Zero) { throw "Import dialog control $id not found" }
  [void][EndNoteImportNative]::SendMessage($combo, 0x014E, [IntPtr]$index, [IntPtr]::Zero)
  # CBN_SELCHANGE = 1; make the dialog read the new selection.
  $wparam = [IntPtr]($id -bor (1 -shl 16))
  [void][EndNoteImportNative]::SendMessage($dlg, 0x0111, $wparam, $combo)
}

function Get-ComboIndex([IntPtr]$dlg, [int]$id) {
  $combo = [EndNoteImportNative]::GetDlgItem($dlg, $id)
  return [int][EndNoteImportNative]::SendMessage($combo, 0x0147, [IntPtr]::Zero, [IntPtr]::Zero)
}

function Close-ImportDialog([IntPtr]$dlg) {
  $cancel = [EndNoteImportNative]::GetDlgItem($dlg, 2)
  if ($cancel -ne [IntPtr]::Zero) {
    [void][EndNoteImportNative]::SendMessage($cancel, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
  }
}

try {
  Remove-Item -LiteralPath $script:LogPath -Force -ErrorAction SilentlyContinue
  Write-Log "START $EnwPath"
  if (-not (Test-Path -LiteralPath $EnwPath)) {
    throw "ENW file not found: $EnwPath"
  }
  $enw = (Resolve-Path -LiteralPath $EnwPath).Path
  $first = Get-Content -LiteralPath $enw -TotalCount 1 -Encoding UTF8
  if ($first -notmatch '^%0\s') {
    throw "Not an EndNote tagged file (first line must be %0 ...): $enw"
  }

  $proc = Get-Process EndNote -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $proc) {
    throw 'EndNote is not running, or no library window is open. Open the target library first.'
  }
  $hwnd = $proc.MainWindowHandle
  $procId = 0
  $script:enThreadId = [EndNoteImportNative]::GetWindowThreadProcessId($hwnd, [ref]$procId)
  if ($WindowTitle) {
    $hwnd = Find-EndNoteWindow $script:enThreadId $WindowTitle
    if ($hwnd -eq [IntPtr]::Zero) {
      throw "EndNote window not found: $WindowTitle"
    }
  }
  Write-Log "PROC $hwnd THREAD $($script:enThreadId) WINDOW $WindowTitle"

  $leftoverImport = Get-ImportDialog
  if ($leftoverImport -ne [IntPtr]::Zero) {
    Close-ImportDialog $leftoverImport
    Start-Sleep -Milliseconds 400
  }
  $leftoverResult = Get-ResultDialog
  if ($leftoverResult -ne [IntPtr]::Zero) {
    [void][EndNoteImportNative]::PostMessage($leftoverResult, 0x0111, [IntPtr]1, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 600
  }

  [void][EndNoteImportNative]::ShowWindow($hwnd, 9)
  Start-Sleep -Milliseconds 400
  [void][EndNoteImportNative]::SetWindowPos($hwnd, [IntPtr](-1), 0, 0, 0, 0, 0x0043)
  Start-Sleep -Milliseconds 150
  [void][EndNoteImportNative]::SetWindowPos($hwnd, [IntPtr](-2), 0, 0, 0, 0, 0x0043)
  [void][EndNoteImportNative]::SetForegroundWindow($hwnd)
  Start-Sleep -Milliseconds 500

  $existing = Get-ImportDialog
  if ($existing -ne [IntPtr]::Zero) {
    throw 'An Import File dialog is already open; close it first.'
  }

  $rect = New-Object EndNoteImportNative+RECT
  [void][EndNoteImportNative]::GetWindowRect($hwnd, [ref]$rect)
  if (($rect.Right - $rect.Left) -lt 600) {
    throw 'EndNote main window size is unexpected; cannot locate menus.'
  }

  Write-Host 'IMPORT_STARTING_IN 3 - do not click, type, or switch windows'
  Start-Sleep -Seconds 3
  Assert-Foreground $hwnd 'countdown end'

  Click-At ($rect.Left + 26) ($rect.Top + 40) $hwnd 'File menu'
  Click-At ($rect.Left + 60) ($rect.Top + 414) $hwnd 'Import menu'
  Click-At ($rect.Left + 385) ($rect.Top + 414) $hwnd 'Import > File'

  $dlg = [IntPtr]::Zero
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 250
    $dlg = Get-ImportDialog
    if ($dlg -ne [IntPtr]::Zero) { break }
  }
  if ($dlg -eq [IntPtr]::Zero) {
    throw 'Import File dialog not found. Check the EndNote version/language menu layout.'
  }
  Write-Log "DLG $dlg"

  $edit = [EndNoteImportNative]::GetDlgItem($dlg, 1100)
  if ($edit -eq [IntPtr]::Zero) {
    Close-ImportDialog $dlg
    throw 'Import File dialog is missing the path edit control (ID 1100).'
  }

  # The filename edit is a display field; the Import button is enabled by the
  # Choose... file dialog, not by WM_SETTEXT on the RichEdit.
  $choose = [EndNoteImportNative]::GetDlgItem($dlg, 1097)
  if ($choose -eq [IntPtr]::Zero) {
    Close-ImportDialog $dlg
    throw 'Import File dialog is missing the Choose button (ID 1097).'
  }
  [void][EndNoteImportNative]::PostMessage($choose, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)

  $fileDlg = [IntPtr]::Zero
  $fileDeadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $fileDeadline) {
    Start-Sleep -Milliseconds 250
    $fileDlg = Get-FileDialog
    if ($fileDlg -ne [IntPtr]::Zero) { break }
  }
  if ($fileDlg -eq [IntPtr]::Zero) {
    Close-ImportDialog $dlg
    throw 'File chooser did not open.'
  }
  Write-Log "FILEDLG $fileDlg"

  # The file-name edit is a child Edit with ID 1148. Click it, paste the path,
  # then press Enter. This avoids language-specific accelerators.
  $fileEdit = Find-ChildControl $fileDlg 'Edit' 1148
  if ($fileEdit -eq [IntPtr]::Zero) {
    Close-ImportDialog $fileDlg
    Close-ImportDialog $dlg
    throw 'File chooser has no Edit control with ID 1148.'
  }
  Write-Log "FILEEDIT $fileEdit"
  $editRect = New-Object EndNoteImportNative+RECT
  [void][EndNoteImportNative]::GetWindowRect($fileEdit, [ref]$editRect)
  $editX = [int](($editRect.Left + $editRect.Right) / 2)
  $editY = [int](($editRect.Top + $editRect.Bottom) / 2)
  Click-At $editX $editY $fileDlg 'file chooser filename'
  Write-Log "EDIT_CLICKED $editX,$editY"

  Assert-Foreground $fileDlg 'file path typing'
  [EndNoteImportNative]::TypeAndEnter($enw)
  Write-Log 'TYPED'

  $fileDeadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $fileDeadline) {
    Start-Sleep -Milliseconds 300
    if (-not [EndNoteImportNative]::IsWindow($fileDlg)) { break }
  }
  if ([EndNoteImportNative]::IsWindow($fileDlg)) {
    Close-ImportDialog $fileDlg
    Close-ImportDialog $dlg
    throw 'File chooser did not close after selecting the ENW.'
  }
  Write-Log 'FILEDLG_CLOSED'
  Start-Sleep -Milliseconds 600

  # Import Option: EndNote Import (2); Duplicates: Discard Duplicates (1);
  Assert-Foreground $dlg 'import options'
  # Text Translation: Unicode (UTF-8) (66).
  Set-ComboIndex $dlg 1124 2
  Set-ComboIndex $dlg 1125 1
  Set-ComboIndex $dlg 1127 66
  Start-Sleep -Milliseconds 350

  if ((Get-ComboIndex $dlg 1124) -ne 2 -or
      (Get-ComboIndex $dlg 1125) -ne 1 -or
      (Get-ComboIndex $dlg 1127) -ne 66) {
    Close-ImportDialog $dlg
    throw 'Failed to set import options (EndNote Import / Discard Duplicates / UTF-8).'
  }

  $pathText = New-Object System.Text.StringBuilder 1024
  [void][EndNoteImportNative]::GetWindowText($edit, $pathText, 1024)
  Write-Host "PATH_TEXT $($pathText.ToString())"

  $importButton = [EndNoteImportNative]::GetDlgItem($dlg, 1)
  $enabled = $importButton -ne [IntPtr]::Zero -and [EndNoteImportNative]::IsWindowEnabled($importButton)
  Write-Log "COMBOS_ENABLED $enabled"
  Write-Host "IMPORT_ENABLED $enabled"
  if ($InspectOnly) {
    Close-ImportDialog $dlg
    Write-Host 'INSPECT_ONLY'
    exit 0
  }
  if (-not $enabled) {
    Close-ImportDialog $dlg
    throw 'Import button is disabled; the file path or options may be invalid.'
  }

  Write-Host "IMPORT_FILE $enw"
  Write-Host 'IMPORT_OPTION EndNote Import'
  Write-Host 'DUPLICATES Discard Duplicates'
  Write-Host 'TEXT_TRANSLATION UTF-8'

  Assert-Foreground $dlg 'Import click'
  Write-Log 'IMPORT_CLICKED'
  [void][EndNoteImportNative]::PostMessage($importButton, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    if (-not [EndNoteImportNative]::IsWindow($dlg)) { break }
  }
  if ([EndNoteImportNative]::IsWindow($dlg)) {
    Close-ImportDialog $dlg
    throw "Import did not finish within $TimeoutSeconds seconds; dialog cancelled."
  }

  # EndNote shows a summary dialog ("Imported N references... Discarded M
  # duplicate reference(s)."). Capture it, then dismiss it so the library is
  # left in a usable state.
  $resultDlg = [IntPtr]::Zero
  $resultDeadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $resultDeadline) {
    Start-Sleep -Milliseconds 250
    $resultDlg = Get-ResultDialog
    if ($resultDlg -ne [IntPtr]::Zero) { break }
  }
  if ($resultDlg -ne [IntPtr]::Zero) {
    $text = [EndNoteImportNative]::GetDialogText($resultDlg)
    Write-Log "RESULT $text"
    Write-Host ("RESULT " + ($text -replace "`r?`n", ' | '))
    $imported = [regex]::Match($text, 'Imported\s+(\d+)\s+reference')
    $discarded = [regex]::Match($text, 'Discarded\s+(\d+)\s+duplicate')
    if ($imported.Success) { Write-Host "IMPORTED_COUNT $($imported.Groups[1].Value)" }
    if ($discarded.Success) { Write-Host "DISCARDED_COUNT $($discarded.Groups[1].Value)" }
    [void][EndNoteImportNative]::PostMessage($resultDlg, 0x0111, [IntPtr]1, [IntPtr]::Zero)
    Start-Sleep -Milliseconds 600
  }

  Write-Log 'DONE'
  Write-Host 'IMPORT_DONE'
  exit 0
}
catch {
  # Leave no modal dialog behind, even when the foreground guard aborts.
  try {
    $fileDlg = Get-FileDialog
    if ($fileDlg -ne [IntPtr]::Zero) { Close-ImportDialog $fileDlg }
    $importDlg = Get-ImportDialog
    if ($importDlg -ne [IntPtr]::Zero) { Close-ImportDialog $importDlg }
    $resultDlg = Get-ResultDialog
    if ($resultDlg -ne [IntPtr]::Zero) {
      [void][EndNoteImportNative]::PostMessage($resultDlg, 0x0111, [IntPtr]1, [IntPtr]::Zero)
    }
    Start-Sleep -Milliseconds 500
  } catch {}
  Write-Error $_.Exception.Message
  exit 1
}
