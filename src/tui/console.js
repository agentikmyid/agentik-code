import { spawn } from "node:child_process";

/**
 * Match Agentik Executive Command Center console font (Consolas 20) & UTF-8 on classic Windows conhost.
 * Windows Terminal / VS Code terminals already manage font & UTF-8 natively and respect OSC 11/10.
 */
export function applyClassicWindowsConsoleFont() {
  if (process.platform !== "win32") return;
  if (process.env.WT_SESSION || process.env.TERM_PROGRAM) return;
  try {
    const psScript = [
      "$code = @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class AcodeFont {",
      "  [StructLayout(LayoutKind.Sequential)] public struct COORD { public short X; public short Y; }",
      "  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct CONSOLE_FONT_INFOEX {",
      "    public uint cbSize; public uint nFont; public COORD dwFontSize; public uint FontFamily; public uint FontWeight;",
      "    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string FaceName;",
      "  }",
      "  [DllImport(\"kernel32.dll\")] public static extern IntPtr GetStdHandle(int nStdHandle);",
      "  [DllImport(\"kernel32.dll\")] public static extern bool SetConsoleOutputCP(uint wCodePageID);",
      "  [DllImport(\"kernel32.dll\")] public static extern bool SetConsoleCP(uint wCodePageID);",
      "  [DllImport(\"kernel32.dll\", CharSet = CharSet.Unicode)] public static extern bool SetCurrentConsoleFontEx(IntPtr h, bool max, ref CONSOLE_FONT_INFOEX info);",
      "  public static void Apply() {",
      "    SetConsoleOutputCP(65001); SetConsoleCP(65001);",
      "    var f = new CONSOLE_FONT_INFOEX(); f.cbSize = (uint)Marshal.SizeOf(f);",
      "    f.dwFontSize.X = 0; f.dwFontSize.Y = 20; f.FontFamily = 54; f.FontWeight = 400; f.FaceName = \"Consolas\";",
      "    SetCurrentConsoleFontEx(GetStdHandle(-11), false, ref f);",
      "  }",
      "}",
      "'@",
      "Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue; [AcodeFont]::Apply()",
    ].join("\n");
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
  } catch {
    // ignore on restricted environments
  }
}
