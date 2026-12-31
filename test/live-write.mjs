// 用应用里已登录的状态，实测「会改动账号」的操作。每一步做完立刻撤销，最后比对账号状态
// 和测试前是否完全一样：
//
//   红心一首歌 → 取消红心
//   收藏一张专辑 → 取消收藏
//   关注一位歌手 → 取消关注
//   新建歌单 → 加一首歌 → 删掉这首歌 → 改名 → 删除歌单
//
// 测试用的歌、专辑、歌手都从公开的热歌榜里挑，而且只挑原本「没红心 / 没收藏 / 没关注」的，
// 所以撤销之后不留痕迹。删除歌单前会再确认一次它就是刚建的那个测试歌单。
//
// 不测：发评论、评论点赞、收藏别人的歌单（对方会收到通知）、FM 不喜欢、听歌打卡（撤销不了）。
//
// - 登录状态从应用的插件数据目录读进内存（只读，不写回、不打印）。
// - 输出只有步骤结果和公开内容的 id，不输出你的歌单名、昵称等。
//
// 用法：node test/live-write.mjs --yes [--only=like,album,artist,playlist] [插件目录]
//       不带 --yes 不会运行；--only 只跑其中几组。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
if (!args.includes("--yes")) {
  console.error("这个脚本会在你的网易云账号上做写操作（做完会撤销）。确认要运行请加 --yes。");
  process.exit(2);
}
const only = (args.find((a) => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean);
const runs = (group) => !only.length || only.includes(group);
const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(args.find((a) => !a.startsWith("--")) || path.join(here, ".."));
const storageFile =
  process.env.NCM_STORAGE || path.join(process.env.APPDATA || "", "YesPlayMusic", "plugin-data", "netease", "storage.json");

let mem;
try {
  mem = JSON.parse(fs.readFileSync(storageFile, "utf8"));
} catch (e) {
  console.error("读不到登录状态文件：", e.code || e.message);
  process.exit(2);
}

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

const pluginUrl = pathToFileURL(path.join(pluginDir, "index.js")).href;
const m = await import(pluginUrl); // 做写操作的那份
// 每次核对都用一份全新的模块（没有任何内存缓存），读到的才是服务器上真实的状态，
// 也就是应用重新加载插件后会看到的样子。
let n = 0;
const fresh = () => import(`${pluginUrl}?fresh=${++n}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? "  — " + detail : ""}`);
}
// 写完之后服务器可能要一两秒才反映出来：最多等 8 次、每次 1.5 秒，直到 check() 为真。
async function eventually(check) {
  for (let i = 0; i < 8; i++) {
    try {
      if (await check()) return true;
    } catch {}
    await sleep(1500);
  }
  return false;
}
async function attempt(name, fn) {
  try {
    await fn();
    return true;
  } catch (e) {
    record(name, false, `抛错 ${e.code || ""} ${e.message}`);
    return false;
  }
}

async function allLikedIds(mod) {
  const ids = [];
  for (let i = 0; i < 400; i++) {
    const r = await mod.liked({ offset: ids.length });
    ids.push(...r.tracks.map((t) => t.id));
    if (!r.more || !r.tracks.length) break;
  }
  return ids;
}
async function allSavedAlbumIds(mod) {
  const ids = [];
  for (let i = 0; i < 400; i++) {
    const r = await mod.savedAlbums({ offset: ids.length });
    if (!r.length) break;
    ids.push(...r.map((a) => a.id));
  }
  return ids;
}
const sameSet = (a, b) => a.length === b.length && new Set([...a, ...b]).size === a.length;

// ── 0. 登录和测试前的状态 ──
const acct = await m.account();
if (!acct) {
  console.error("没有登录，结束。");
  process.exit(1);
}
console.log("■ 测试前的状态");
const before = {
  liked: await allLikedIds(m),
  albums: await allSavedAlbumIds(m),
  playlists: (await m.playlists()).map((p) => p.id),
};
console.log(`  喜欢的歌 ${before.liked.length} 首，收藏的专辑 ${before.albums.length} 张，歌单 ${before.playlists.length} 个`);

// ── 1. 挑测试目标：热歌榜里原本没红心 / 没收藏 / 没关注的 ──
const chart = await m.playlist({ id: "3778678" });
const likedSet = new Set(before.liked), albumSet = new Set(before.albums);
const candidates = chart.tracks.filter((t) => !t.unavailable && !likedSet.has(t.id) && t.album.id && !albumSet.has(t.album.id) && t.artists[0]?.id);
let target = null;
for (const t of candidates.slice(0, 15)) {
  const a = await (await fresh()).artist({ id: t.artists[0].id });
  const al = await (await fresh()).album({ id: t.album.id });
  if (a.artist.following === false && al.album.saved === false) {
    target = { song: t.id, album: t.album.id, artist: t.artists[0].id };
    break;
  }
}
if (!target) {
  console.error("热歌榜里没找到合适的测试目标（都已经红心 / 收藏 / 关注了？），结束。什么都没改。");
  process.exit(1);
}
console.log(`■ 测试目标（都来自公开的热歌榜）：歌 ${target.song}，专辑 ${target.album}，歌手 ${target.artist}`);

// ── 2. 红心 → 取消 ──
if (runs("like")) {
console.log("■ 红心 / 取消红心");
try {
  if (await attempt("like(on)", () => m.like({ id: target.song, on: true }))) {
    record("红心后，服务器上的红心列表里有这首歌", await eventually(async () => (await (await fresh()).isLiked({ ids: [target.song] }))[target.song] === true));
    record("红心后，「喜欢的音乐」列表里有这首歌", await eventually(async () => (await allLikedIds(await fresh())).includes(target.song)));
  }
} finally {
  if (await attempt("like(off)", () => m.like({ id: target.song, on: false }))) {
    record("取消后，服务器上的红心列表里没有这首歌", await eventually(async () => (await (await fresh()).isLiked({ ids: [target.song] }))[target.song] === false));
  }
}

}

// ── 3. 收藏专辑 → 取消 ──
if (runs("album")) {
console.log("■ 收藏专辑 / 取消收藏");
try {
  if (await attempt("saveAlbum(on)", () => m.saveAlbum({ id: target.album, on: true }))) {
    record("收藏后，收藏的专辑列表里有它", await eventually(async () => (await allSavedAlbumIds(await fresh())).includes(target.album)));
    record("收藏后，专辑页显示已收藏", await eventually(async () => (await (await fresh()).album({ id: target.album })).album.saved === true));
  }
} finally {
  if (await attempt("saveAlbum(off)", () => m.saveAlbum({ id: target.album, on: false }))) {
    record("取消后，收藏的专辑列表里没有它", await eventually(async () => !(await allSavedAlbumIds(await fresh())).includes(target.album)));
    record("取消后，专辑页显示未收藏", await eventually(async () => (await (await fresh()).album({ id: target.album })).album.saved === false));
  }
}

}

// ── 4. 关注歌手 → 取消 ──
if (runs("artist")) {
console.log("■ 关注歌手 / 取消关注");
try {
  if (await attempt("followArtist(on)", () => m.followArtist({ id: target.artist, on: true }))) {
    record("关注后，歌手页显示已关注", await eventually(async () => (await (await fresh()).artist({ id: target.artist })).artist.following === true));
  }
} finally {
  if (await attempt("followArtist(off)", () => m.followArtist({ id: target.artist, on: false }))) {
    record("取消后，歌手页显示未关注", await eventually(async () => (await (await fresh()).artist({ id: target.artist })).artist.following === false));
  }
}

}

// ── 5. 歌单：新建 → 加歌 → 删歌 → 改名 → 删除 ──
if (runs("playlist")) {
console.log("■ 歌单：新建 / 加歌 / 删歌 / 改名 / 删除");
// 网易云限制歌单标题的长度（中文算两个字符），太长会报「标题字数异常」，所以用短名字。
const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, "");
const PREFIX = "YPM测试 ";
const NAME = `${PREFIX}${stamp}`;
const RENAMED = `${PREFIX}${stamp} 改名`;
let created = null;
try {
  await attempt("createPlaylist", async () => {
    created = await m.createPlaylist({ name: NAME });
  });
  if (created) {
    record("createPlaylist 返回了新歌单（有 id，mine = true）", !!created.id && created.mine === true && created.name === NAME);
    record("新歌单出现在歌单列表里，且可以编辑（mine、非 fixed）", await eventually(async () => {
      const p = (await (await fresh()).playlists()).find((x) => x.id === created.id);
      return !!p && p.mine === true && p.fixed === false;
    }));
    if (await attempt("addToPlaylist", () => m.addToPlaylist({ id: created.id, trackIds: [target.song] }))) {
      record("加歌后，歌单里有这首歌", await eventually(async () => {
        const p = await (await fresh()).playlist({ id: created.id });
        return p.tracks.length === 1 && p.tracks[0].id === target.song;
      }));
    }
    if (await attempt("removeFromPlaylist", () => m.removeFromPlaylist({ id: created.id, trackIds: [target.song] }))) {
      record("删歌后，歌单是空的", await eventually(async () => (await (await fresh()).playlist({ id: created.id })).tracks.length === 0));
    }
    if (await attempt("renamePlaylist", () => m.renamePlaylist({ id: created.id, name: RENAMED }))) {
      record("改名后，歌单页是新名字", await eventually(async () => (await (await fresh()).playlist({ id: created.id })).name === RENAMED));
    }
  }
} finally {
  if (created?.id) {
    // 删除前再确认一次：这个 id 不在测试前的歌单里，名字是测试歌单的名字，是自己建的，里面最多一首歌。
    let safe = false;
    try {
      const p = await (await fresh()).playlist({ id: created.id });
      safe = !before.playlists.includes(created.id) && p.name.startsWith(PREFIX) && p.mine === true && p.fixed === false && p.tracks.length <= 1;
    } catch {}
    if (!safe) {
      record("删除前的安全确认", false, `没通过，测试歌单 ${created.id} 没有删，请手动删除`);
    } else if (await attempt("deletePlaylist", () => m.deletePlaylist({ id: created.id }))) {
      record("删除后，歌单列表里没有它", await eventually(async () => !(await (await fresh()).playlists()).some((x) => x.id === created.id)));
    }
  }
}

}

// ── 6. 账号状态和测试前一样吗 ──
console.log("■ 测试后的状态");
await sleep(1500);
const f = await fresh();
const after = { liked: await allLikedIds(f), albums: await allSavedAlbumIds(f), playlists: (await f.playlists()).map((p) => p.id) };
console.log(`  喜欢的歌 ${after.liked.length} 首，收藏的专辑 ${after.albums.length} 张，歌单 ${after.playlists.length} 个`);
record("喜欢的歌和测试前完全一样", sameSet(before.liked, after.liked));
record("收藏的专辑和测试前完全一样", sameSet(before.albums, after.albums));
record("歌单列表和测试前完全一样", sameSet(before.playlists, after.playlists));
record("测试歌手没有留下关注", (await (await fresh()).artist({ id: target.artist })).artist.following === false);

const failed = results.filter((r) => !r.ok);
console.log(`\n==== ${results.length - failed.length} 项通过，${failed.length} 项没通过 ====`);
for (const r of failed) console.log(`  ✗ ${r.name}`);
process.exit(failed.length ? 1 : 0);
