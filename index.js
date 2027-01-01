// 网易云音乐 for YesPlayMusic 3.x
//
// 本插件由 Claude Code（Anthropic 的 AI 编程助手）生成。非官方，与网易公司无关。
//
// 所有请求走网易云 PC 客户端用的 eapi 接口：参数按
// AES-128-ECB(key="e82ckenh8dichen8") 加密，签名用 md5——这两样 host.crypto 都提供，
// 不需要在 QuickJS 里自己实现 RSA / AES-CBC。
//
// 登录：扫码（host.signInPrompt 显示二维码），或者在插件设置里粘贴 Cookie（MUSIC_U）。

const t = host.t;
const EAPI_KEY = "e82ckenh8dichen8";
const BASE = "https://interface.music.163.com";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/3.1.17.204416";
const APPVER = "3.1.17.204416";
// 与 APPVER 对应的固定构建时间戳（贴近真实 PC 客户端指纹，避免每次请求随当前时间漂移）。
const BUILDVER = "1732524312";
const PAGE = 50;
const LIKED_PAGE = 500;
const TIMEOUT = 20000;
const RETRY_DELAY = 300;
const COMMENT_CURSOR_LIMIT = 200;
const ANON_TTL = 24 * 3600 * 1000;
const ANON_RETRY_DELAY = 5 * 60 * 1000;
const TOKEN_REFRESH_INTERVAL = 7 * 24 * 3600 * 1000;
const LYRICS_CACHE_VERSION = "yrc-v4";
const REAL_IP_PREFIXES = ["116.25", "218.17", "113.88", "121.14", "119.137", "58.60", "124.127", "223.73", "116.228", "180.168"];
let sessionRealIp = "";

function isValidIpv4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || "").trim());
  if (!m) return false;
  return [1, 2, 3, 4].every((i) => {
    const n = Number(m[i]);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function resolveRealIp() {
  if (String(host.setting("useRealIp") || "") !== "true") return null;
  const custom = String(host.setting("realIp") || "").trim();
  if (custom && isValidIpv4(custom)) return custom;
  if (!sessionRealIp) {
    const prefix = REAL_IP_PREFIXES[Math.floor(Math.random() * REAL_IP_PREFIXES.length)];
    const c = 1 + Math.floor(Math.random() * 254);
    const d = 1 + Math.floor(Math.random() * 254);
    sessionRealIp = `${prefix}.${c}.${d}`;
  }
  return sessionRealIp;
}

function ensureLyricsCacheFresh() {
  if (host.storage.get("lyricsCacheVersion") === LYRICS_CACHE_VERSION) return;
  try {
    host.cache?.invalidate?.("lyrics");
  } catch {}
  host.storage.set("lyricsCacheVersion", LYRICS_CACHE_VERSION);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

const needSignIn = () => fail("signIn", t("Please sign in to NetEase Cloud Music first"));

// ── Cookie / 设备 ──

function parseCookie(str) {
  const out = {};
  for (const part of String(str || "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

// 整段 Cookie（key=value; ...）或用户直接粘贴的裸 MUSIC_U 值。
function parseCookieInput(str) {
  const raw = String(str || "").trim();
  if (!raw) return {};
  // 裸 token 可能以 Base64 的 "=" 填充结尾（如 abc==）；只有等号后还有非 "=" 内容时才算 key=value。
  return /^[^=;\s]+=(?!=)/.test(raw) ? parseCookie(raw) : { MUSIC_U: raw };
}

// 扫码登录拿到的 Cookie。
function savedCookie() {
  const c = host.storage.get("cookie");
  return c && typeof c === "object" ? c : {};
}

// 设置里手填的 Cookie；只填了 MUSIC_U 的值也行。
function manualCookie() {
  const manual = String(host.setting("cookie") || "").trim();
  if (!manual) return null;
  const c = parseCookieInput(manual);
  return c.MUSIC_U ? c : null;
}

// 手填的 Cookie 插件删不掉，退出登录时只能记下「这一份不用了」。
function manualIgnored(c) {
  return host.storage.get("ignoreCookie") === host.crypto.md5(c.MUSIC_U);
}

// 当前用哪份登录状态：设置里手填的优先。
function activeCookie() {
  const c = manualCookie();
  if (c && !manualIgnored(c)) return { cookie: c, manual: true, temporary: true };
  return { cookie: savedCookie(), manual: false };
}

function userCookie() {
  return activeCookie().cookie;
}

const DEVICE_ID_HEX = "0123456789ABCDEF";
// 已知安全的兜底 ID（52 位十六进制，内部 md5 Base64 为 "XkjHsj9vyWq5Q47Buv2Ucg=="，不含 + 与 /）。
// 只有连续 32 次随机都没命中安全 ID（概率 < 2^-32）才会用到。
const FALLBACK_SAFE_DEVICE_ID = "0123456789ABCDEF".repeat(3) + "0123";

function newDeviceId() {
  let id = "";
  for (let i = 0; i < 52; i++) id += DEVICE_ID_HEX[Math.floor(Math.random() * 16)];
  return id;
}

// 新设备优先挑一个匿名注册可用的安全 ID（内部 Base64 不含 + 或 /），随机几次即可命中。
function newSafeDeviceId() {
  for (let i = 0; i < 32; i++) {
    const id = newDeviceId();
    if (isSafeAnonDeviceId(id)) return id;
  }
  return FALLBACK_SAFE_DEVICE_ID;
}

function deviceId() {
  let id = host.storage.get("deviceId");
  if (!id) {
    id = newSafeDeviceId();
    host.storage.set("deviceId", id);
  }
  return id;
}

// 只读路径：不落盘，供连接检测使用。
function peekDeviceId() {
  const saved = host.storage.get("deviceId");
  return saved || newSafeDeviceId();
}

function loggedIn() {
  return !!userCookie().MUSIC_U;
}

function encodeCookie(obj) {
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => [
      // 键名和值只去掉会破坏 Cookie 头或导致 Header 注入的字符，保留 %、=、+、/ 等原始值。
      String(k).replace(/[\u0000-\u001f\u007f;\s=]/g, ""),
      String(v).replace(/[\u0000-\u001f\u007f;]/g, ""),
    ])
    .filter(([k, v]) => k && v !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

// ── eapi ──

function eapiParams(path, data) {
  const text = JSON.stringify(data);
  const digest = host.crypto.md5(`nobody${path}use${text}md5forencrypt`);
  const msg = `${path}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  return host.crypto.aesEcbEncrypt(EAPI_KEY, msg).toUpperCase();
}

function bytesToBase64(bytes) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)] + (i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)] : "=") + (i + 2 < bytes.length ? alphabet[c & 63] : "=");
  }
  return out;
}

function asciiBytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 255);
  return bytes;
}

// 匿名用户名内嵌的 md5(xored) 原始 16 字节的 Base64（24 字符，末尾带 ==）。
// 网易云 /api/register/anonimous 只接受其中不含 "+" 与 "/" 的设备 ID，否则必定返回 {"code":400}。
function anonInnerBase64(device) {
  const key = "3go8&$8*3*3h0k(2)2";
  let xored = "";
  for (let i = 0; i < device.length; i++) xored += String.fromCharCode(device.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  const hex = String(host.crypto.md5(xored));
  const raw = [];
  for (let i = 0; i + 1 < hex.length; i += 2) raw.push(parseInt(hex.slice(i, i + 2), 16));
  return bytesToBase64(raw);
}

function isSafeAnonDeviceId(device) {
  return typeof device === "string" && device.length > 0 && !/[+/]/.test(anonInnerBase64(device));
}

// 网易云匿名凭据的用户名算法（与官方客户端 / NeteaseCloudMusicApi 一致）。
function anonUsername(device) {
  return bytesToBase64(asciiBytes(`${device} ${anonInnerBase64(device)}`));
}

function anonCredentials(json, res) {
  const out = {};
  const put = (src) => {
    if (typeof src === "string") src = parseCookie(src);
    if (Array.isArray(src)) {
      for (const item of src) put(item);
      return;
    }
    if (!src || typeof src !== "object") return;
    if (typeof src.name === "string" && src.value !== undefined && src.value !== null) {
      if (String(src.value) !== "") out[src.name] = String(src.value);
      return;
    }
    for (const [k, v] of Object.entries(src)) {
      if ((typeof v === "string" || typeof v === "number") && String(v) !== "") out[k] = String(v);
    }
  };
  put(cookiesFrom(res));
  put(json?.cookie);
  put(json?.cookies);
  put(json?.data?.cookie);
  put(json?.data?.cookies);
  put(json?.anonCookie);
  if (json && typeof json === "object") {
    for (const k of ["MUSIC_A", "MUSIC_A_T", "MUSIC_R_T", "__csrf", "NMTID"]) {
      if (json[k] !== undefined && json[k] !== null && String(json[k]) !== "") out[k] = String(json[k]);
    }
  }
  return out;
}

function cachedAnonCookie() {
  const saved = host.storage.get("anonCookie");
  if (!saved || typeof saved !== "object" || !saved.cookie || typeof saved.cookie !== "object") return null;
  const at = Number(saved.at);
  const now = Date.now();
  if (!Number.isFinite(at) || now - at < 0 || now - at >= ANON_TTL) return null;
  return String(saved.cookie.MUSIC_A || "") ? saved.cookie : null;
}

let anonInFlight = null;
let anonFailedAt = 0;

// 匿名注册专用设备 ID：优先复用已持久化的 deviceId（登录与游客共用的设备指纹，无论安全与否都不覆盖）；
// 只有它会让内部 Base64 含 + 或 /（历史上约一半设备踩中，注册必返 400）时，
// 才改在独立键 anonDeviceId 中读取或生成一个安全的 52 位十六进制 ID。
function anonDeviceForRegister() {
  const dev = deviceId();
  if (isSafeAnonDeviceId(dev)) return dev;
  const saved = host.storage.get("anonDeviceId");
  if (typeof saved === "string" && /^[0-9A-F]{52}$/.test(saved) && isSafeAnonDeviceId(saved)) return saved;
  const id = newSafeDeviceId();
  host.storage.set("anonDeviceId", id);
  return id;
}

// 普通业务请求未登录时按需取一份匿名凭据。失败静默降级，5 分钟内不重复尝试。
function ensureAnonCookie() {
  const cached = cachedAnonCookie();
  if (cached) return Promise.resolve(cached);
  if (anonInFlight) return anonInFlight;
  if (anonFailedAt && Date.now() - anonFailedAt < ANON_RETRY_DELAY) return Promise.resolve(null);
  anonInFlight = (async () => {
    try {
      // username 与 header.deviceId 必须使用同一个安全 ID，否则注册也可能被拒。
      const device = anonDeviceForRegister();
      const payload = await api(
        "/api/register/anonimous",
        { username: anonUsername(device) },
        { raw: true, guest: false, persist: false, deviceIdOverride: device }
      );
      const json = payload?.json || {};
      if (json.code !== undefined && Number(json.code) !== 200) {
        anonFailedAt = Date.now();
        return null;
      }
      const credentials = anonCredentials(json, payload?.res);
      if (!credentials.MUSIC_A) {
        anonFailedAt = Date.now();
        return null;
      }
      host.storage.set("anonCookie", { cookie: credentials, at: Date.now() });
      anonFailedAt = 0;
      return credentials;
    } catch {
      anonFailedAt = Date.now();
      return null;
    } finally {
      anonInFlight = null;
    }
  })();
  return anonInFlight;
}

// path 形如 "/api/cloudsearch/pc"；请求实际发到 /eapi/...
// raw: true 时不看返回码，把 { json, res } 原样交给调用方。
async function api(path, data = {}, { raw = false, cookie: cookieOverride = null, guest = true, persist = true, deviceIdOverride = "" } = {}) {
  const active = cookieOverride ? { cookie: typeof cookieOverride === "object" ? cookieOverride : parseCookie(cookieOverride), temporary: true } : activeCookie();
  const uc = active.cookie || {};
  let anon = null;
  if (persist && guest && !cookieOverride && path !== "/api/register/anonimous" && !uc.MUSIC_U) {
    anon = await ensureAnonCookie();
  }
  const requestCookie = anon ? { ...uc, ...anon, MUSIC_U: "" } : uc;
  const header = {
    os: "pc",
    appver: APPVER,
    osver: "Microsoft-Windows-10-Professional-build-19045-64bit",
    deviceId: deviceIdOverride || (persist ? deviceId() : peekDeviceId()),
    channel: "netease",
    versioncode: "140",
    buildver: BUILDVER,
    resolution: "1920x1080",
    requestId: `${Date.now()}_${String(Math.floor(Math.random() * 1000)).padStart(4, "0")}`,
    __csrf: requestCookie.__csrf || "",
    MUSIC_U: requestCookie.MUSIC_U || "",
  };
  const body = new URLSearchParams({ params: eapiParams(path, { ...data, header, e_r: false }) });
  const headers = {
    "User-Agent": UA,
    Referer: "https://music.163.com/",
    Cookie: encodeCookie({ ...requestCookie, ...header, NMTID: requestCookie.NMTID || "" }),
    "Content-Type": "application/x-www-form-urlencoded",
  };
  // 登录/扫码接口保持直连不注入伪装 IP，避免触发鉴权风控。
  if (!path.startsWith("/api/login/")) {
    const fakeIp = resolveRealIp();
    if (fakeIp) {
      headers["X-Real-IP"] = fakeIp;
      headers["X-Forwarded-For"] = fakeIp;
    }
  }
  let res, text;
  try {
    res = await fetch(BASE + path.replace(/^\/api\//, "/eapi/"), {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(TIMEOUT),
    });
    // 只把响应中刷新的 Cookie 合并回扫码 Cookie 槽位；手填 Cookie 正在生效时不能覆盖扫码槽位。
    if (persist && !active.temporary && !anon && uc.MUSIC_U) {
      try {
        mergeSavedCookies(res);
      } catch {}
    }
    text = await res.text();
  } catch (e) {
    const err = new Error(`${t("Can't reach NetEase Cloud Music")}: ${e?.message || e}`);
    const name = e?.name || "";
    const code = e?.code;
    const timedOut =
      name === "AbortError" ||
      name === "TimeoutError" ||
      code === "ABORT_ERR" ||
      code === "ETIMEDOUT" ||
      code === "timeout" ||
      code === "aborted" ||
      code === 23 ||
      /timed?\s*out|timeout|aborted/i.test(String(e?.message || ""));
    if (timedOut) {
      err.name = name === "AbortError" ? "AbortError" : "TimeoutError";
      err.code = "timeout";
      err.retryable = false;
    } else {
      // fetch 抛出的 TypeError（连接重置、DNS 抖动等）属于瞬时网络错误，可以退避重试一次。
      err.code = "network";
      err.retryable = true;
    }
    throw err;
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    const err = new Error(`${path}: HTTP ${res.status}`);
    err.httpStatus = res.status;
    err.retryable = res.status >= 500 && res.status <= 599;
    throw err;
  }
  if (!json || typeof json !== "object") {
    const err = new Error(`${path}: HTTP ${res.status}`);
    err.httpStatus = res.status;
    err.retryable = res.status >= 500 && res.status <= 599;
    throw err;
  }
  if (res.status >= 500 && res.status <= 599) {
    const err = new Error(json.message || json.msg || `${path}: HTTP ${res.status}`);
    err.httpStatus = res.status;
    if (json.code !== undefined) err.apiCode = Number(json.code);
    err.retryable = true;
    throw err;
  }
  if (raw) return { json, res };
  const code = Number(json.code);
  if (code === 301 || code === 302) throw needSignIn();
  if (code && code !== 200) {
    const err = new Error(json.message || json.msg || `${path}: ${code}`);
    err.apiCode = code;
    err.httpStatus = res.status;
    err.retryable = code === -601 || (res.status >= 500 && res.status <= 599);
    throw err;
  }
  return json;
}

// 只对瞬时网络错误、网易云 -601 和 HTTP 5xx 退避重试一次。
const NETWORK_CODES = new Set([
  "network",
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "UND_ERR_SOCKET",
]);

function isRetryableError(e) {
  if (!e) return false;
  // 登录失效、主动中止和超时绝不重试。
  if (e.code === "signIn") return false;
  const name = e.name || "";
  const code = e.code;
  const msg = String(e.message || "");
  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    code === "ABORT_ERR" ||
    code === "ETIMEDOUT" ||
    code === "timeout" ||
    code === "aborted" ||
    code === 23 ||
    /timed?\s*out|timeout|aborted|AbortError|TimeoutError/i.test(msg)
  ) {
    return false;
  }
  if (e.retryable === true) return true;
  if (e.retryable === false) return false;
  if (code === -601 || code === "-601") return true;
  const status = Number(e.httpStatus ?? e.status);
  if (Number.isFinite(status) && status >= 500 && status <= 599) return true;
  if (e.apiCode !== undefined && e.apiCode !== null) return Number(e.apiCode) === -601;
  if (Number.isFinite(status) && status > 0) return false;
  if (NETWORK_CODES.has(code)) return true;
  // 除宿主 fetch 的 TypeError("fetch failed") 外，也兼容直接抛出普通 Error 的网络层封装。
  if ((name === "TypeError" || name === "Error") && /fetch|network|load failed|connection|socket/i.test(msg)) return true;
  return false;
}

async function twice(f) {
  try {
    return await f();
  } catch (e) {
    if (!isRetryableError(e)) throw e;
    await wait(RETRY_DELAY);
    return await f();
  }
}

function cookiesFrom(res) {
  const out = {};
  let lines = [];
  try {
    const h = res?.headers;
    if (h && typeof h.getSetCookie === "function") lines = h.getSetCookie() || [];
    else if (h && typeof h.get === "function") {
      const raw = h.get("set-cookie") || "";
      if (raw) lines = raw.split(/,(?=\s*[A-Za-z0-9_-]+=)/);
    }
  } catch {
    lines = [];
  }
  for (const line of lines) {
    if (typeof line !== "string") continue;
    const first = line.split(";")[0];
    const i = first.indexOf("=");
    const k = i > 0 ? first.slice(0, i).trim() : "";
    const v = i > 0 ? first.slice(i + 1).trim() : "";
    if (k && v) out[k] = v;
  }
  return out;
}

function mergeSavedCookies(res) {
  const fresh = cookiesFrom(res);
  if (!Object.keys(fresh).length) return;
  host.storage.set("cookie", { ...savedCookie(), ...fresh });
}

// ── 数据转换 ──

// 网易云用 id 0 表示「没有这个歌手 / 专辑」（用户上传、没收录的歌）。应用拿到非空 id 就会
// 给它做链接，所以这种情况返回空串。
const idOf = (v) => (v && v !== "0" ? String(v) : "");

const DEFAULT_PICS = ["18686200114669622", "5639395138885805"]; // 网易云给没有头像的歌手用的占位图

function img(url, size = 512) {
  if (!url) return undefined;
  url = String(url);
  if (DEFAULT_PICS.some((x) => url.includes(x))) return undefined;
  url = url.replace(/^http:/, "https:");
  return `${url}${url.includes("?") ? "&" : "?"}param=${size}y${size}`;
}

// 同一张封面附上小/中/大三档，供宿主按绘制尺寸选择；无效或占位图返回 undefined。
function imagesOf(url) {
  if (!url) return undefined;
  const raw = String(url);
  if (DEFAULT_PICS.some((x) => raw.includes(x))) return undefined;
  const small = img(raw, 256);
  if (!small) return undefined;
  return { small, medium: img(raw, 512), large: img(raw, 1024) };
}

// 按顺序找到第一张有效图片，保持原有 imageUrl 的兜底顺序。
function firstImages(...urls) {
  for (const u of urls) {
    const images = imagesOf(u);
    if (images) return { imageUrl: img(u), images };
  }
  return { imageUrl: undefined, images: undefined };
}

// 网易云的日期是北京时间零点的毫秒时间戳，按 UTC+8 取年月日（直接取 UTC 会早一天）。
function dateOf(ms) {
  if (typeof ms !== "number" || !ms) return undefined;
  const d = new Date(ms + 8 * 3600 * 1000);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

const timeOf = (ms) => (typeof ms === "number" && ms > 0 ? new Date(ms).toISOString() : undefined);

function artistOf(a) {
  const pic = firstImages(a.img1v1Url, a.picUrl, a.avatar, a.cover);
  return {
    id: idOf(a.id),
    name: a.name || "",
    imageUrl: pic.imageUrl,
    images: pic.images,
    following: typeof a.followed === "boolean" ? a.followed : undefined,
  };
}

const artistsOf = (list) => (list || []).filter((a) => a && (a.name || a.id)).map(artistOf);

// 应用按 kind 把歌手页的唱片分成「专辑」和「单曲与 EP」。网易云把单曲和 EP 都标成
// "EP/Single"，这里按曲目数分开。
function albumKind(a) {
  const type = String(a.type || "").toLowerCase();
  if (type === "single") return "single";
  if (type === "ep") return "ep";
  if (type.includes("single") || type.includes("ep")) return (a.size || 0) > 3 ? "ep" : "single";
  if (type.includes("精选") || type.includes("合集")) return "compilation";
  return "album";
}

// 网易云 64 位 mark 字段中的 Explicit（脏标）位为 2^20 = 1048576；用除法取位避免 JS 32 位按位运算溢出。
function isExplicitMark(mark) {
  const n = Number(mark);
  return Number.isFinite(n) && n > 0 && Math.floor(n / 1048576) % 2 === 1;
}

// 仅用于 stream() 判断是否误下发 VIP 试听/口播片段（不用于 playEnded 听歌上报）。
const TRACK_DURATION_LIMIT = 10000;
const trackDurations = new Map();

function rememberTrackDuration(id, durationMs) {
  const ms = Number(durationMs);
  if (!id || !Number.isFinite(ms) || ms <= 0) return;
  const key = String(id);
  trackDurations.delete(key);
  trackDurations.set(key, ms);
  while (trackDurations.size > TRACK_DURATION_LIMIT) {
    trackDurations.delete(trackDurations.keys().next().value);
  }
}

function albumOf(a) {
  const artists = a.artists && a.artists.length ? a.artists : a.artist ? [a.artist] : [];
  const cover = a.picUrl || a.blurPicUrl;
  return {
    id: idOf(a.id),
    name: a.name || "",
    imageUrl: img(cover),
    images: imagesOf(cover),
    artists: artistsOf(artists),
    released: dateOf(a.publishTime),
    kind: albumKind(a),
    trackCount: a.size || undefined,
    copyright: a.company ? `℗ ${a.company}` : undefined,
    contentRating: isExplicitMark(a.mark) ? "explicit" : undefined,
    saved: typeof a.isSub === "boolean" ? a.isSub : undefined,
  };
}

// song 可以是 song/detail 的（ar/al/dt）或老接口的（artists/album/duration）。
function trackOf(s, privilege) {
  if (!s || (s.id === undefined || s.id === null || s.id === "") && (s.songId === undefined || s.songId === null || s.songId === "")) return null;
  const p = privilege || s.privilege;
  const pc = s.pc || null; // 云盘里的歌：歌名、歌手、专辑在 pc 里
  let artists = [];
  for (const src of [s.ar, s.artists, s.artist]) {
    if (!src) continue;
    if (typeof src === "string") artists.push({ id: "", name: src });
    else if (Array.isArray(src) && src.length) {
      if (typeof src[0] === "string") for (const name of src) artists.push({ id: "", name });
      else artists = artistsOf(src);
    }
    if (artists.length) break;
  }
  if (!artists.length && s.artist && typeof s.artist === "object" && !Array.isArray(s.artist)) artists = [{ id: "", name: String(s.artist.name || "") }];
  if (!artists.length && pc?.ar) artists = [{ id: "", name: String(pc.ar) }];
  const rawAl = s.al || s.album || {};
  const al = typeof rawAl === "string" ? { name: rawAl } : rawAl;
  const duration = s.dt ?? s.duration ?? s.songDuration ?? undefined;
  const id = String(s.id ?? s.songId);
  rememberTrackDuration(id, duration);
  const cover = al.picUrl || al.blurPicUrl;
  let name = String(s.name || s.songName || pc?.sn || s.fileName || pc?.fn || "");
  if (String(host.setting("showTrackAlias") || "") === "true" && name) {
    const aliases = [
      ...(Array.isArray(s.tns) ? s.tns : []),
      ...(Array.isArray(s.alia) ? s.alia : []),
    ]
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    const alias = aliases[0];
    if (alias && !name.toLowerCase().includes(alias.toLowerCase())) {
      name = `${name} (${alias})`;
    }
  }
  return {
    id,
    name,
    artists,
    album: { id: idOf(al.id), name: al.name || s.albumName || pc?.alb || "", imageUrl: img(cover), images: imagesOf(cover) },
    duration,
    contentRating: isExplicitMark(s.mark) ? "explicit" : undefined,
    url: `https://music.163.com/song?id=${id}`,
    // st < 0：下架或没版权；pl === 0：这个账号放不了（VIP、数字专辑…），自己云盘里有的除外。
    unavailable: p ? p.st < 0 || (p.pl === 0 && !p.cs) : undefined,
  };
}

function tracksOf(songs, privileges) {
  const pm = new Map((privileges || []).map((p) => [String(p.id), p]));
  return (songs || []).map((s) => trackOf(s, s && pm.get(String(s.id)))).filter(Boolean);
}

// ── 账号状态 ──

let me = null; // { id, name, imageUrl, images }
let meToken = ""; // me 属于哪份登录状态（MUSIC_U）
let likedIds = null; // { uid, at, ids: string[] }，isLiked 用
let likedCache = null; // { uid, token, version, ids, at, tracks }，喜欢的歌的 ID 列表与已加载的详情
let likedBuild = null; // { uid, token, version, promise }
let accountVersion = 0; // 账号/写操作后自增，使旧的进行中 liked 构建失效
let savedAlbumIds = null; // { uid, ids: Set, complete }

function resetAccountState() {
  accountVersion++;
  likedIds = null;
  likedCache = null;
  likedBuild = null;
  savedAlbumIds = null;
}

function playlistOf(p) {
  const ownerId = String(p.creator?.userId ?? p.userId ?? "");
  const mine = !!me && ownerId === me.id;
  const cover = p.coverImgUrl || p.picUrl || p.coverUrl;
  const preview = (p.tracks || [])
    .filter((x) => x && x.first)
    .map((x) => ({ id: "", name: String(x.first), artists: x.second ? [{ id: "", name: String(x.second) }] : [] }));
  return {
    id: String(p.id),
    name: p.name || "",
    imageUrl: img(cover),
    images: imagesOf(cover),
    description: p.description || p.copywriter || undefined,
    owner: p.creator?.nickname || undefined,
    trackCount: p.trackCount || undefined,
    plays: p.playCount ?? p.playcount ?? undefined,
    mine,
    saved: !mine && p.subscribed === true,
    fixed: mine && p.specialType === 5, // 「我喜欢的音乐」
    // 只有真的映射出预览曲（官方榜的 first/second）才挂 tracks；普通歌单不返回空数组，避免宿主误判「已加载但为空」。
    tracks: preview.length > 0 ? preview : undefined,
  };
}

const playlistsOf = (list) => (list || []).filter((p) => p && p.id).map(playlistOf);

// 按 id 批量取歌曲详情，返回顺序和 ids 一致；查不到的（已删除的歌）不在结果里。
async function songDetails(ids) {
  const chunks = [];
  for (let i = 0; i < ids.length; i += 500) chunks.push(ids.slice(i, i + 500));
  const byId = new Map();
  let next = 0;
  async function worker() {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      const r = await twice(() => api("/api/v3/song/detail", { c: JSON.stringify(chunk.map((id) => ({ id: Number(id) }))) }));
      for (const tr of tracksOf(r.songs, r.privileges)) byId.set(tr.id, tr);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, chunks.length) }, worker));
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
}

// ── 账号 ──

export async function account() {
  ensureLyricsCacheFresh();
  // 设置里的 Cookie 被清空了：之前记下的「这一份不用了」也就作废，再粘贴同一份时能生效。
  if (!manualCookie() && host.storage.get("ignoreCookie")) host.storage.remove("ignoreCookie");
  const token = userCookie().MUSIC_U || "";
  if (!token) {
    me = null;
    meToken = "";
    return null;
  }
  const r = await api("/api/nuser/account/get");
  if (!r.profile) {
    me = null;
    meToken = "";
    return null;
  }
  const next = {
    id: String(r.profile.userId),
    name: r.profile.nickname || "",
    imageUrl: img(r.profile.avatarUrl, 200),
    images: imagesOf(r.profile.avatarUrl),
  };
  if (!me || me.id !== next.id) resetAccountState();
  me = next;
  // api() 可能已把响应里刷新的 MUSIC_U 合并回 storage.cookie；meToken 要跟随当前生效的 Cookie。
  meToken = userCookie().MUSIC_U || token;
  // 扫码登录态每隔 7 天静默续期一次（绝不动手动粘贴的浏览器 Cookie；首次无记录时先打时间戳避免刚登录就重复续期）。
  if (!activeCookie().manual) {
    const rawRefresh = host.storage.get("lastTokenRefreshAt");
    const lastRefresh = Number(rawRefresh);
    const now = Date.now();
    if (rawRefresh === undefined || rawRefresh === null || !Number.isFinite(lastRefresh)) {
      host.storage.set("lastTokenRefreshAt", now);
    } else if (now - lastRefresh >= TOKEN_REFRESH_INTERVAL) {
      host.storage.set("lastTokenRefreshAt", now);
      api("/api/login/token/refresh", {}, { raw: true })
        .then(() => {
          const refreshed = userCookie().MUSIC_U;
          if (refreshed && me && me.id === next.id) meToken = refreshed;
        })
        .catch(() => {});
    }
  }
  return me;
}

async function myId() {
  const token = userCookie().MUSIC_U || "";
  if (!token) throw needSignIn();
  if (!me || meToken !== token) await account();
  if (!me) throw needSignIn();
  return me.id;
}

// 每次登录一个编号。用户关掉登录窗口时应用不会通知插件，上一次的轮询还在跑；
// 再点登录时让它停下，免得两边轮流改窗口里的二维码。
let signInRun = 0;

export async function signIn() {
  const run = ++signInRun;
  const finished = (a) => {
    host.cache?.invalidate?.();
    return a;
  };
  // 设置里粘贴了 Cookie：先试它，能用就不用扫码。
  const manual = manualCookie();
  if (manual) {
    host.storage.remove("ignoreCookie");
    let a = null;
    try {
      a = await account();
    } catch (e) {
      if (e?.code !== "signIn") throw e;
    }
    if (a) return finished(a);
    host.storage.set("ignoreCookie", host.crypto.md5(manual.MUSIC_U)); // 这份 Cookie 失效了，改用扫码
    host.ui?.toast?.(t("The cookie you entered is invalid or expired; falling back to QR sign-in"));
  }

  const deadline = Date.now() + 9.5 * 60 * 1000; // 应用最多等 10 分钟
  let netErrors = 0; // 连续瞬时网络错误次数
  const isTransient = (e) => e?.retryable === true && e?.code !== "signIn";
  // 扫码轮询期间最多容忍连续 3 次瞬时网络错误，成功后计数归零。
  const call = async (fn) => {
    for (;;) {
      if (run !== signInRun) throw new Error(t("Sign-in cancelled"));
      try {
        const out = await fn();
        netErrors = 0;
        return out;
      } catch (e) {
        if (!isTransient(e)) throw e;
        netErrors++;
        if (netErrors > 3) throw e;
        await wait(1000);
      }
    }
  };
  while (Date.now() < deadline) {
    const k = await call(() => api("/api/login/qrcode/unikey", { type: 3 }));
    if (run !== signInRun) throw new Error(t("Sign-in cancelled"));
    const qr = `https://music.163.com/login?codekey=${k.unikey}`;
    host.signInPrompt({ qr, text: t("Scan with the NetEase Cloud Music app") });
    let lastStatus = 801; // 刚展示的就是「等待扫码」
    while (Date.now() < deadline) {
      await wait(2000);
      if (run !== signInRun) throw new Error(t("Sign-in cancelled"));
      const { json, res } = await call(() =>
        api("/api/login/qrcode/client/login", { key: k.unikey, type: 3 }, { raw: true })
      );
      const status = Number(json.code);
      if (status === 800) break; // 二维码过期，换一个
      if (status === 801) {
        if (lastStatus !== 801) {
          host.signInPrompt({ qr, text: t("Scan with the NetEase Cloud Music app") });
          lastStatus = 801;
        }
        continue;
      }
      if (status === 802) {
        // 停留在「已扫码待确认」时只在状态变化时刷新一次提示，不每 2 秒重复刷屏。
        if (lastStatus !== 802) {
          host.signInPrompt({ qr, text: t("Scanned — confirm on your phone") });
          lastStatus = 802;
        }
        continue;
      }
      if (status === 803) {
        const set = cookiesFrom(res);
        if (!set.MUSIC_U) throw new Error(t("Sign-in succeeded but no cookie was returned; paste your cookie in the settings instead"));
        host.storage.set("cookie", { ...savedCookie(), ...set });
        const a = await account();
        if (!a) throw new Error(t("Sign-in succeeded but no cookie was returned; paste your cookie in the settings instead"));
        return finished(a);
      }
      if (status === 8821) throw new Error(t("NetEase blocked QR sign-in (risk control). Paste your MUSIC_U cookie in the plugin settings instead"));
      throw new Error(json.message || `QR: ${status}`);
    }
  }
  throw new Error(t("Sign-in timed out"));
}

export async function signOut() {
  const manual = manualCookie();
  if (manual && !manualIgnored(manual)) {
    // 这份 Cookie 多半是从浏览器里复制的：只在本地停用，不去注销它，免得把浏览器里的登录一起踢掉。
    host.storage.set("ignoreCookie", host.crypto.md5(manual.MUSIC_U));
  } else if (savedCookie().MUSIC_U) {
    try {
      await api("/api/logout");
    } catch {}
  }
  host.storage.remove("cookie");
  host.storage.remove("lastTokenRefreshAt");
  me = null;
  meToken = "";
  resetAccountState();
  host.cache?.invalidate?.();
}

export async function profile() {
  const uid = await myId();
  const [r, lists, week, sub] = await Promise.all([
    api(`/api/v1/user/detail/${uid}`),
    rawPlaylists(uid),
    api("/api/v1/play/record", { uid, type: 1 }).catch(() => null), // 最近一周听得最多的
    api("/api/subcount").catch(() => null),
  ]);
  const p = r.profile || {};
  const mine = playlistsOf(lists).filter((x) => x.mine);
  const weekData = week?.weekData || [];
  const top = weekData
    .slice(0, 20)
    .map((x) => {
      const tr = trackOf(x.song);
      return tr ? { ...tr, plays: x.playCount || 0 } : null;
    })
    .filter(Boolean);
  const artistTotals = new Map();
  for (const x of weekData) {
    const plays = Number(x?.playCount || 0);
    if (plays <= 0) continue;
    const rawArtists = x?.song?.ar || x?.song?.artists || [];
    for (const a of rawArtists) {
      const aid = idOf(a?.id);
      if (!aid || !a?.name) continue;
      const cur = artistTotals.get(aid);
      if (cur) cur.plays += plays;
      else artistTotals.set(aid, { artist: artistOf(a), plays });
    }
  }
  const topArtists = [...artistTotals.values()].sort((a, b) => b.plays - a.plays).slice(0, 10);
  const stats = [
    { label: t("Songs played"), value: r.listenSongs ?? 0, link: "songs" },
    { label: t("Playlists"), value: mine.length, link: "playlists" },
  ];
  if (Number(sub?.artistCount) > 0) {
    stats.push({ label: t("Followed artists"), value: Number(sub.artistCount), link: "artists" });
  }
  return {
    name: p.nickname || me.name,
    imageUrl: img(p.avatarUrl, 400),
    images: imagesOf(p.avatarUrl),
    signature: p.signature || undefined,
    badges: r.level ? [`Lv.${r.level}`] : [],
    facts: [
      { label: t("Following"), value: String(p.follows ?? 0) },
      { label: t("Followers"), value: String(p.followeds ?? 0) },
    ],
    stats,
    topArtists: topArtists.length ? topArtists : undefined,
    topTracks: top.length ? { title: t("Most played this week"), tracks: top } : undefined,
    playlists: mine,
  };
}

// ── 发现 ──

export async function home() {
  ensureLyricsCacheFresh();
  const signed = loggedIn();
  const quiet = (p, label) =>
    p.catch((e) => {
      console.warn(label, e.message || e);
      return null;
    });
  const [daily, rec, fresh, discs, charts] = await Promise.all([
    signed ? quiet(api("/api/v3/discovery/recommend/songs"), "daily") : null,
    quiet(signed ? api("/api/v1/discovery/recommend/resource") : api("/api/personalized/playlist", { limit: 30, total: true, n: 1000 }), "recommend"),
    quiet(api("/api/personalized/newsong", { type: "recommend", limit: 12, areaId: 0 }), "newsong"),
    quiet(api("/api/discovery/newAlbum", { area: "ALL", limit: 20, offset: 0, total: true }), "newalbum"),
    quiet(api("/api/toplist/detail"), "toplist"),
  ]);
  if (!rec && !fresh && !discs && !charts) throw new Error(t("Can't reach NetEase Cloud Music"));

  const sections = [];
  const modes = [];
  if (signed) {
    const songs = daily?.data?.dailySongs || [];
    if (songs.length) {
      const cover = songs[0]?.al?.picUrl;
      modes.push({
        title: t("Daily Mix"),
        subtitle: t("Refreshed every day at 6:00"),
        imageUrl: img(cover),
        images: imagesOf(cover),
        tracks: tracksOf(songs, daily.data.privileges),
      });
    }
    modes.push({ title: t("Personal FM"), subtitle: t("Endless music picked for you"), station: "fm" });
  }
  if (modes.length) sections.push({ style: "modes", modes });

  const lists = playlistsOf(rec?.recommend || rec?.result);
  if (lists.length) sections.push({ title: t("Recommended playlists"), style: "shelf", playlists: lists });

  const tracks = (fresh?.result || []).map((x) => trackOf(x.song)).filter(Boolean);
  if (tracks.length) sections.push({ title: t("New songs"), style: "songs", tracks });

  const albums = (discs?.albums || []).map(albumOf);
  if (albums.length) sections.push({ title: t("New albums"), style: "shelf", albums });

  const allCharts = playlistsOf(charts?.list);
  const withTracks = allCharts.filter((p) => (p.tracks || []).length).slice(0, 4);
  if (withTracks.length) {
    sections.push({ title: t("Charts"), style: "charts", playlists: withTracks, morePage: "charts" });
  } else {
    const top = allCharts.slice(0, 4);
    if (top.length) sections.push({ title: t("Charts"), style: "shelf", playlists: top, morePage: "charts" });
  }

  return { sections };
}

const CATS = ["全部", "华语", "流行", "欧美", "日语", "韩语", "摇滚", "民谣", "电子", "说唱", "轻音乐", "ACG", "古风", "古典", "爵士", "影视原声"];

export async function browse({ page } = {}) {
  if (page === "charts") {
    const r = await api("/api/toplist/detail");
    const all = playlistsOf(r.list);
    const official = all.filter((p) => (p.tracks || []).length);
    const others = all.filter((p) => !(p.tracks || []).length);
    const sections = [];
    if (official.length) sections.push({ title: t("Official charts"), style: "charts", playlists: official });
    if (others.length) sections.push({ title: t("More charts"), style: "grid", playlists: others });
    return { title: t("Charts"), sections };
  }
  if (page === "cloud") {
    await myId();
    const tracks = [];
    let offset = 0;
    for (let p = 0; p < 10; p++) {
      const r = await api("/api/v1/cloud/get", { limit: 200, offset });
      const items = r.data || [];
      for (const item of items) {
        // 云盘条目有两种历史形状：simpleSong，或直接把 songName/artist/album/songId/fileName 放在顶层。
        const raw = item?.simpleSong || item?.song || item;
        const tr = trackOf(raw);
        if (!tr) continue;
        if (!tr.added && item?.addTime) tr.added = timeOf(item.addTime);
        if (!tr.album.imageUrl && item?.coverUrl) {
          tr.album.imageUrl = img(item.coverUrl);
          tr.album.images = imagesOf(item.coverUrl);
        }
        tracks.push(tr);
      }
      offset += items.length;
      if (!r.hasMore || !items.length) break;
    }
    return { title: t("Cloud drive"), sections: tracks.length ? [{ style: "songs", tracks }] : [] };
  }
  let cat = "全部";
  let mode = "hot";
  if (page && page.startsWith("cat:")) {
    const spec = page.slice(4);
    const bar = spec.lastIndexOf("|");
    if (bar >= 0 && ["hot", "new", "hq"].includes(spec.slice(bar + 1))) {
      cat = spec.slice(0, bar) || "全部";
      mode = spec.slice(bar + 1);
    } else {
      cat = spec || "全部";
    }
  }
  const r = mode === "hq"
    ? await api("/api/playlist/highquality/list", { cat, limit: 60, before: 0 })
    : await api("/api/playlist/list", { cat, order: mode, limit: 60, offset: 0, total: true });
  const filters = [[
    { title: t("Hot"), page: `cat:${cat}|hot`, selected: mode === "hot" },
    { title: t("New"), page: `cat:${cat}|new`, selected: mode === "new" },
    { title: t("Curated playlists"), page: `cat:${cat}|hq`, selected: mode === "hq" },
  ]];
  return {
    title: t("Discover"),
    // 切分类时保留当前 mode；hot 继续用旧的 cat:分类 入口保持向后兼容。
    tabs: CATS.map((c) => ({ title: t(c), page: mode === "hot" ? `cat:${c}` : `cat:${c}|${mode}`, selected: c === cat })),
    filters,
    sections: [
      { style: "grid", playlists: playlistsOf(r.playlists) },
      { title: t("Charts"), links: [{ title: t("All charts"), page: "charts" }] },
    ],
  };
}

const KINDS = { tracks: 1, albums: 10, artists: 100, playlists: 1000 };

export async function search({ query, kind = "tracks", offset = 0 }) {
  if (!query || !KINDS[kind]) return {};
  const r = await api("/api/cloudsearch/pc", { s: query, type: KINDS[kind], limit: PAGE, offset, total: true });
  const res = r.result || {};
  let out;
  if (kind === "tracks") out = { tracks: tracksOf(res.songs), total: res.songCount };
  if (kind === "albums") out = { albums: (res.albums || []).map(albumOf), total: res.albumCount };
  if (kind === "artists") out = { artists: artistsOf(res.artists), total: res.artistCount };
  if (kind === "playlists") out = { playlists: playlistsOf(res.playlists), total: res.playlistCount };
  const got = (out.tracks || out.albums || out.artists || out.playlists).length;
  out.total = out.total || 0;
  out.more = got > 0 && offset + got < out.total;
  return out;
}

export async function suggest({ query }) {
  if (!query) return [];
  const r = await api("/api/search/suggest/keyword", { s: query });
  return (r.result?.allMatch || []).map((x) => x.keyword).filter(Boolean);
}

export async function hotSearches() {
  const r = await api("/api/hotsearchlist/get");
  return (r.data || []).filter((x) => x.searchWord).map((x) => (x.content ? { word: x.searchWord, hint: x.content } : x.searchWord));
}

// ── 音乐库 ──

// 喜欢的歌的 id（只有 id，一次请求），isLiked 用。
async function likedList(force = false) {
  const uid = await myId();
  if (!force && likedIds && likedIds.uid === uid && Date.now() - likedIds.at < 60_000) return likedIds.ids;
  const r = await api("/api/song/like/get", { uid });
  likedIds = { uid, at: Date.now(), ids: (r.ids || []).map(String) };
  return likedIds.ids;
}

// 从「我喜欢的音乐」这个歌单只取元数据：有序 ID、at 加入时间，以及 playlist/detail 响应里
// 已经附带的 tracks。缺失的歌曲详情留到 liked() 按当前页懒加载。
// 找不到 specialType === 5 的歌单时回退到 /api/song/like/get（只有 ID，没有加入时间）。
async function fetchLikedMeta(uid) {
  const meta = { ids: [], at: new Map(), tracks: new Map() };
  const fav = (await rawPlaylists(uid)).find((p) => p.specialType === 5 && String(p.creator?.userId ?? p.userId ?? "") === uid);
  if (!fav) {
    meta.ids = (await likedList(true)).map(String);
    return meta;
  }
  const r = await api("/api/v6/playlist/detail", { id: fav.id, n: 100000, s: 8 });
  const p = r.playlist;
  if (!p) throw new Error(t("Playlist not found"));
  const entries = p.trackIds || [];
  const have = new Map(tracksOf(p.tracks, r.privileges).map((x) => [x.id, x]));
  if (entries.length) {
    for (const e of entries) {
      const id = String(e.id);
      meta.ids.push(id);
      if (e.at !== undefined && e.at !== null) meta.at.set(id, e.at);
      const tr = have.get(id);
      if (tr) meta.tracks.set(id, { ...tr, added: timeOf(e.at) });
    }
  } else {
    for (const tr of have.values()) {
      meta.ids.push(tr.id);
      meta.tracks.set(tr.id, tr);
    }
  }
  return meta;
}

function sameLikedAccount(key) {
  return !!me && me.id === key.uid && meToken === key.token && (userCookie().MUSIC_U || "") === key.token;
}

// 取得喜欢的歌的元数据缓存。构建 promise 绑定 { uid, token, version }；
// fresh === true 时绝不复用旧的在途 promise，且只有仍是当前构建、账号未变化时才写缓存。
async function likedMeta(fresh) {
  const uid = await myId();
  const token = userCookie().MUSIC_U || "";
  const key = { uid, token, version: accountVersion };
  if (
    !fresh &&
    likedCache &&
    likedCache.uid === key.uid &&
    likedCache.token === key.token &&
    likedCache.version === key.version
  ) {
    return likedCache;
  }
  if (
    !fresh &&
    likedBuild &&
    likedBuild.uid === key.uid &&
    likedBuild.token === key.token &&
    likedBuild.version === key.version
  ) {
    return likedBuild.promise;
  }
  const entry = { ...key, promise: null };
  entry.promise = (async () => {
    try {
      const built = await fetchLikedMeta(key.uid);
      const candidate = { ...built, uid: key.uid, token: key.token, version: key.version };
      if (likedBuild === entry && key.version === accountVersion && sameLikedAccount(key)) {
        likedCache = candidate;
        // 已拿到的有序 ID 也顺便服务 isLiked，省一次 like/get。
        likedIds = { uid: key.uid, at: Date.now(), ids: candidate.ids.slice() };
      }
      return candidate;
    } finally {
      if (likedBuild === entry) likedBuild = null;
    }
  })();
  likedBuild = entry;
  return entry.promise;
}

// 应用一页页取：offset 是已经收到的条数，直到 more 为 false。
// 只对当前切片中尚未缓存的 ID 调用 songDetails，再按歌单原顺序返回。
export async function liked({ offset = 0 } = {}) {
  const meta = await likedMeta(offset === 0);
  const pageIds = meta.ids.slice(offset, offset + LIKED_PAGE);
  const missing = [];
  const seen = new Set();
  for (const id of pageIds) {
    if (!meta.tracks.has(id) && !seen.has(id)) {
      seen.add(id);
      missing.push(id);
    }
  }
  const tracksById = missing.length ? new Map(meta.tracks) : meta.tracks;
  if (missing.length) {
    const loaded = await songDetails(missing);
    // 加载期间账号切换或写操作使缓存失效：只用于本次返回，不写回全局缓存。
    const writable = likedCache === meta && meta.version === accountVersion && sameLikedAccount(meta);
    for (const tr of loaded) {
      const at = meta.at.get(tr.id);
      const value = at !== undefined ? { ...tr, added: timeOf(at) } : tr;
      tracksById.set(tr.id, value);
      if (writable) meta.tracks.set(tr.id, value);
    }
  }
  const tracks = pageIds.map((id) => tracksById.get(id)).filter(Boolean);
  return { tracks, more: offset + pageIds.length < meta.ids.length };
}

export async function isLiked({ ids }) {
  if (!loggedIn()) return {};
  const set = new Set(await likedList());
  return Object.fromEntries((ids || []).map((id) => [id, set.has(String(id))]));
}

export async function like({ id, on }) {
  const uid = await myId();
  await api("/api/radio/like", { alg: "itembased", trackId: Number(id), like: !!on, time: "3" });
  // 点赞状态变了：旧缓存和还在跑的旧列表构建都作废。
  accountVersion++;
  likedBuild = null;
  likedCache = null;
  if (likedIds && likedIds.uid === uid) {
    const s = new Set(likedIds.ids);
    on ? s.add(String(id)) : s.delete(String(id));
    likedIds.ids = [...s];
  }
  host.cache?.invalidate?.(["library/tracks"]);
}

// 必须返回纯数组：应用 3.0.0 的音乐库页把返回值直接当数组用（state.dart 里的 `v as List?`），
// 返回 { albums, more } 会报类型错误。应用按 offset 一页页取，直到拿到空数组为止。
export async function savedAlbums({ offset = 0 } = {}) {
  const uid = await myId();
  const r = await api("/api/album/sublist", { limit: PAGE, offset, total: true });
  const list = (r.data || []).filter((a) => a && a.id);
  if (offset === 0 || !savedAlbumIds || savedAlbumIds.uid !== uid) savedAlbumIds = { uid, ids: new Set(), complete: false };
  for (const a of list) savedAlbumIds.ids.add(String(a.id));
  if (!list.length || r.hasMore === false) savedAlbumIds.complete = true;
  return list.map((a) => ({ ...albumOf(a), saved: true, added: timeOf(a.subTime) }));
}

export async function saveAlbum({ id, on }) {
  const uid = await myId();
  await api(`/api/album/${on ? "sub" : "unsub"}`, { id });
  if (savedAlbumIds && savedAlbumIds.uid === uid) on ? savedAlbumIds.ids.add(String(id)) : savedAlbumIds.ids.delete(String(id));
  host.cache?.invalidate?.(["library/albums", `album/${id}`]);
}

export async function followArtist({ id, on }) {
  await myId();
  await api(`/api/artist/${on ? "sub" : "unsub"}`, { artistId: id, artistIds: `[${id}]` });
  host.cache?.invalidate?.(["library/artists", `artist/${id}`]);
}

// YesPlayMusic 3.2.0 的音乐库「歌手」标签要求同时导出 followedArtists 与 followArtist。
export async function followedArtists({ offset = 0, limit = 50 } = {}) {
  await myId();
  const r = await api("/api/artist/sublist", { limit, offset, total: true });
  const raw = r.data || r.artists || [];
  const artists = (Array.isArray(raw) ? raw : [])
    .filter((a) => a && (a.name || a.id))
    .map((a) => ({ ...artistOf(a), following: true }));
  if (!artists.length) return { artists: [], more: false };
  return { artists, more: !!r.hasMore };
}

export async function recent() {
  await myId();
  const r = await api("/api/play-record/song/list", { limit: 100 });
  return (r.data?.list || []).map((x) => trackOf(x.data)).filter(Boolean);
}

// 开始播放：上报 startplay 日志（与 playEnded 配合，贴近网易云客户端双日志打卡）。
export async function nowPlaying({ track } = {}) {
  if (!track || track.source !== "netease" || !loggedIn()) return;
  try {
    await api("/api/feedback/weblog", {
      logs: JSON.stringify([
        {
          action: "startplay",
          json: { id: Number(track.id), type: "song", source: "list", sourceId: "", mainsite: 1, content: "" },
        },
      ]),
    });
  } catch {}
}

// 一次播放结束（或被跳过/停止）：按实际收听毫秒数上报，不依赖内存里的歌曲时长表。
// 只导出 playEnded，不再导出 played，避免宿主或服务端重复计数。
export async function playEnded({ track, startedAt, played } = {}) {
  if (!track || track.source !== "netease" || !loggedIn()) return;
  if (!played || played < 15000) return;
  const seconds = Math.max(1, Math.round(played / 1000));
  await api("/api/feedback/weblog", {
    logs: JSON.stringify([
      {
        action: "play",
        json: { download: 0, end: "playend", id: Number(track.id), sourceId: "", time: seconds, type: "song", wifi: 0, source: "list", mainsite: 1, content: "" },
      },
    ]),
  });
}

// ── 专辑、歌手、歌单 ──

export async function album({ id }) {
  const uid = loggedIn() ? await myId().catch(() => "") : "";
  // 这次运行里已经把收藏的专辑列全了，就不用再问一次「收藏了没有」。
  const known = uid && savedAlbumIds && savedAlbumIds.uid === uid && savedAlbumIds.complete ? savedAlbumIds.ids.has(String(id)) : null;
  const [r, dyn] = await Promise.all([
    api(`/api/v1/album/${id}`),
    uid && known === null ? api("/api/album/detail/dynamic", { id }).catch(() => null) : null,
  ]);
  if (!r.album) throw new Error(t("Album not found"));
  const a = albumOf(r.album);
  if (known !== null) a.saved = known;
  else if (dyn && typeof dyn.isSub === "boolean") a.saved = dyn.isSub;
  return { album: a, tracks: tracksOf(r.songs) };
}

export async function artist({ id }) {
  const albumsAt = (offset) => twice(() => api(`/api/artist/albums/${id}`, { limit: 50, offset, total: true })).catch(() => ({}));
  // 专辑接口很慢（一页要一两秒）：首轮只取第一页和歌手信息，后续页按 more 逐级追加。
  const [d, first, sim] = await Promise.all([
    api(`/api/v1/artist/${id}`),
    albumsAt(0),
    api("/api/discovery/simiArtist", { artistid: id }).catch(() => ({})),
  ]);
  if (!d.artist) throw new Error(t("Artist not found"));
  let discs = (first.hotAlbums || []).slice();
  // 只有确实还有下一页时才请求第 2 页；第 2 页仍有更多时才并发取第 3、4 页（最多 200 张）。
  if (first.more) {
    const second = await albumsAt(50);
    discs = discs.concat(second.hotAlbums || []);
    if (second.more) {
      const [third, fourth] = await Promise.all([albumsAt(100), albumsAt(150)]);
      discs = discs.concat(third.hotAlbums || [], fourth.hotAlbums || []);
    }
  }
  const seen = new Set();
  const albums = [];
  for (const x of discs) {
    if (!x || !x.id || seen.has(x.id)) continue;
    seen.add(x.id);
    albums.push(albumOf(x));
  }
  return {
    artist: artistOf(d.artist),
    tracks: tracksOf(d.hotSongs),
    albums,
    related: artistsOf(sim.artists),
  };
}

// 用户的全部歌单（自己建的在前，然后是收藏的），网易云的原始对象。
async function rawPlaylists(uid) {
  const all = [];
  for (let i = 0; i < 10; i++) {
    const r = await api("/api/user/playlist", { uid, limit: 1000, offset: all.length, includeVideo: true });
    all.push(...(r.playlist || []));
    if (!r.more || !(r.playlist || []).length) break;
  }
  return all;
}

export async function playlists() {
  const uid = await myId();
  return playlistsOf(await rawPlaylists(uid));
}

// 歌单和它的全部歌曲：按歌单里的顺序，带上每首歌加入歌单的时间。
async function playlistDetail(id) {
  const r = await api("/api/v6/playlist/detail", { id, n: 100000, s: 8 });
  const p = r.playlist;
  if (!p) throw new Error(t("Playlist not found"));
  const entries = p.trackIds || [];
  const have = new Map(tracksOf(p.tracks, r.privileges).map((x) => [x.id, x]));
  // 歌单很长时 tracks 只给前面一部分，剩下的按 id 再取
  const missing = entries.map((e) => String(e.id)).filter((x) => !have.has(x));
  for (const tr of await songDetails(missing)) have.set(tr.id, tr);
  let tracks;
  if (entries.length) {
    tracks = [];
    for (const e of entries) {
      const tr = have.get(String(e.id));
      if (tr) tracks.push({ ...tr, added: timeOf(e.at) });
    }
  } else {
    tracks = [...have.values()];
  }
  return { p, tracks };
}

export async function playlist({ id }) {
  if (loggedIn()) await myId().catch(() => {}); // playlistOf 要知道「我」是谁才能判断是不是自己的歌单
  const { p, tracks } = await playlistDetail(id);
  return { ...playlistOf(p), trackCount: tracks.length || undefined, tracks };
}

export async function savePlaylist({ id, on }) {
  await myId();
  await api(`/api/playlist/${on ? "subscribe" : "unsubscribe"}`, { id });
  host.cache?.invalidate?.(["library/playlists", `playlist/${id}`]);
}

export async function createPlaylist({ name }) {
  await myId();
  const r = await api("/api/playlist/create", { name, privacy: 0, type: "NORMAL" });
  if (!r.playlist) throw new Error(r.message || t("Couldn't create the playlist"));
  host.cache?.invalidate?.(["library/playlists", "profile"]);
  return { ...playlistOf(r.playlist), mine: true, saved: false, fixed: false };
}

export async function renamePlaylist({ id, name }) {
  await myId();
  await api("/api/playlist/update/name", { id, name });
  host.cache?.invalidate?.(["library/playlists", `playlist/${id}`, "profile"]);
}

export async function deletePlaylist({ id }) {
  await myId();
  await api("/api/playlist/remove", { ids: `[${id}]` });
  host.cache?.invalidate?.(["library/playlists", `playlist/${id}`, "profile"]);
}

async function manipulate(op, id, trackIds) {
  await myId();
  await api("/api/playlist/manipulate/tracks", { op, pid: id, trackIds: JSON.stringify((trackIds || []).map(String)), imme: "true" });
  // 改的可能是「我喜欢的音乐」：清空 likedIds / likedCache，并让旧的进行中构建作废。
  accountVersion++;
  likedIds = null;
  likedCache = null;
  likedBuild = null;
  host.cache?.invalidate?.([`playlist/${id}`, "library/tracks", "library/playlists"]);
}

export async function addToPlaylist({ id, trackIds }) {
  await manipulate("add", id, trackIds);
}

export async function removeFromPlaylist({ id, trackIds }) {
  await manipulate("del", id, trackIds);
}

export async function movePlaylistTrack({ id, from, to } = {}) {
  await myId();
  const position = (value) => {
    if (typeof value === "boolean" || typeof value === "object" || typeof value === "symbol" || typeof value === "bigint") return NaN;
    if (typeof value === "string" && value.trim() === "") return NaN;
    const n = Number(value);
    return Number.isInteger(n) ? n : NaN;
  };
  const f = position(from);
  const tPos = position(to);
  if (!id || !Number.isInteger(f) || !Number.isInteger(tPos) || f < 0 || tPos < 0) {
    throw new Error("Invalid track position (曲目位置越界或非法)");
  }
  if (f === tPos) return;
  const r = await api("/api/v6/playlist/detail", { id });
  const entries = r?.playlist?.trackIds || [];
  const orderedIds = entries.map((e) => (e && typeof e === "object" ? e.id : e));
  if (f >= orderedIds.length || tPos >= orderedIds.length) throw new Error("Invalid track position (曲目位置越界或非法)");
  const [moved] = orderedIds.splice(f, 1);
  orderedIds.splice(tPos, 0, moved);
  await api("/api/song/order/update", { pid: id, trackIds: JSON.stringify(orderedIds), op: "update" });
  accountVersion++;
  likedCache = null;
  likedBuild = null;
  host.cache?.invalidate?.([`playlist/${id}`, "library/tracks", "library/playlists"]);
}

// 设置页「测试连接」：只用传入设置或已保存 Cookie 做一次不落盘的探测，不碰全局登录态。
export async function testConnection({ settings } = {}) {
  const supplied = String(settings?.cookie ?? "").trim();
  if (supplied) {
    const temp = parseCookieInput(supplied);
    let r = null;
    try {
      r = await api("/api/nuser/account/get", {}, { cookie: temp, guest: false, persist: false });
    } catch {
      throw new Error(t("The cookie you entered is invalid or expired"));
    }
    if (!r?.profile) throw new Error(t("The cookie you entered is invalid or expired"));
    return `${t("Connected to NetEase Cloud Music")}: ${r.profile.nickname || ""}`;
  }
  const savedToken = savedCookie().MUSIC_U || "";
  if (savedToken) {
    let r = null;
    try {
      r = await api("/api/nuser/account/get", {}, { cookie: { ...savedCookie(), MUSIC_U: savedToken }, guest: false, persist: false });
    } catch {
      throw new Error(t("The saved cookie is invalid or expired; please sign in again"));
    }
    if (!r?.profile) throw new Error(t("The saved cookie is invalid or expired; please sign in again"));
    return `${t("Connected to NetEase Cloud Music")}: ${r.profile.nickname || ""}`;
  }
  try {
    // 未登录且没有待校验的设置时也不能走 activeCookie()：那会读到 host.setting("cookie") 的手填 Cookie。
    await api("/api/toplist", {}, { cookie: {}, guest: false, persist: false });
  } catch {
    throw new Error(t("Can't reach NetEase Cloud Music"));
  }
  return t("Connected to NetEase Cloud Music (not signed in)");
}

// ── 播放 ──

const LEVELS = { standard: "standard", high: "exhigh", lossless: "lossless" };
const LOSSLESS_LEVELS = new Set(["lossless", "hires", "jyeffect", "sky", "dolby", "jymaster"]);
const DOWNGRADE_LADDER = ["jymaster", "dolby", "sky", "jyeffect", "hires", "lossless", "exhigh", "standard"];

async function fetchStreamLevel(id, level) {
  // 只有无损/高解析档位才用 flac；标准和高品用 mp3，避免请求到无 URL 或异常降级。
  const encodeType = level === "standard" || level === "exhigh" ? "mp3" : "flac";
  const params = { ids: JSON.stringify([Number(id)]), level, encodeType };
  // 沉浸环绕声需带上官方参数 immerseType。
  if (level === "sky") params.immerseType = "c51";
  const r = await api("/api/song/enhance/player/url/v1", params);
  return (r.data || [])[0] || null;
}

// 结合 Melodia 策略防漏判：除了 freeTrialInfo，也拦截无 freeTrialInfo 的 VIP 试听/口播短音频。
function isTrialStream(d, id) {
  if (!d) return false;
  if (d.freeTrialInfo) return true;
  const dur = Number(d.time || 0);
  if (dur > 0 && dur <= 60000) {
    const ftp = d.freeTrialPrivilege;
    if (ftp && ftp.resConsumable === true && ftp.userConsumable === false) return true;
    const expected = trackDurations.get(String(id)) || 0;
    if (expected > 65000 && dur < expected - 2000 && (d.fee === 1 || d.fee === 4 || ftp?.listenType === 1)) return true;
  }
  return false;
}

export async function stream({ id, quality = "high" }) {
  let level = LEVELS[quality] || "exhigh";
  if (quality === "lossless") {
    const chosen = String(host.setting("losslessLevel") || "lossless");
    level = LOSSLESS_LEVELS.has(chosen) ? chosen : "lossless";
  } else if (LOSSLESS_LEVELS.has(quality)) {
    // 兼容宿主直接把无损子档位当作 quality 传入；这些高解析档位同样使用 flac。
    level = quality;
  }
  let d = await fetchStreamLevel(id, level);
  // 若所选高解析档位返回空 URL（如部分歌曲无 sky/jymaster），按阶梯自动降级重试。
  if ((!d || !d.url) && !d?.freeTrialInfo) {
    const startIdx = DOWNGRADE_LADDER.indexOf(level);
    if (startIdx >= 0) {
      for (let i = startIdx + 1; i < DOWNGRADE_LADDER.length; i++) {
        const next = await fetchStreamLevel(id, DOWNGRADE_LADDER[i]);
        if (next?.freeTrialInfo) {
          d = next;
          break;
        }
        if (next && next.url) {
          d = next;
          break;
        }
      }
    }
  }
  if (!d || !d.url) {
    throw fail("unavailable", loggedIn() ? t("This song can't be played (no copyright or VIP only)") : t("This song can't be played; try signing in"));
  }
  if (isTrialStream(d, id)) throw fail("unavailable", t("This song is VIP only (just a preview clip is available)"));
  const out = {
    url: d.url.replace(/^http:/, "https:"),
    type: d.type ? String(d.type).toLowerCase() : undefined,
    quality: d.level || undefined,
    bitRate: d.br ? Math.round(d.br / 1000) : undefined,
    size: d.size || undefined,
    expiresAt: Number(d.expi) > 0 ? Date.now() + Number(d.expi) * 1000 : undefined,
  };
  // 透传网易云 ReplayGain 字段，跳过未分析时常见的默认占位值 (0, 1)。
  const gain = Number(d.gain);
  const peak = Number(d.peak);
  if (Number.isFinite(gain) && Number.isFinite(peak) && peak > 0 && !(gain === 0 && peak === 1)) {
    out.gain = gain;
    out.peak = peak;
  }
  return out;
}

// 解析带时间戳的翻译 LRC（ytlrc / tlyric），得到 [{ time(ms), text }]。
function parseTranslationLrc(raw) {
  const entries = [];
  if (!raw) return entries;
  const tag = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  for (const rawLine of String(raw).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    tag.lastIndex = 0;
    const times = [];
    let lastEnd = 0;
    let m;
    // 只消费行首连续的 [mm:ss.xx] 时间标签，一行可以有多个时间标签。
    while ((m = tag.exec(line))) {
      if (m.index !== lastEnd) break;
      const frac = m[3] || "";
      const ms = frac ? Number(frac.padEnd(3, "0").slice(0, 3)) : 0;
      times.push(Number(m[1]) * 60000 + Number(m[2]) * 1000 + ms);
      lastEnd = tag.lastIndex;
    }
    if (!times.length) continue;
    const text = line.slice(lastEnd).trim();
    if (!text) continue;
    for (const time of times) entries.push({ time, text });
  }
  return entries;
}

const MAX_LYRIC_MS = 7 * 24 * 3600 * 1000;
const MAX_YRC_LINES = 2048;
const MAX_YRC_WORDS = 1024;
const YRC_MAX_JSON_BYTES = 240 * 1024;
const stripZeroWidth = (s) =>
  String(s ?? "").replace(
    /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB]|[\uDB40][\uDC00-\uDC7F\uDD00-\uDDEF]|[\uD834][\uDD73-\uDD7A]/g,
    "",
  );
const isBlankLyricText = (s) => !/[^\s]/.test(String(s ?? ""));
// fragments() 按字形簇切词：组合符若单独成为一个词的词首，会形成跨词簇或零宽孤立簇。
// 把这类前导组合符交给前一个词（行首则暂存给下一个有基字的词），其余时间轴逻辑不变。
const LEADING_MARKS = /^(\s*\p{M}+)/u;
const clampLyricTime = (v) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_LYRIC_MS, n);
};

function utf8ByteLength(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length && str.charCodeAt(i + 1) >= 0xdc00 && str.charCodeAt(i + 1) <= 0xdfff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

// 第 1 步：零/负时长、纯空白词优先并入前一个已保留词；行首则暂存为下一个可见词的前缀。
function mergeYrcFragments(candidates, lineStart, lineEnd) {
  let pending = "";
  let pendingMarks = "";
  const norm = [];
  for (const cand of candidates) {
    let text = String(cand.text ?? "");
    if (!text) continue;
    const start = clampLyricTime(cand.start);
    const end = clampLyricTime(cand.end);
    const leading = LEADING_MARKS.exec(text);
    if (leading) {
      const marks = leading[1];
      text = text.slice(marks.length);
      if (norm.length) {
        const prev = norm[norm.length - 1];
        prev.text += marks;
        prev.end = Math.max(prev.end, end);
      } else {
        // 行首没有基字可依附：空白仍留在前缀里，组合符改挂到第一个可见基字之后。
        const space = /^\s*/.exec(marks)[0];
        pending += space;
        pendingMarks += marks.slice(space.length);
      }
      if (!text) continue;
    }
    if (end <= start || isBlankLyricText(text)) {
      if (norm.length) norm[norm.length - 1].text += text;
      else pending += text;
      continue;
    }
    let mergedText = pending + text;
    if (pendingMarks) {
      const chars = Array.from(mergedText);
      const at = chars.findIndex((ch) => !/\s/.test(ch));
      const insertAt = at < 0 ? chars.length : at + 1;
      mergedText = chars.slice(0, insertAt).join("") + pendingMarks + chars.slice(insertAt).join("");
      pendingMarks = "";
    }
    norm.push({ start, end, text: mergedText });
    pending = "";
  }
  if (pending) {
    if (norm.length) norm[norm.length - 1].text += pending;
    else if (!isBlankLyricText(pending) && lineStart < MAX_LYRIC_MS) {
      norm.push({ start: lineStart, end: Math.min(MAX_LYRIC_MS, Math.max(lineEnd, lineStart + 1)), text: pending });
    }
  }
  return norm;
}

// 第 2、3 步：严格单调不重叠收敛。start 提前的当前词并入前词（保持前词 start），
// start 相等也并入前词；仅当 cur.start > prev.start 且 cur.start < prev.end 时收紧 prev.end。
function convergeYrcWords(words, floor, lineEnd) {
  const out = [];
  for (const source of words) {
    const cur = {
      start: Math.max(floor, clampLyricTime(source.start)),
      end: clampLyricTime(source.end),
      text: String(source.text ?? ""),
    };
    if (!out.length) {
      out.push(cur);
      continue;
    }
    const prev = out[out.length - 1];
    if (cur.start < prev.start) {
      prev.text += cur.text;
      prev.end = Math.max(prev.end, cur.end);
    } else if (cur.start === prev.start) {
      prev.text += cur.text;
      prev.end = Math.max(prev.end, cur.end);
    } else if (cur.start < prev.end) {
      prev.end = cur.start;
      out.push(cur);
    } else {
      out.push(cur);
    }
  }
  // 收紧后若仍有非正时长词：向后一个词或行尾借至少 1ms；无空间时合并到相邻词（优先前词）。
  let i = 0;
  while (i < out.length) {
    const w = out[i];
    if (w.end <= w.start) {
      const nextStart = i + 1 < out.length ? out[i + 1].start : MAX_LYRIC_MS;
      const canExtend = w.start < MAX_LYRIC_MS && nextStart > w.start && (i + 1 >= out.length || nextStart > w.start);
      if (canExtend) {
        // 末词没有 next.start 时以行尾补足；行尾也不够（或早于词首）时至少延长 1ms。
        const wanted = i + 1 < out.length ? w.start + 1 : Math.max(w.start + 1, Math.min(MAX_LYRIC_MS, Math.max(w.start, lineEnd)));
        w.end = Math.min(nextStart, wanted);
        i++;
        continue;
      }
      if (i > 0) {
        const prev = out[i - 1];
        prev.text += w.text;
        prev.end = Math.max(prev.end, w.end);
        out.splice(i, 1);
        continue;
      }
      if (out.length > 1) {
        const next = out[1];
        next.text = w.text + next.text;
        next.start = w.start;
        out.splice(0, 1);
        i = 0;
        continue;
      }
      return null;
    }
    i++;
  }
  for (let k = 0; k < out.length; k++) {
    const w = out[k];
    if (w.start < floor || w.start < 0 || w.start > MAX_LYRIC_MS || w.end <= w.start || w.end > MAX_LYRIC_MS) return null;
    if (k > 0 && w.start < out[k - 1].end) return null;
  }
  return out;
}

// 解析逐字歌词 YRC：忽略 { 开头的 JSON 元数据行；每个有效行形如
// [lineStart,lineDur](wordStart,wordDur,0)text...，所有时间均为毫秒整数。
function parseYrc(raw) {
  if (!raw) return [];
  const wordTag = /\((-?\d+),(-?\d+),(-?\d+)\)/g;
  const parsed = [];
  for (const rawLine of String(raw).split(/\r\n|\n|\r/)) {
    const line = stripZeroWidth(rawLine);
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("{")) continue;
    const s = line.replace(/^\s+/, "");
    const head = /^\[(\d+),(\d+)\]/.exec(s);
    if (!head) continue;
    const start = parseInt(head[1], 10);
    const dur = parseInt(head[2], 10);
    if (!Number.isFinite(start) || !Number.isFinite(dur)) continue;
    const end = start + dur;
    const rest = s.slice(head[0].length);
    const stamps = [];
    wordTag.lastIndex = 0;
    let m;
    while ((m = wordTag.exec(rest))) {
      stamps.push({ index: m.index, endIndex: wordTag.lastIndex, start: parseInt(m[1], 10), dur: parseInt(m[2], 10) });
    }
    const candidates = [];
    if (stamps.length) {
      for (let i = 0; i < stamps.length; i++) {
        const st = stamps[i];
        let text = rest.slice(st.endIndex, i + 1 < stamps.length ? stamps[i + 1].index : rest.length);
        if (i === 0 && st.index > 0) text = rest.slice(0, st.index) + text;
        if (!text) continue;
        candidates.push({ start: st.start, end: st.start + st.dur, text });
      }
    } else {
      const text = rest.trim();
      if (!text || text.startsWith("(")) continue;
      candidates.push({ start, end, text });
    }
    if (!candidates.length) continue;
    parsed.push({ origin: start, start, end, candidates });
  }
  parsed.sort((a, b) => a.start - b.start || a.origin - b.origin);
  const lines = [];
  let prevStart = 0;
  for (const item of parsed) {
    if (lines.length >= MAX_YRC_LINES) break;
    const rawStart = clampLyricTime(item.start);
    let lineStart = Math.max(0, rawStart);
    const rawEnd = Math.max(lineStart, clampLyricTime(item.end));
    const merged = mergeYrcFragments(item.candidates, lineStart, rawEnd);
    const fallbackText = item.candidates.map((w) => String(w.text ?? "")).join("");
    let text = merged.length ? merged.map((w) => w.text).join("") : fallbackText;
    if (!text || isBlankLyricText(text)) continue;
    if (merged.length) {
      let words = convergeYrcWords(merged, 0, rawEnd);
      if (words && words.length) {
        if (words.length === 1) {
          lineStart = clampLyricTime(Math.max(rawStart, prevStart));
          const lineEnd = Math.min(MAX_LYRIC_MS, Math.max(lineStart, rawEnd, words[0].end));
          lines.push({ start: lineStart, end: lineEnd, text: words[0].text });
          prevStart = lineStart;
          continue;
        }
        lineStart = clampLyricTime(Math.max(prevStart, Math.min(rawStart, words[0].start)));
        if (words[0].start < lineStart) words = convergeYrcWords(words, lineStart, rawEnd);
        if (words && words.length >= 1) {
          const lineEnd = Math.min(MAX_LYRIC_MS, Math.max(lineStart, rawEnd, words[words.length - 1].end));
          const out = { start: lineStart, end: Math.max(lineStart, lineEnd), text: words.map((w) => w.text).join("") };
          if (words.length >= 2 && words.length <= MAX_YRC_WORDS) {
            out.words = words.map((w) => ({ start: w.start, end: w.end, text: w.text }));
          }
          lines.push(out);
          prevStart = lineStart;
          continue;
        }
      }
    }
    lineStart = clampLyricTime(Math.max(rawStart, prevStart));
    lines.push({ start: lineStart, end: clampLyricTime(Math.max(lineStart, rawEnd)), text: text || fallbackText });
    prevStart = lineStart;
  }
  // 即便直接调用 parseYrc，也保证序列化体积到 240 KiB 时已剥掉可选的 words。
  if (utf8ByteLength(JSON.stringify(lines)) >= YRC_MAX_JSON_BYTES) {
    return lines.map(({ words, ...rest }) => rest);
  }
  return lines;
}

// 按最近时间戳合并副行（优先 ≤150ms 精确对齐，无匹配时放宽到 ≤400ms，避免快歌串行）。
function attachYrcTranslations(lines, ...sources) {
  let entries = [];
  for (const src of sources) {
    entries = parseTranslationLrc(src);
    if (entries.length) break;
  }
  if (!entries.length) return lines;
  for (const line of lines) {
    if (line.translation) continue;
    let best = null;
    let bestDiff = Infinity;
    for (const e of entries) {
      const diff = Math.abs(e.time - line.start);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = e;
      }
    }
    if (best && (bestDiff <= 150 || bestDiff <= 400)) line.translation = best.text;
  }
  return lines;
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseTtmlTime(str) {
  const s = String(str || "").trim();
  if (!s) return NaN;
  let m = /^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (m) return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
  m = /^(\d+):(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (m) return Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000);
  m = /^(\d+(?:\.\d+)?)ms$/i.exec(s);
  if (m) return Math.round(Number(m[1]));
  m = /^(\d+(?:\.\d+)?)s$/i.exec(s);
  if (m) return Math.round(Number(m[1]) * 1000);
  m = /^(\d+(?:\.\d+)?)$/.exec(s);
  if (m) return Math.round(Number(m[1]) * 1000);
  return NaN;
}

function xmlAttr(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = re.exec(attrs || "");
  return m ? decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]) : "";
}

// 解析开源 AMLL TTML 逐字歌词，输出与 parseYrc 完全一致的归一化 lines（100% 过 sweep.go）。
function parseTtml(xml, preferRoman = false) {
  if (!xml || !/<tt[\s>]/i.test(String(xml))) return [];
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
  const parsed = [];
  let pm;
  while ((pm = pRe.exec(String(xml)))) {
    const pAttrs = pm[1];
    const pStart = parseTtmlTime(xmlAttr(pAttrs, "begin"));
    let pEnd = parseTtmlTime(xmlAttr(pAttrs, "end"));
    const pDur = parseTtmlTime(xmlAttr(pAttrs, "dur"));
    if (!Number.isFinite(pStart)) continue;
    if (!Number.isFinite(pEnd)) pEnd = Number.isFinite(pDur) ? pStart + pDur : pStart;
    const inner = pm[2];
    const candidates = [];
    let transText = "";
    let romanText = "";
    let cursor = 0;
    let sm;
    spanRe.lastIndex = 0;
    let sawSpan = false;
    while ((sm = spanRe.exec(inner))) {
      sawSpan = true;
      const gap = decodeXmlEntities(inner.slice(cursor, sm.index).replace(/<[^>]+>/g, ""));
      if (gap) {
        const cleanGap = stripZeroWidth(gap);
        if (cleanGap) candidates.push({ start: pStart, end: pStart, text: cleanGap });
      }
      cursor = spanRe.lastIndex;
      const sAttrs = sm[1];
      const role = xmlAttr(sAttrs, "ttm:role").toLowerCase();
      const bodyText = stripZeroWidth(decodeXmlEntities(sm[2].replace(/<[^>]+>/g, "")));
      if (role === "x-translation") {
        if (bodyText.trim()) transText = bodyText.trim();
        continue;
      }
      if (role === "x-roman") {
        if (bodyText.trim()) romanText = bodyText.trim();
        continue;
      }
      if (!bodyText) continue;
      const sStart = parseTtmlTime(xmlAttr(sAttrs, "begin"));
      let sEnd = parseTtmlTime(xmlAttr(sAttrs, "end"));
      const sDur = parseTtmlTime(xmlAttr(sAttrs, "dur"));
      if (!Number.isFinite(sEnd) && Number.isFinite(sStart) && Number.isFinite(sDur)) sEnd = sStart + sDur;
      if (Number.isFinite(sStart) && Number.isFinite(sEnd)) {
        candidates.push({ start: sStart, end: sEnd, text: bodyText });
      } else {
        candidates.push({ start: pStart, end: pStart, text: bodyText });
      }
    }
    const tail = decodeXmlEntities(inner.slice(cursor).replace(/<[^>]+>/g, ""));
    if (tail) {
      const cleanTail = stripZeroWidth(tail);
      if (cleanTail) {
        candidates.push({ start: sawSpan ? pEnd : pStart, end: pEnd, text: cleanTail });
      }
    }
    if (!candidates.length) continue;
    const secondary = preferRoman ? romanText || transText : transText || romanText;
    parsed.push({ origin: pStart, start: pStart, end: pEnd, candidates, translation: secondary || undefined });
  }
  parsed.sort((a, b) => a.start - b.start || a.origin - b.origin);
  const lines = [];
  let prevStart = 0;
  for (const item of parsed) {
    if (lines.length >= MAX_YRC_LINES) break;
    const rawStart = clampLyricTime(item.start);
    let lineStart = Math.max(0, rawStart);
    const rawEnd = Math.max(lineStart, clampLyricTime(item.end));
    const merged = mergeYrcFragments(item.candidates, lineStart, rawEnd);
    const fallbackText = item.candidates.map((w) => String(w.text ?? "")).join("");
    const text = merged.length ? merged.map((w) => w.text).join("") : fallbackText;
    if (!text || isBlankLyricText(text)) continue;
    if (merged.length) {
      let words = convergeYrcWords(merged, 0, rawEnd);
      if (words && words.length) {
        if (words.length === 1) {
          lineStart = clampLyricTime(Math.max(rawStart, prevStart));
          const lineEnd = Math.min(MAX_LYRIC_MS, Math.max(lineStart, rawEnd, words[0].end));
          const out = { start: lineStart, end: lineEnd, text: words[0].text };
          if (item.translation) out.translation = item.translation;
          lines.push(out);
          prevStart = lineStart;
          continue;
        }
        lineStart = clampLyricTime(Math.max(prevStart, Math.min(rawStart, words[0].start)));
        if (words[0].start < lineStart) words = convergeYrcWords(words, lineStart, rawEnd);
        if (words && words.length >= 1) {
          const lineEnd = Math.min(MAX_LYRIC_MS, Math.max(lineStart, rawEnd, words[words.length - 1].end));
          const out = { start: lineStart, end: Math.max(lineStart, lineEnd), text: words.map((w) => w.text).join("") };
          if (words.length >= 2 && words.length <= MAX_YRC_WORDS) {
            out.words = words.map((w) => ({ start: w.start, end: w.end, text: w.text }));
          }
          if (item.translation) out.translation = item.translation;
          lines.push(out);
          prevStart = lineStart;
          continue;
        }
      }
    }
    lineStart = clampLyricTime(Math.max(rawStart, prevStart));
    const out = { start: lineStart, end: clampLyricTime(Math.max(lineStart, rawEnd)), text: text || fallbackText };
    if (item.translation) out.translation = item.translation;
    lines.push(out);
    prevStart = lineStart;
  }
  if (utf8ByteLength(JSON.stringify(lines)) >= YRC_MAX_JSON_BYTES) {
    return lines.map(({ words, ...rest }) => rest);
  }
  return lines;
}

const AMLL_MISS_LIMIT = 500;
const amllMisses = new Set();

function rememberAmllMiss(id) {
  const key = String(id);
  amllMisses.delete(key);
  amllMisses.add(key);
  while (amllMisses.size > AMLL_MISS_LIMIT) amllMisses.delete(amllMisses.values().next().value);
}

// 从开源 AMLL TTML 歌词库拉取逐字歌词：绝不携带任何网易云 Cookie 或伪造 IP 头。
async function fetchAmllTtml(id) {
  const key = String(id);
  if (!key || amllMisses.has(key)) return null;
  const urls = [
    `https://amlldb.bikonoo.com/ncm-lyrics/${encodeURIComponent(key)}.ttml`,
    `https://amll-ttml-db.stevexmh.net/ncm/${encodeURIComponent(key)}`,
    `https://raw.githubusercontent.com/amll-dev/amll-ttml-db/refs/heads/main/ncm-lyrics/${encodeURIComponent(key)}.ttml`,
  ];
  let all404 = true;
  for (const url of urls) {
    try {
      const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(4000) });
      if (res.status === 404) continue;
      all404 = false;
      if (!res.ok) continue;
      const xml = await res.text();
      if (xml && /<tt[\s>]/i.test(xml)) return xml;
    } catch {
      all404 = false;
    }
  }
  if (all404) rememberAmllMiss(key);
  return null;
}

function secondaryLyricSources(r) {
  const mode = String(host.setting("lyricTranslationMode") || "translation");
  if (mode === "romaji") return [r.yromalrc?.lyric, r.romalrc?.lyric, r.ytlrc?.lyric, r.tlyric?.lyric];
  if (mode === "translation_or_romaji") return [r.ytlrc?.lyric, r.tlyric?.lyric, r.yromalrc?.lyric, r.romalrc?.lyric];
  return [r.ytlrc?.lyric, r.tlyric?.lyric];
}

function primaryTranslationString(r) {
  const mode = String(host.setting("lyricTranslationMode") || "translation");
  if (mode === "romaji") return r.romalrc?.lyric || r.yromalrc?.lyric || r.tlyric?.lyric || r.ytlrc?.lyric || undefined;
  if (mode === "translation_or_romaji") return r.tlyric?.lyric || r.ytlrc?.lyric || r.romalrc?.lyric || r.yromalrc?.lyric || undefined;
  return r.tlyric?.lyric || r.ytlrc?.lyric || undefined;
}

export async function lyrics({ id }) {
  ensureLyricsCacheFresh();
  const r = await api("/api/song/lyric/v1", { id, cp: false, tv: 0, lv: 0, rv: 0, kv: 0, yv: 0, ytv: 0, yrv: 0 });
  if (r.nolyric === true || r.uncollected === true) {
    return { lrc: r.lrc?.lyric || "", translation: undefined };
  }
  const lrc = r.lrc?.lyric || "";
  const translation = primaryTranslationString(r);
  const sources = secondaryLyricSources(r);
  let lines = attachYrcTranslations(parseYrc(r.yrc?.lyric), ...sources);
  // 可选：当网易云没有逐字歌词时，从开源 AMLL TTML 歌词库兜底（不带任何 Cookie）。
  if (String(host.setting("amllLyrics") || "") === "true" && !lines.some((l) => Array.isArray(l.words) && l.words.length >= 2)) {
    const preferRoman = String(host.setting("lyricTranslationMode") || "translation") === "romaji";
    const xml = await fetchAmllTtml(id);
    if (xml) {
      const ttmlLines = attachYrcTranslations(parseTtml(xml, preferRoman), ...sources);
      if (ttmlLines.length) lines = ttmlLines;
    }
  }
  if (lines.length) {
    if (utf8ByteLength(JSON.stringify({ lrc, translation, lines })) >= YRC_MAX_JSON_BYTES) {
      lines = lines.map(({ words, ...rest }) => rest);
    }
    if (lines.length) return { lrc, translation, lines };
  }
  return { lrc, translation };
}

function normalizeLyricName(s) {
  let v = String(s ?? "");
  try {
    v = v.normalize("NFKC");
  } catch {}
  return v.toLowerCase().replace(/\s+/g, " ").trim();
}

const LYRIC_NAME_NOISE =
  /[\s\u3000\-–—_~·•.,，。!！?？:：;；'"“”‘’`´()（）\[\]【】{}《》<>\/\\&＆+＋|]/g;

function looseLyricName(s) {
  return normalizeLyricName(s).replace(LYRIC_NAME_NOISE, "");
}

function lyricTitleScore(title, candidateName) {
  const a = looseLyricName(title);
  const b = looseLyricName(candidateName);
  if (!a || !b) return 0;
  if (a === b) return 100;
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  if (shorter >= 2 && (a.includes(b) || b.includes(a))) {
    const ratio = shorter / longer;
    if (ratio >= 0.55) return 70 * ratio;
  }
  return 0;
}

function lyricArtistsScore(wanted, candidateNames) {
  const req = [...new Set(wanted.map(looseLyricName).filter(Boolean))];
  if (!req.length) return null;
  const cand = [...new Set(candidateNames.map(looseLyricName).filter(Boolean))];
  if (!cand.length) return 0;
  let total = 0;
  for (const r of req) {
    let best = 0;
    for (const c of cand) {
      if (r === c) {
        best = 1;
        break;
      }
      const shorter = Math.min(r.length, c.length);
      if (shorter >= 2 && (r.includes(c) || c.includes(r))) best = Math.max(best, 0.6);
    }
    total += best;
  }
  return total / req.length;
}

const lyricCandidateArtists = (c) =>
  (c.ar || c.artists || []).map((a) => (typeof a === "string" ? a : a?.name || "")).filter(Boolean);

function lyricSameRecording(a, b) {
  const ta = looseLyricName(a.name);
  const tb = looseLyricName(b.name);
  if (!ta || ta !== tb) return false;
  const sig = (c) => lyricCandidateArtists(c).map(looseLyricName).filter(Boolean).sort().join("|");
  const sa = sig(a);
  return !!sa && sa === sig(b);
}

// YesPlayMusic 3.2.0 独立歌词源：按 标题 + 主歌手 搜索，再用标题、歌手、专辑和时长差打分。
export async function lookupLyrics({ title, artists, album, duration } = {}) {
  const titleText = typeof title === "string" ? title.trim() : "";
  if (!titleText) return null;
  const wantedArtists = (Array.isArray(artists) ? artists : artists ? [artists] : [])
    .map((a) => (typeof a === "string" ? a : a?.name || ""))
    .map((s) => s.trim())
    .filter(Boolean);
  const albumText = typeof album === "string" ? album.trim() : "";
  const durationMs = Number(duration) > 0 ? Number(duration) : 0;
  const primary = wantedArtists[0] || "";
  const query = primary ? `${titleText} ${primary}` : titleText;
  const r = await api("/api/cloudsearch/pc", { s: query, type: 1, limit: 10, offset: 0, total: true });
  const songs = (r.result?.songs || []).filter((c) => c && c.id);
  const scored = [];
  songs.forEach((c, index) => {
    const titleScore = lyricTitleScore(titleText, c.name);
    if (titleScore <= 0) return;
    let score = titleScore;
    if (wantedArtists.length) {
      const match = lyricArtistsScore(wantedArtists, lyricCandidateArtists(c));
      if (!match) return; // 歌手完全对不上，标题相同也不可信
      score += 80 * match;
    }
    const candAlbum = looseLyricName(c.al?.name || c.album?.name || "");
    const wantAlbum = looseLyricName(albumText);
    if (wantAlbum && candAlbum) {
      if (candAlbum === wantAlbum) score += 20;
      else if (candAlbum.includes(wantAlbum) || wantAlbum.includes(candAlbum)) score += 8;
    }
    const candDuration = Number(c.dt ?? c.duration ?? 0) || 0;
    if (durationMs > 0 && candDuration > 0) {
      const diff = Math.abs(candDuration - durationMs);
      if (diff > 10000) return; // 传入时长且候选差超过 10 秒：不作为匹配
      score += 20 * (1 - diff / 10000);
    }
    const threshold = wantedArtists.length ? 120 : 90;
    if (score < threshold) return;
    scored.push({ score, cand: c, index });
  });
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const best = scored[0];
  if (scored.length > 1) {
    const second = scored[1];
    // 分数接近且不是同一录音（不同歌手/不同曲目）视为含糊匹配，宁可不返回也不配错歌词。
    if (second.score >= best.score - 5 && !lyricSameRecording(best.cand, second.cand)) return null;
  }
  const result = await lyrics({ id: best.cand.id });
  const hasLines = Array.isArray(result?.lines) && result.lines.length > 0;
  if (!result || (!result.lrc && !result.translation && !hasLines)) return null;
  return result;
}

export async function similar({ id }) {
  const r = await api("/api/v1/discovery/simiSong", { songid: id, limit: 50, offset: 0 });
  return (r.songs || []).map((s) => trackOf(s)).filter(Boolean);
}

const SIMI_SEEN_LIMIT = 5000;
const SIMI_SESSION_LIMIT = 32;
const simiSessions = new Map();
let simiActiveRoot = "";

function newSimiSession(root) {
  return { root: String(root), current: String(root), seen: new Set() };
}

export async function station({ id, seed } = {}) {
  if (id === "fm") {
    await myId();
    const r = await api("/api/v1/radio/get");
    return { tracks: (r.data || []).map((s) => trackOf(s)).filter(Boolean), more: true };
  }
  if (id !== "simi") return { tracks: [] };
  let session = null;
  if (seed !== undefined && seed !== null && String(seed) !== "") {
    const key = String(seed);
    for (const candidate of simiSessions.values()) {
      if (candidate.root === key || candidate.current === key) {
        session = candidate;
        break;
      }
    }
    if (!session) {
      session = newSimiSession(key);
      simiSessions.set(session.root, session);
      while (simiSessions.size > SIMI_SESSION_LIMIT) simiSessions.delete(simiSessions.keys().next().value);
    }
  } else {
    session = simiActiveRoot ? simiSessions.get(simiActiveRoot) : null;
  }
  if (!session) return { tracks: [], more: false };
  simiActiveRoot = session.root;
  const curSeed = session.current;
  const r = await api("/api/v1/discovery/simiSong", { songid: curSeed, limit: 50, offset: 0 });
  const raw = (r.songs || []).map((s) => trackOf(s)).filter(Boolean);
  if (raw.length) session.current = String(raw[raw.length - 1].id);
  const fresh = [];
  for (const tr of raw) {
    if (session.seen.has(tr.id)) continue;
    if (session.seen.size >= SIMI_SEEN_LIMIT) session.seen.delete(session.seen.values().next().value);
    session.seen.add(tr.id);
    fresh.push(tr);
  }
  return { tracks: fresh, more: fresh.length > 0 };
}

function clampDialogText(text, maxLen) {
  const s = String(text || "");
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatSongWiki({ wiki, creators, albumData }) {
  const lines = [];
  const blocks = wiki?.data?.blocks || [];
  const basic = blocks.find((b) => b && b.code === "SONG_PLAY_ABOUT_SONG_BASIC");
  if (basic) {
    for (const c of basic.creatives || []) {
      const type = c?.creativeType;
      if (type === "songTag") {
        const val = (c.resources || []).map((r) => r?.uiElement?.mainTitle?.title).filter(Boolean).join(" / ");
        if (val) lines.push(`${t("Genre")}: ${val}`);
      } else if (type === "songBizTag") {
        const val = (c.resources || []).map((r) => r?.uiElement?.mainTitle?.title).filter(Boolean).join(" / ");
        if (val) lines.push(`${t("Tags")}: ${val}`);
      } else if (type === "language") {
        const val = c.uiElement?.textLinks?.[0]?.text || "";
        if (val) lines.push(`${t("Language")}: ${val}`);
      } else if (type === "bpm") {
        const val = c.uiElement?.textLinks?.[0]?.text || "";
        if (val) lines.push(`BPM: ${val}`);
      } else if (type === "entertainment") {
        const val = (c.resources || []).map((r) => r?.uiElement?.mainTitle?.title).filter(Boolean).join(" / ");
        if (val) lines.push(`${t("Featured in")}: ${val}`);
      } else if (type === "songAward") {
        const items = (c.resources || []).map((r) => r?.uiElement?.mainTitle?.title).filter(Boolean).join(" / ");
        const total = c.uiElement?.buttons?.[0]?.text || "";
        if (items) lines.push(`${t("Awards")}: ${total ? `${items} (${total})` : items}`);
      }
    }
  }
  const memory = blocks.find((b) => b && b.code === "SONG_PLAY_ABOUT_MUSIC_MEMORY");
  if (memory) {
    const resources = (memory.creatives || []).flatMap((c) => c?.resources || []);
    const first = resources.find((r) => r?.resourceType === "FIRST_LISTEN")?.resourceExt?.musicFirstListenDto;
    const total = resources.find((r) => r?.resourceType === "TOTAL_PLAY")?.resourceExt?.musicTotalPlayDto;
    if (first?.date) {
      const meta = [first.date, first.season, first.period].filter(Boolean).join(" · ");
      lines.push(`${t("First listened")}: ${meta}`);
    }
    if (total?.playCount > 0) {
      lines.push(`${t("Total plays")}: ${total.playCount}${total.text ? ` (${total.text})` : ""}`);
    }
  }
  const roles = (creators?.data?.songCreatorsRoleVos || [])
    .map((role) => {
      const names = (role?.creatorMetaVOS || []).map((m) => m?.artistName).filter(Boolean);
      return names.length && role?.roleName ? `${role.roleName}: ${names.join("、")}` : "";
    })
    .filter(Boolean);
  if (roles.length) {
    if (lines.length) lines.push("");
    lines.push(`${t("Credits")}:`);
    lines.push(...roles.slice(0, 8));
  }
  const desc = String(albumData?.album?.description || "").trim();
  if (desc) {
    if (lines.length) lines.push("");
    lines.push(`${t("Album description")}: ${desc}`);
  }
  return lines.join("\n").trim();
}

// 曲目右键菜单：必须同步返回，不能发网络请求。
export function trackMenu({ track, playlist } = {}) {
  return [
    { id: "song_wiki", title: t("Song info & wiki") },
    { id: "simi_radio", title: t("Similar songs radio") },
    { id: "intelligence", title: t("Heart Mode") },
    { id: "copy_url", title: t("Copy NetEase link") },
  ];
}

export async function menuAction({ id, track, playlist } = {}) {
  if (id === "song_wiki") {
    const songId = track?.id;
    if (!songId) return { toast: t("No song info available") };
    const [wiki, creators, albumData] = await Promise.all([
      api("/api/song/play/about/block/page", { songId: Number(songId) }).catch(() => null),
      api("/api/song/creators", { songId: Number(songId) }).catch(() => null),
      track?.album?.id ? api(`/api/v1/album/${track.album.id}`).catch(() => null) : null,
    ]);
    const text = formatSongWiki({ wiki, creators, albumData });
    if (!text) return { toast: t("No song info available") };
    const title = clampDialogText(track?.name || t("Song info & wiki"), 80);
    const message = clampDialogText(text, 1000);
    if (host.ui?.dialog) {
      await host.ui.dialog({ title, message, confirmText: clampDialogText(t("OK"), 24), cancelText: clampDialogText(t("Close"), 24) });
      return null;
    }
    return { toast: clampDialogText(message, 120) };
  }
  if (id === "simi_radio") return { station: { id: "simi", seed: String(track?.id ?? "") } };
  if (id === "copy_url") {
    return { copy: track?.url || `https://music.163.com/song?id=${track?.id ?? ""}`, toast: t("Link copied") };
  }
  if (id === "intelligence") {
    const uid = await myId();
    const unavailable = { toast: t("Heart Mode is unavailable for this song") };
    if (!track || track.id === undefined || track.id === null || track.id === "") return unavailable;
    try {
      const fav = (await rawPlaylists(uid)).find((p) => p && p.specialType === 5);
      if (!fav) return unavailable;
      const r = await api("/api/playmode/intelligence/list", {
        songId: Number(track.id),
        type: "fromPlayOne",
        playlistId: Number(fav.id),
        startMusicId: Number(track.id),
        count: 30,
      });
      let data = r?.data;
      if (data && !Array.isArray(data)) data = Array.isArray(data.list) ? data.list : Array.isArray(data.songs) ? data.songs : [data];
      const songs = (Array.isArray(data) ? data : []).map((item) => item?.songInfo || item?.song || item).filter(Boolean);
      const tracks = songs.map((s) => trackOf(s, s.privilege)).filter(Boolean);
      if (!tracks.length) return unavailable;
      return { tracks, name: t("Heart Mode") };
    } catch {
      return unavailable;
    }
  }
  return null;
}

export async function dislike({ id, station: scene } = {}) {
  await myId();
  if (scene === "fm") {
    await api("/api/radio/trash/add", { songId: id, alg: "RT", time: 25 });
    return;
  }
  try {
    await api("/api/v2/discovery/recommend/dislike", { resId: String(id), resType: 4, sceneType: 1 });
  } catch {
    await api("/api/radio/trash/add", { songId: id, alg: "RT", time: 25 });
  }
}

// ── 评论 ──

function commentOf(c) {
  const reply = (c.beReplied || [])[0];
  return {
    id: String(c.commentId),
    text: c.content || "",
    user: c.user
      ? {
          id: String(c.user.userId),
          name: c.user.nickname || "",
          imageUrl: img(c.user.avatarUrl, 100),
          images: imagesOf(c.user.avatarUrl),
        }
      : undefined,
    time: c.time,
    likes: c.likedCount,
    liked: c.liked === true,
    replyTo: reply ? { id: idOf(reply.beRepliedCommentId), user: { name: reply.user?.nickname || "" }, text: reply.content || "" } : undefined,
  };
}

// 最新评论深翻页游标：`${歌曲 id}:${下一页 offset}` → 上一页最后一条评论的 time。
const commentCursors = new Map();

function clearCommentCursors(id) {
  const prefix = `${id}:`;
  for (const key of [...commentCursors.keys()]) {
    if (key.startsWith(prefix)) commentCursors.delete(key);
  }
}

function rememberCommentCursor(id, nextOffset, cursor) {
  if (cursor === undefined || cursor === null || cursor === "") return;
  if (typeof cursor === "number" && !Number.isFinite(cursor)) return;
  const key = `${id}:${nextOffset}`;
  // 重新插入让刚用过的游标排到队尾，超出上限时淘汰最旧的。
  commentCursors.delete(key);
  commentCursors.set(key, cursor);
  while (commentCursors.size > COMMENT_CURSOR_LIMIT) {
    const oldest = commentCursors.keys().next().value;
    commentCursors.delete(oldest);
  }
}

export async function comments({ id, sort = "hot", offset = 0 }) {
  const limit = 30;
  const cursorKey = `${id}:${sort}:${offset}`;
  if (offset === 0) clearCommentCursors(`${id}:${sort}`);
  const cursor = offset > 0 ? String(commentCursors.get(cursorKey) ?? commentCursors.get(`${id}:${offset}`) ?? "0") : "0";
  // 优先走网易云新版 /api/v2/resource/comments（参考 Melodia，sortType: 2 最热 / 3 最新）；异常时回退老版 v1。
  try {
    const pageNo = Math.floor(offset / limit) + 1;
    const sortType = sort === "hot" ? 2 : 3;
    const r = await api("/api/v2/resource/comments", {
      threadId: `R_SO_4_${id}`,
      pageNo,
      pageSize: limit,
      sortType,
      cursor,
    });
    if (r && r.data && Array.isArray(r.data.comments)) {
      const raw = r.data.comments;
      const nextCursor = r.data.cursor !== undefined && r.data.cursor !== null ? String(r.data.cursor) : "";
      if (raw.length && nextCursor) {
        const nextOffset = offset + raw.length;
        rememberCommentCursor(`${id}:${sort}`, nextOffset, nextCursor);
        if (nextOffset !== offset + limit) rememberCommentCursor(`${id}:${sort}`, offset + limit, nextCursor);
      }
      return {
        comments: raw.map(commentOf),
        total: r.data.totalCount ?? r.total,
        more: !!r.data.hasMore,
      };
    }
  } catch (e) {
    if (e?.code === "signIn") throw e;
  }
  if (sort === "hot") {
    const r = await api(`/api/v1/resource/hotcomments/R_SO_4_${id}`, { rid: id, limit, offset, beforeTime: 0 });
    return { comments: (r.hotComments || []).map(commentOf), total: r.total, more: !!r.hasMore };
  }
  // 最新评论回退：首页传 beforeTime=0 并刷新该歌曲的游标；后续页用上一页最后一条评论的 time。
  if (offset === 0) clearCommentCursors(id);
  const beforeTime = offset > 0 ? Number(commentCursors.get(`${id}:${offset}`) ?? 0) || 0 : 0;
  const r = await api(`/api/v1/resource/comments/R_SO_4_${id}`, { rid: id, limit, offset, beforeTime });
  const raw = r.comments || [];
  if (raw.length) {
    const lastTime = raw[raw.length - 1].time;
    const nextOffset = offset + raw.length;
    rememberCommentCursor(id, nextOffset, lastTime);
    if (nextOffset !== offset + limit) rememberCommentCursor(id, offset + limit, lastTime);
  }
  return { comments: raw.map(commentOf), total: r.total, more: !!r.more };
}

export async function postComment({ id, text, replyTo }) {
  await myId();
  const threadId = `R_SO_4_${id}`;
  const r = replyTo
    ? await api("/api/resource/comments/reply", { threadId, content: text, commentId: replyTo })
    : await api("/api/resource/comments/add", { threadId, content: text });
  return r.comment ? commentOf(r.comment) : null;
}

export async function likeComment({ id, commentId, on }) {
  await myId();
  await api(`/api/v1/comment/${on ? "like" : "unlike"}`, { threadId: `R_SO_4_${id}`, commentId });
}
