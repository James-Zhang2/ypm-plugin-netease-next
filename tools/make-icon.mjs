// 生成插件图标：256×256 PNG，深色圆角方块 + 红色双八分音符。纯 Node，无依赖。
// 用法：node make-icon.mjs <输出路径>
import fs from "node:fs";
import zlib from "node:zlib";

const SIZE = 256, SS = 4, N = SIZE * SS; // 4 倍超采样再缩小，边缘才平滑
const out = process.argv[2] || "icon.png";

// ── 形状（坐标按 256 的画布写，判断时换算到超采样坐标）──
const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = x < x0 + r ? x0 + r : x > x1 - r ? x1 - r : x;
  const cy = y < y0 + r ? y0 + r : y > y1 - r ? y1 - r : y;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
// 斜椭圆（符头）：中心 (cx,cy)，半轴 a、b，逆时针转 deg 度
const inEllipse = (x, y, cx, cy, a, b, deg) => {
  const t = (deg * Math.PI) / 180, dx = x - cx, dy = y - cy;
  const u = dx * Math.cos(t) + dy * Math.sin(t), v = -dx * Math.sin(t) + dy * Math.cos(t);
  return (u / a) ** 2 + (v / b) ** 2 <= 1;
};
// 凸四边形（符杠）
const inQuad = (x, y, pts) => {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 4];
    const c = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (c !== 0) { if (sign && Math.sign(c) !== sign) return false; sign = Math.sign(c); }
  }
  return true;
};

// 音符的几何：两个符头、两根符杆、一条斜的符杠
const head1 = [92, 180], head2 = [172, 162]; // 符头中心
const HA = 27, HB = 20, TILT = -22;          // 符头大小和倾斜
const stemW = 11;
const stem1x = head1[0] + HA - 8, stem2x = head2[0] + HA - 8; // 符杆贴在符头右侧
const top1 = 78, top2 = 60;                                   // 符杆顶端
const beamH = 26;
const note = (x, y) =>
  inEllipse(x, y, head1[0], head1[1], HA, HB, TILT) ||
  inEllipse(x, y, head2[0], head2[1], HA, HB, TILT) ||
  inRoundRect(x, y, stem1x, top1, stem1x + stemW, head1[1] - 4, 2) ||
  inRoundRect(x, y, stem2x, top2, stem2x + stemW, head2[1] - 4, 2) ||
  inQuad(x, y, [[stem1x, top1], [stem2x + stemW, top2], [stem2x + stemW, top2 + beamH], [stem1x, top1 + beamH]]);

// ── 渲染 ──
const big = new Float32Array(N * N * 4);
for (let j = 0; j < N; j++) {
  for (let i = 0; i < N; i++) {
    const x = (i + 0.5) / SS, y = (j + 0.5) / SS;
    const o = (j * N + i) * 4;
    if (!inRoundRect(x, y, 8, 8, 248, 248, 56)) continue; // 透明
    const t = (x + y) / (2 * SIZE);                       // 左上到右下的渐变
    if (note(x, y)) { big[o] = 255 + (226 - 255) * t; big[o + 1] = 84 + (38 - 84) * t; big[o + 2] = 92 + (52 - 92) * t; big[o + 3] = 1; continue; } // 红色音符
    big[o] = 50 + (24 - 50) * t;                          // 深灰底 #32343A → #18191D
    big[o + 1] = 52 + (25 - 52) * t;
    big[o + 2] = 58 + (29 - 58) * t;
    big[o + 3] = 1;
  }
}
// 缩小：按 alpha 加权平均
const px = Buffer.alloc(SIZE * SIZE * 4);
for (let j = 0; j < SIZE; j++) {
  for (let i = 0; i < SIZE; i++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dj = 0; dj < SS; dj++) for (let di = 0; di < SS; di++) {
      const o = ((j * SS + dj) * N + i * SS + di) * 4, w = big[o + 3];
      r += big[o] * w; g += big[o + 1] * w; b += big[o + 2] * w; a += w;
    }
    const o = (j * SIZE + i) * 4;
    if (a > 0) { px[o] = Math.round(r / a); px[o + 1] = Math.round(g / a); px[o + 2] = Math.round(b / a); }
    px[o + 3] = Math.round((a / (SS * SS)) * 255);
  }
}

// ── 写 PNG ──
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8 位 RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let j = 0; j < SIZE; j++) px.copy(raw, j * (SIZE * 4 + 1) + 1, j * SIZE * 4, (j + 1) * SIZE * 4);
fs.writeFileSync(out, Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]));
console.log(out, fs.statSync(out).size, "bytes");
