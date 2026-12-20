import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { listDirTool } from "./tools.js";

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
