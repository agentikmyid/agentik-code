import { theme } from "./text.js";

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export const CONFIRM_OPTIONS = [
  { key: "y", action: "allow", label: "[Y] IZINKAN", desc: "Izinkan aksi ini sekali saja", color: () => theme.emerald, pill: () => theme.pillOk },
  { key: "n", action: "deny", label: "[N] TOLAK", desc: "Tolak aksi ini & minta cara lain", color: () => theme.rose, pill: () => theme.pillDown },
  { key: "a", action: "always", label: "[A] ALWAYS (SESI)", desc: "Aktifkan AUTO-APPROVE sampai sesi selesai", color: () => theme.goldBright, pill: () => theme.pillGold },
  { key: "esc", action: "cancel", label: "[ESC] BATAL", desc: "Hentikan seluruh giliran agent saat ini", color: () => theme.muted, pill: () => theme.pillDark },
];

export const SLASH_COMMANDS = [
  { cmd: "/model", desc: "Ganti model aktif / buka Model Picker (Ctrl+P)", args: "<id|alias>" },
  { cmd: "/workspace", desc: "Pindah folder workspace (Ctrl+O / picker)", args: "<path>" },
  { cmd: "/cd", desc: "Pindah cepat ke folder lain (cth: /cd ..)", args: "<path>" },
  { cmd: "/sessions", desc: "Lanjutkan sesi percakapan sebelumnya", args: "" },
  { cmd: "/undo", desc: "Batalkan edit file terakhir oleh agent", args: "" },
  { cmd: "/compact", desc: "Ringkas riwayat chat panjang (hemat token)", args: "" },
  { cmd: "/verbose", desc: "Toggle mode detail (latency, args & output tool)", args: "" },
  { cmd: "/sidebar", desc: "Tampilkan/sembunyikan sidebar kanan (Ctrl+B)", args: "" },
  { cmd: "/auto", desc: "Toggle mode SAFE vs AUTO-APPROVE", args: "" },
  { cmd: "/thinking", desc: "Toggle tampilan reasoning/thinking model", args: "" },
  { cmd: "/diff", desc: "Lihat ringkasan git diff workspace", args: "" },
  { cmd: "/tokens", desc: "Lihat detail pemakaian token sesi", args: "" },
  { cmd: "/clear", desc: "Reset percakapan sesi ini", args: "" },
  { cmd: "/update", desc: "Cek versi terbaru Agentik Code di npm", args: "" },
  { cmd: "/help", desc: "Tampilkan panduan shortcut & perintah", args: "" },
  { cmd: "/exit", desc: "Keluar dari Agentik Code", args: "" },
];

// Official AGENTIK Executive Command Center 2-line Gold-to-Amber Crest
export const CREST_TOP = " ▄▀█ █▀▀ █▀▀ █▄ █ ▀█▀ █ █▄▀ ";
export const CREST_BOT = " █▀█ █▄█ ██▄ █ ▀█  █  █ █ █ ";

export function formatTokens(n) {
  if (!n) return "0";
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function getSlashSuggestions(input) {
  if (!input.startsWith("/") || input.includes("\n")) return [];
  const firstToken = input.split(/\s+/)[0].toLowerCase();
  if (input.includes(" ")) return [];
  return SLASH_COMMANDS.filter((item) => item.cmd.startsWith(firstToken));
}

export function resolveSlashEnter(input, slashIdx = 0) {
  const suggestions = getSlashSuggestions(input);
  if (suggestions.length === 0) return input;
  const shownCount = Math.min(suggestions.length, 6);
  const pick = suggestions[((slashIdx % shownCount) + shownCount) % shownCount];
  return pick ? pick.cmd : input;
}

export function getAtMentionContext(input, cursor) {
  const before = String(input || "").slice(0, cursor);
  const match = before.match(/(?:^|\s)@([A-Za-z0-9_./\\-]*)$/);
  if (!match) return null;
  const query = match[1].replace(/\\/g, "/");
  const start = before.length - query.length - 1; // index of '@'
  return { query, start, end: cursor };
}

export function getFileSuggestions(state) {
  if (state.modal || state.pendingConfirm) return { ctx: null, items: [] };
  const ctx = getAtMentionContext(state.input, state.cursor);
  if (!ctx) return { ctx: null, items: [] };
  const files = Array.isArray(state.workspaceFiles) ? state.workspaceFiles : [];
  const q = ctx.query.toLowerCase();
  const matched = q
    ? files.filter((f) => f.toLowerCase().includes(q))
    : files;
  return { ctx, items: matched.slice(0, 6) };
}
