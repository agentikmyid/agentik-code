import { spawn, spawnSync } from "node:child_process";

/**
 * Copy plain UTF-8 text to the OS clipboard using built-in platform tools (zero dependencies).
 * On Windows, sends UTF-16LE with BOM to clip.exe so Unicode characters stay intact.
 */
export function buildOsc52Sequence(text, env = process.env) {
  const encoded = Buffer.from(String(text ?? ""), "utf8").toString("base64");
  const osc = `\x1b]52;c;${encoded}\x07`;
  if (env?.TMUX) {
    return `\x1bPtmux;\x1b${osc}\x1b\\`;
  }
  return osc;
}

export function copyToClipboard(text, options = {}) {
  const content = String(text ?? "");
  if (!content) return { ok: false, error: "Teks kosong." };

  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const stdout = options.stdout || process.stdout;
  const spawnSyncImpl = options.spawnSyncImpl || spawnSync;

  if (platform === "win32") {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, "utf16le")]);
    const res = spawnSyncImpl("clip", [], { input: utf16, windowsHide: true, timeout: 3000 });
    if (!res.error && res.status === 0) return { ok: true };

    const ps = spawnSyncImpl(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())"],
      { input: content, encoding: "utf8", windowsHide: true, timeout: 4000 }
    );
    if (!ps.error && ps.status === 0) return { ok: true };
    return { ok: false, error: "Gagal mengakses clipboard Windows." };
  }

  if (platform === "darwin") {
    const res = spawnSyncImpl("pbcopy", [], { input: content, encoding: "utf8", timeout: 3000 });
    if (!res.error && res.status === 0) return { ok: true };
    return { ok: false, error: "Gagal menjalankan pbcopy." };
  }

  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, "utf16le")]);
    const wslRes = spawnSyncImpl("clip.exe", [], {
      input: utf16,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 3000,
    });
    if (!wslRes.error && wslRes.status === 0) return { ok: true, method: "clip.exe" };
  }

  const linuxTools = env.WAYLAND_DISPLAY
    ? [
        ["wl-copy", []],
        ["xclip", ["-selection", "clipboard"]],
        ["xsel", ["--clipboard", "--input"]],
      ]
    : [
        ["xclip", ["-selection", "clipboard"]],
        ["xsel", ["--clipboard", "--input"]],
        ["wl-copy", []],
      ];
  for (const [cmd, args] of linuxTools) {
    const res = spawnSyncImpl(cmd, args, {
      input: content,
      encoding: "utf8",
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 3000,
    });
    if (!res.error && res.status === 0) return { ok: true, method: cmd };
  }

  // Fallback: OSC 52 terminal clipboard escape sequence (works over SSH, containers, and minimal Linux without xclip/wl-copy)
  if (stdout && stdout.isTTY && typeof stdout.write === "function" && Buffer.byteLength(content, "utf8") <= 100_000) {
    try {
      stdout.write(buildOsc52Sequence(content, env));
      return { ok: true, method: "osc52" };
    } catch {
      // fall through to error
    }
  }

  return {
    ok: false,
    error: "Utility clipboard (wl-copy/xclip/xsel) tidak tersedia. Install xclip atau wl-clipboard.",
  };
}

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
