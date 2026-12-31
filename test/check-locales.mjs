// 检查翻译表：代码里每个 t("...") 都有翻译，plugin.json 里的文案在 en.json 里都有英文，
// 翻译表里没有用不到的条目。
//
// 约定（和官方插件一样）：plugin.json 里的文案写中文，代码里的文案写英文。
//   en.json            把 plugin.json 的中文翻成英文（代码里本来就是英文）
//   zh-CN.json         把代码里的英文翻成简体中文（plugin.json 本来就是简体）
//   其他语言           两边都翻
//
// 用法：node test/check-locales.mjs [插件目录]      （默认仓库根目录）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(process.argv[2] || path.join(here, ".."));
const src = fs.readFileSync(path.join(dir, "index.js"), "utf8");
const code = [...new Set([...src.matchAll(/\bt\("((?:[^"\\]|\\.)*)"\)/g)].map((m) => JSON.parse(`"${m[1]}"`)))];
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
const manifestStrings = [
  manifest.name,
  manifest.description,
  ...(manifest.settings || []).flatMap((s) => [s.label, s.help, ...(s.options || []).map((o) => o.label)]),
  ...(manifest.navigation || []).map((n) => n.title),
].filter(Boolean);
// 分类名不是通过 t("字面量") 调用，而是遍历 CATS 后动态传给 t(c)，所以单独取出。
const catsMatch = src.match(/^const CATS = (\[[^\n]*\]);$/m);
const categoryStrings = catsMatch ? JSON.parse(catsMatch[1]) : [];

let bad = 0;
for (const file of fs.readdirSync(path.join(dir, "locales")).sort()) {
  const table = JSON.parse(fs.readFileSync(path.join(dir, "locales", file), "utf8"));
  const required = file === "en.json"
    ? [...manifestStrings, ...categoryStrings]
    : file === "zh-CN.json"
      ? [...code, ...categoryStrings]
      : [...manifestStrings, ...code, ...categoryStrings];
  const known = new Set([...manifestStrings, ...code, ...categoryStrings]);
  const missing = required.filter((k) => !(k in table));
  const unused = Object.keys(table).filter((k) => !known.has(k));
  console.log(`${file}: ${Object.keys(table).length} 条，缺 ${missing.length}，多余 ${unused.length}`);
  for (const k of missing) console.log(`  缺: ${k}`);
  for (const k of unused) console.log(`  多余: ${k}`);
  bad += missing.length + unused.length;
}
process.exit(bad ? 1 : 0);
