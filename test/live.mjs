// 用应用里已登录的状态，对插件的「只读」接口做一遍真实请求，只打印返回值的结构。
//
// - 登录状态从应用的插件数据目录读进内存（只读，不写回、不打印）。
// - 只调用不改动账号的接口；like / 收藏 / 建删歌单 / 发评论 / signIn / signOut 一律不调。
// - 输出只有类型、长度和少量非隐私数值，不输出歌单名、昵称等内容。
//
// 用法：node test/live.mjs [插件目录]        （默认仓库根目录）
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(process.argv[2] || path.join(here, ".."));
const storageFile =
  process.env.NCM_STORAGE || path.join(process.env.APPDATA || "", "YesPlayMusic", "plugin-data", "netease", "storage.json");

let mem;
try {
  mem = JSON.parse(fs.readFileSync(storageFile, "utf8"));
} catch (e) {
  console.error("读不到登录状态文件：", e.code || e.message);
  process.exit(2);
}
console.log("storage keys:", Object.keys(mem).join(", "), "| cookie keys:", Object.keys(mem.cookie || {}).join(", "));

globalThis.host = {
  platform: "windows", arch: "amd64", dir: pluginDir, dataDir: path.dirname(storageFile),
  storage: {
    get: (k) => (k in mem ? structuredClone(mem[k]) : null),
    set: (k, v) => { mem[k] = structuredClone(v); },   // 只改内存
    remove: (k) => { delete mem[k]; },                 // 只改内存
  },
  setting: () => "",
  language: () => "zh-CN",
  t: (s) => s,
  openURL: () => {},
  crypto: {
    md5: (s) => crypto.createHash("md5").update(String(s), "utf8").digest("hex"),
    aesEcbEncrypt: (key, text) => {
      const c = crypto.createCipheriv(`aes-${Buffer.byteLength(key) * 8}-ecb`, Buffer.from(key, "utf8"), null);
      return Buffer.concat([c.update(String(text), "utf8"), c.final()]).toString("hex");
    },
  },
  signInPrompt: () => {},
  webSignIn: () => Promise.reject(new Error("unsupported")),
};

// ── 结构摘要：不输出字符串内容 ──
function shape(v, depth = 0) {
  if (v === null) return "null";
  if (v === undefined) return "undefined";
  if (typeof v === "string") return v === "" ? "''" : `str(${v.length})`;
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.length ? `[${v.length}× ${depth > 3 ? "…" : shape(v[0], depth + 1)}]` : "[]";
  if (typeof v === "object") {
    if (depth > 3) return "{…}";
    return "{" + Object.entries(v).map(([k, x]) => `${k}: ${shape(x, depth + 1)}`).join(", ") + "}";
  }
  return typeof v;
}

// ── 按应用 models.dart 的期望检查字段 ──
const problems = [];
const note = (where, msg) => { if (problems.length < 200) problems.push(`${where}: ${msg}`); };
const isStr = (x) => typeof x === "string";
function checkArtist(a, w) {
  if (!a || typeof a !== "object") return note(w, "artist 不是对象");
  if (!isStr(a.id)) note(w, `artist.id 不是字符串 (${typeof a.id})`);
  if (a.id === "0") note(w, "artist.id 是 '0'");
  if (!isStr(a.name) || !a.name) note(w, "artist.name 为空");
  if (a.imageUrl !== undefined && !/^https:\/\//.test(a.imageUrl)) note(w, "artist.imageUrl 不是 https");
}
function checkAlbum(a, w, { full = false } = {}) {
  if (!a || typeof a !== "object") return note(w, "album 不是对象");
  if (!isStr(a.id)) note(w, "album.id 不是字符串");
  if (a.id === "0") note(w, "album.id 是 '0'");
  if (full && !a.id) note(w, "album.id 为空");
  if (full && !a.name) note(w, "album.name 为空");
  if (a.imageUrl !== undefined && !/^https:\/\//.test(a.imageUrl)) note(w, "album.imageUrl 不是 https");
  if (a.released !== undefined && !/^\d{4}(-\d{2}-\d{2})?$/.test(a.released)) note(w, `album.released 格式不对: ${a.released}`);
  if (a.added !== undefined && Number.isNaN(Date.parse(a.added))) note(w, "album.added 不是日期");
  for (const x of a.artists || []) checkArtist(x, w + ".artists");
}
function checkTrack(t, w) {
  if (!t || typeof t !== "object") return note(w, "track 不是对象");
  if (!isStr(t.id) || !t.id) note(w, "track.id 为空或不是字符串");
  if (!isStr(t.name) || !t.name) note(w, `track.name 为空 (id ${t.id})`);
  if (!Array.isArray(t.artists)) note(w, "track.artists 不是数组");
  else { if (!t.artists.length) note(w, `track.artists 为空 (id ${t.id})`); for (const a of t.artists) checkArtist(a, w + ".artists"); }
  checkAlbum(t.album, w + ".album");
  if (typeof t.duration !== "number" || !(t.duration > 0)) note(w, `track.duration 不是正数 (${t.duration}, id ${t.id})`);
  if (t.unavailable !== undefined && typeof t.unavailable !== "boolean") note(w, "track.unavailable 不是布尔");
}
function checkPlaylist(p, w) {
  if (!p || typeof p !== "object") return note(w, "playlist 不是对象");
  if (!isStr(p.id) || !p.id) note(w, "playlist.id 为空");
  if (!isStr(p.name)) note(w, "playlist.name 不是字符串");
  for (const k of ["mine", "saved", "fixed"]) if (p[k] !== undefined && typeof p[k] !== "boolean") note(w, `playlist.${k} 不是布尔 (${typeof p[k]})`);
  if (p.imageUrl !== undefined && !/^https:\/\//.test(p.imageUrl)) note(w, "playlist.imageUrl 不是 https");
}
const stat = (tracks) => `${tracks.length} 首, 不可播放 ${tracks.filter((t) => t.unavailable).length}, 重复 id ${tracks.length - new Set(tracks.map((t) => t.id)).size}`;

const m = await import(pathToFileURL(path.join(pluginDir, "index.js")).href);
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const out = await fn();
    JSON.parse(JSON.stringify(out ?? null));
    console.log(`\n■ ${name}  (${Date.now() - t0} ms)`);
    return out;
  } catch (e) {
    console.log(`\n■ ${name}  ✗ 抛错 code=${e.code || ""} message=${e.message}`);
    note(name, `抛错: ${e.code || ""} ${e.message}`);
    return undefined;
  }
}

// 1. 账号
const acct = await step("account", () => m.account());
console.log("  ", shape(acct));
if (!acct) { console.log("没有登录，结束。"); process.exit(1); }

// 2. 歌单列表
const lists = (await step("playlists", () => m.playlists())) || [];
console.log("  ", Array.isArray(lists) ? `数组 ${lists.length} 个` : "✗ 不是数组", "| mine", lists.filter((p) => p.mine).length, "saved", lists.filter((p) => p.saved).length, "fixed", lists.filter((p) => p.fixed).length);
console.log("   first:", shape(lists[0]));
lists.forEach((p, i) => checkPlaylist(p, `playlists[${i}]`));
if (lists.length && !lists[0].fixed) note("playlists", "第一个歌单（我喜欢的音乐）没有标 fixed");

// 3. 一个歌单的详情：我喜欢的音乐 + 一个收藏的歌单
for (const p of [lists.find((x) => x.fixed), lists.find((x) => x.saved), lists.filter((x) => x.mine && !x.fixed).sort((a, b) => (b.trackCount || 0) - (a.trackCount || 0))[0]].filter(Boolean)) {
  const kind = p.fixed ? "喜欢的音乐" : p.saved ? "收藏的歌单" : "自建最大歌单";
  const d = await step(`playlist(${kind}, 声明 ${p.trackCount} 首)`, () => m.playlist({ id: p.id }));
  if (!d) continue;
  console.log("  ", shape({ ...d, tracks: undefined }), "| tracks:", stat(d.tracks || []));
  console.log("   track[0]:", shape((d.tracks || [])[0]));
  (d.tracks || []).forEach((t, i) => checkTrack(t, `playlist(${kind}).tracks[${i}]`));
  if ((d.tracks || []).length !== p.trackCount) console.log(`   注意：返回 ${d.tracks.length} 首，歌单声明 ${p.trackCount} 首`);
  if (d.mine !== p.mine || d.fixed !== p.fixed) note(`playlist(${kind})`, `mine/fixed 与列表不一致 (${d.mine}/${d.fixed} vs ${p.mine}/${p.fixed})`);
}

// 4. 喜欢的歌：按应用的翻页方式（offset = 已收到的条数）走到头
{
  const all = [];
  let pages = 0, more = true;
  const t0 = Date.now();
  while (more && pages < 400) {
    const r = await step(`liked(offset=${all.length})`, () => m.liked({ offset: all.length }));
    if (!r) break;
    pages++;
    if (!Array.isArray(r.tracks)) { note("liked", "tracks 不是数组"); break; }
    console.log("  ", `tracks ${r.tracks.length}, more=${r.more}`);
    r.tracks.forEach((t, i) => checkTrack(t, `liked[${all.length + i}]`));
    all.push(...r.tracks);
    more = r.more === true;
    if (!r.tracks.length) break;
  }
  console.log(`   liked 合计：${pages} 页, ${stat(all)}, 用时 ${Date.now() - t0} ms`);
  const fixed = lists.find((x) => x.fixed);
  if (fixed && fixed.trackCount !== all.length) console.log(`   注意：喜欢的歌 ${all.length} 首，「我喜欢的音乐」歌单声明 ${fixed.trackCount} 首`);
  if (all.length - new Set(all.map((t) => t.id)).size) note("liked", "翻页结果里有重复的歌");
  const beyond = await step("liked(offset=10000000)", () => m.liked({ offset: 10000000 }));
  console.log("  ", shape(beyond));
  const ids = [...all.slice(0, 3).map((t) => t.id), "1"];
  const il = await step("isLiked(3 首喜欢的 + 1 首没喜欢的)", () => m.isLiked({ ids }));
  console.log("  ", shape(il), "| values:", ids.map((id) => il?.[id]).join(","));
}

// 5. 收藏专辑：按应用的翻页方式（一直取到空数组）
let firstAlbumId;
{
  const all = [];
  let pages = 0;
  while (pages < 400) {
    const r = await step(`savedAlbums(offset=${all.length})`, () => m.savedAlbums({ offset: all.length }));
    if (r === undefined) break;
    pages++;
    if (!Array.isArray(r)) { note("savedAlbums", `返回值不是数组，而是 ${shape(r)}`); console.log("   ✗", shape(r)); break; }
    console.log("  ", `数组 ${r.length} 个`, r.length ? shape(r[0]) : "");
    r.forEach((a, i) => checkAlbum(a, `savedAlbums[${all.length + i}]`, { full: true }));
    if (!r.length) break;
    all.push(...r);
  }
  firstAlbumId = all[0]?.id;
  console.log(`   savedAlbums 合计：${pages} 次调用, ${all.length} 张, 重复 ${all.length - new Set(all.map((a) => a.id)).size}, 带 released 的 ${all.filter((a) => a.released).length}, 带 added 的 ${all.filter((a) => a.added).length}`);
}

// 6. 专辑页 / 歌手页（登录态下的 saved / following）
{
  const id = firstAlbumId || "18905";
  const a = await step(`album(${firstAlbumId ? "第一张收藏的专辑" : "18905"})`, () => m.album({ id }));
  if (a) {
    console.log("  ", shape(a.album), "| tracks:", stat(a.tracks || []));
    checkAlbum(a.album, "album.album", { full: true });
    (a.tracks || []).forEach((t, i) => checkTrack(t, `album.tracks[${i}]`));
    if (firstAlbumId && a.album.saved !== true) note("album", "收藏的专辑 saved 不是 true");
    const arId = a.album.artists?.[0]?.id;
    if (arId) {
      const ar = await step("artist(该专辑的歌手)", () => m.artist({ id: arId }));
      if (ar) {
        console.log("  ", shape(ar.artist), `| tracks ${ar.tracks?.length} albums ${ar.albums?.length} related ${ar.related?.length}`);
        console.log("   album[0]:", shape(ar.albums?.[0]));
        (ar.tracks || []).forEach((t, i) => checkTrack(t, `artist.tracks[${i}]`));
        (ar.albums || []).forEach((x, i) => checkAlbum(x, `artist.albums[${i}]`, { full: true }));
        (ar.related || []).forEach((x, i) => checkArtist(x, `artist.related[${i}]`));
      }
    }
  }
}

// 7. 最近播放、个人主页、首页、私人 FM
{
  const r = await step("recent", () => m.recent());
  if (r) { console.log("  ", Array.isArray(r) ? `数组 ${r.length}` : "✗ 不是数组", shape(r[0])); (Array.isArray(r) ? r : []).forEach((t, i) => checkTrack(t, `recent[${i}]`)); }
  const p = await step("profile", () => m.profile());
  if (p) console.log("  ", shape({ ...p, playlists: undefined }), `| playlists ${p.playlists?.length}`, "| stats:", (p.stats || []).map((s) => typeof s.value).join(","));
  const h = await step("home", () => m.home());
  if (h) {
    for (const s of h.sections || []) {
      console.log("  ", `section style=${s.style || ""} modes=${s.modes?.length ?? "-"} tracks=${s.tracks?.length ?? "-"} albums=${s.albums?.length ?? "-"} playlists=${s.playlists?.length ?? "-"} morePage=${s.morePage || ""}`);
      for (const md of s.modes || []) { console.log("     mode:", shape({ ...md, tracks: undefined }), `tracks ${md.tracks?.length ?? "-"}`, md.tracks ? `(${stat(md.tracks)})` : ""); (md.tracks || []).forEach((t, i) => checkTrack(t, `home.mode.tracks[${i}]`)); }
      (s.tracks || []).forEach((t, i) => checkTrack(t, `home.tracks[${i}]`));
      (s.albums || []).forEach((a, i) => checkAlbum(a, `home.albums[${i}]`, { full: true }));
      (s.playlists || []).forEach((x, i) => checkPlaylist(x, `home.playlists[${i}]`));
    }
  }
  const st = await step("station(fm)", () => m.station({ id: "fm" }));
  if (st) { console.log("  ", `tracks ${st.tracks?.length}, more=${st.more}`, shape(st.tracks?.[0])); (st.tracks || []).forEach((t, i) => checkTrack(t, `station.tracks[${i}]`)); }
}

// 8. 播放地址（一首没版权的歌应该报 unavailable，一首免费歌三种音质）、歌词、评论
{
  // 周杰伦的歌网易云没有版权：stream 应该抛 code = "unavailable"
  let code = "";
  try { await m.stream({ id: "186016", quality: "high" }); } catch (e) { code = e.code || e.message; }
  console.log(`
■ stream(没版权的歌 186016) → ${code === "unavailable" ? "按预期报 unavailable" : "✗ 意外结果: " + code}`);
  if (code !== "unavailable") note("stream(186016)", "没版权的歌没有报 unavailable");
}
for (const [label, id] of [["免费歌 1973665667", "1973665667"]]) {
  for (const quality of ["standard", "high", "lossless"]) {
    const s = await step(`stream(${label}, ${quality})`, () => m.stream({ id, quality }));
    if (s) console.log("  ", shape({ ...s, url: undefined }), "| host:", new URL(s.url).host, "| type", s.type, "| quality", s.quality, "| bitRate", s.bitRate, "| size", s.size);
  }
}
{
  const l = await step("lyrics(186016)", () => m.lyrics({ id: "186016" }));
  if (l) console.log("  ", shape(l));
  const c = await step("comments(186016, hot)", () => m.comments({ id: "186016", sort: "hot", offset: 0 }));
  if (c) console.log("  ", `comments ${c.comments?.length}, total ${typeof c.total}, more=${c.more}`, shape(c.comments?.[0]));
  const s = await step("search(playlists) —— 看 mine/saved 标记", () => m.search({ query: "周杰伦", kind: "playlists" }));
  if (s) { console.log("  ", `playlists ${s.playlists?.length}`, shape(s.playlists?.[0])); (s.playlists || []).forEach((x, i) => checkPlaylist(x, `search.playlists[${i}]`)); }
}

console.log(`\n==== 字段检查发现 ${problems.length} 处 ====`);
const grouped = new Map();
for (const p of problems) { const k = p.replace(/\[\d+\]/g, "[i]").replace(/id \d+/g, "id N").replace(/\(-?\d+(\.\d+)?,/g, "(n,"); grouped.set(k, (grouped.get(k) || 0) + 1); }
for (const [k, n] of grouped) console.log(` ${n}×  ${k}`);
