import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { listDirTool } from "./tools.js";

const EXISTING_RULE_FILES = [
  "CLAUDE.md",
  ".cursorrules",
  ".cursor/rules",
  ".github/copilot-instructions.md",
];

export function parseInitArgs(rawArg = "") {
  const text = String(rawArg || "").trim();
  if (!text) return { force: false, extraInstructions: "" };
  const force = /(?:^|\s)(--force|-f)(?=\s|$)/i.test(text);
  const extraInstructions = text
    .replace(/(?:^|\s)(--force|-f)(?=\s|$)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { force, extraInstructions };
}

export function buildInitPrompt(workspaceRoot, { force = false, extraInstructions = "" } = {}) {
  const root = workspaceRoot || process.cwd();
  const hasAgentsMd = existsSync(join(root, "AGENTS.md"));
  const foundOtherRules = EXISTING_RULE_FILES.filter((rel) => existsSync(join(root, rel)));

  const lines = [
    "Analisis codebase di workspace ini secara menyeluruh lalu buat atau perbarui file `AGENTS.md` di root workspace agar menjadi panduan kerja yang akurat, ringkas, dan langsung bisa dipakai oleh AI coding agent di sesi-sesi berikutnya.",
    "",
    "Langkah kerja wajib:",
    "1. Eksplorasi codebase secara paralel menggunakan tools read-only (`list_dir`, `search_files`, `read_file`). Periksa file manifest & konfigurasi nyata yang ada (`package.json`, `pyproject.toml`, `requirements.txt`, `Cargo.toml`, `go.mod`, `Makefile`, `tsconfig.json`, linter/formatter config, test config) serta beberapa file sumber utama untuk memahami arsitektur, entry point, dan gaya kode yang benar-benar dipakai.",
  ];

  if (hasAgentsMd && !force) {
    lines.push(
      "2. `AGENTS.md` sudah ada di root workspace. BACA `AGENTS.md` terlebih dahulu, pertahankan aturan custom yang masih valid, lalu perbarui dan sempurnakan bagian yang kurang atau usang berdasarkan kondisi codebase terkini (jangan menimpa membabi-buta)."
    );
  } else if (hasAgentsMd && force) {
    lines.push(
      "2. Mode `--force` aktif: bangun ulang `AGENTS.md` dari nol berdasarkan hasil inspeksi codebase terkini (tulis ulang secara bersih)."
    );
  } else {
    lines.push(
      "2. Belum ada `AGENTS.md` di root workspace. Buat file `./AGENTS.md` baru dari hasil inspeksi codebase nyata."
    );
  }

  if (foundOtherRules.length > 0) {
    lines.push(
      `3. File aturan lain terdeteksi di workspace (${foundOtherRules.join(", ")}). Baca dan serap aturan penting yang masih relevan ke dalam \`AGENTS.md\` tanpa menimbulkan kontradiksi.`
    );
  } else {
    lines.push(
      "3. Jika menemukan file aturan lain (`CLAUDE.md`, `.cursorrules`, `.github/copilot-instructions.md`, dll.), baca dan serap aturan pentingnya ke dalam `AGENTS.md`."
    );
  }

  lines.push(
    "4. Susun `AGENTS.md` dengan padat (~40–150 baris, tanpa basa-basi atau aturan generik) yang mencakup:",
    "   - **Ringkasan Proyek & Arsitektur**: tujuan proyek, tech stack nyata, struktur direktori kunci, dan entry point utama.",
    "   - **Perintah Build, Lint & Test**: perintah nyata untuk dev/build/lint, full test suite, serta cara menjalankan **1 file/kasus test spesifik** (single test).",
    "   - **Gaya & Konvensi Kode**: pola import/module, penamaan, formatting, struktur komponen/modul, dan penanganan error sesuai kode yang benar-benar ada.",
    "   - **Batasan & Gotcha Penting**: aturan keamanan/secret, file sensitif/produksi, atau catatan platform (Windows/POSIX) jika relevan.",
    "5. Simpan perubahan menggunakan `write_file` atau `edit_file` ke `AGENTS.md` di root workspace, lalu berikan ringkasan singkat poin penting yang ditulis."
  );

  const extra = String(extraInstructions || "").trim();
  if (extra) {
    lines.push("", `Fokus / instruksi tambahan dari user: ${extra}`);
  }

  return lines.join("\n");
}

function detectProjectMetadata(workspaceRoot) {
  const meta = {
    name: basename(workspaceRoot || process.cwd()),
    description: "",
    stacks: [],
    scripts: {},
    dependencies: [],
    devDependencies: [],
    engines: "",
  };

  const pkgPath = join(workspaceRoot, "package.json");
  if (existsSync(pkgPath)) {
    meta.stacks.push("Node.js");
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
      if (pkg.name) meta.name = pkg.name;
      if (pkg.description) meta.description = pkg.description;
      if (pkg.scripts && typeof pkg.scripts === "object") meta.scripts = pkg.scripts;
      if (pkg.dependencies && typeof pkg.dependencies === "object") {
        meta.dependencies = Object.keys(pkg.dependencies);
      }
      if (pkg.devDependencies && typeof pkg.devDependencies === "object") {
        meta.devDependencies = Object.keys(pkg.devDependencies);
      }
      if (pkg.engines?.node) meta.engines = `Node ${pkg.engines.node}`;
      const allDeps = new Set([...meta.dependencies, ...meta.devDependencies]);
      if (allDeps.has("typescript") || existsSync(join(workspaceRoot, "tsconfig.json"))) {
        meta.stacks.push("TypeScript");
      }
      if (allDeps.has("react")) meta.stacks.push("React");
      if (allDeps.has("next")) meta.stacks.push("Next.js");
      if (allDeps.has("ink")) meta.stacks.push("Ink TUI");
      if (allDeps.has("vite")) meta.stacks.push("Vite");
    } catch {
      // ignore malformed package.json
    }
  }

  if (existsSync(join(workspaceRoot, "pyproject.toml")) || existsSync(join(workspaceRoot, "requirements.txt"))) {
    meta.stacks.push("Python");
  }
  if (existsSync(join(workspaceRoot, "Cargo.toml"))) {
    meta.stacks.push("Rust");
  }
  if (existsSync(join(workspaceRoot, "go.mod"))) {
    meta.stacks.push("Go");
  }
  return meta;
}

export function generateAgentsMdContent(workspaceRoot) {
  const meta = detectProjectMetadata(workspaceRoot);
  let tree = "";
  try {
    tree = listDirTool(workspaceRoot, { path: ".", max_depth: 2 });
  } catch {
    tree = "(struktur direktori tidak tersedia)";
  }

  const lines = [
    `# AGENTS.md — ${meta.name}`,
    "",
    meta.description
      ? meta.description
      : "Panduan konteks proyek untuk Agentik Code (dibuat otomatis melalui `/init`).",
    "",
    "## Ringkasan Stack",
    `- **Proyek**: ${meta.name}`,
    `- **Teknologi**: ${meta.stacks.length ? meta.stacks.join(", ") : "Umum"}${meta.engines ? ` (${meta.engines})` : ""}`,
  ];

  if (meta.dependencies.length > 0) {
    lines.push(`- **Dependensi utama**: ${meta.dependencies.slice(0, 12).join(", ")}`);
  }

  const scriptEntries = Object.entries(meta.scripts);
  if (scriptEntries.length > 0) {
    lines.push("", "## Perintah Penting");
    for (const [key, val] of scriptEntries.slice(0, 10)) {
      lines.push(`- \`npm run ${key}\` — \`${val}\``);
    }
  }

  lines.push(
    "",
    "## Struktur Direktori",
    "```text",
    tree.split(/\r?\n/).slice(0, 50).join("\n"),
    "```",
    "",
    "## Konvensi Kerja Agent",
    "1. Baca file terkait terlebih dahulu sebelum melakukan perubahan.",
    "2. Gunakan `edit_file` / `write_file` untuk semua perubahan kode agar preview diff & `/undo` aktif.",
    scriptEntries.some(([k]) => k === "test")
      ? "3. Jalankan `npm test` setelah melakukan perubahan untuk memastikan tidak ada regresi."
      : "3. Verifikasi perubahan dengan menjalankan test/linter yang relevan sebelum selesai.",
    "4. Jaga perubahan tetap minimal, konsisten dengan gaya kode yang ada, dan jangan ubah file di luar cakupan tugas."
  );

  return lines.join("\n") + "\n";
}

export function initAgentsMd(workspaceRoot, { force = false } = {}) {
  const targetPath = join(workspaceRoot, "AGENTS.md");
  if (existsSync(targetPath) && !force) {
    return {
      created: false,
      exists: true,
      path: targetPath,
      message: "AGENTS.md sudah ada. Gunakan /init --force jika ingin menimpa dengan versi baru.",
    };
  }
  const content = generateAgentsMdContent(workspaceRoot);
  writeFileSync(targetPath, content, "utf8");
  return {
    created: true,
    exists: false,
    path: targetPath,
    content,
    message: "AGENTS.md berhasil dibuat di root workspace.",
  };
}
