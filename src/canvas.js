"use strict";
// Software canvas, PNG output and pixel fonts shared by the renderers.
const fs = require("fs");
const png = require("./png");

const imgCache = new Map();
function loadImage(file) {
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const key = file + "|" + st.mtimeMs;
  if (!imgCache.has(key)) {
    try { imgCache.set(key, png.decode(fs.readFileSync(file))); } catch { imgCache.set(key, null); }
  }
  return imgCache.get(key);
}

function hexToRgb(hex) {
  const n = parseInt(String(hex || "#000000").replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

class Canvas {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Uint8Array(w * h * 4); }
  fill(rgb, a = 255) { for (let i = 0; i < this.w * this.h; i++) this.blend(i * 4, rgb[0], rgb[1], rgb[2], a); }
  blend(o, r, g, b, a) {
    if (a <= 0) return;
    const d = this.d;
    if (a >= 255) { d[o] = r; d[o + 1] = g; d[o + 2] = b; d[o + 3] = 255; return; }
    const al = a / 255, da = d[o + 3] / 255, oa = al + da * (1 - al);
    if (oa <= 0) return;
    d[o] = Math.round((r * al + d[o] * da * (1 - al)) / oa);
    d[o + 1] = Math.round((g * al + d[o + 1] * da * (1 - al)) / oa);
    d[o + 2] = Math.round((b * al + d[o + 2] * da * (1 - al)) / oa);
    d[o + 3] = Math.round(oa * 255);
  }
  px(x, y, rgb, a = 255) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.blend((y * this.w + x) * 4, rgb[0], rgb[1], rgb[2], a);
  }
  rect(x, y, w, h, rgb, a = 255) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.floor(x + w)), y1 = Math.min(this.h, Math.floor(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.blend((yy * this.w + xx) * 4, rgb[0], rgb[1], rgb[2], a);
  }
  outline(x, y, w, h, rgb, a = 255) {
    this.rect(x, y, w, 1, rgb, a); this.rect(x, y + h - 1, w, 1, rgb, a);
    this.rect(x, y + 1, 1, h - 2, rgb, a); this.rect(x + w - 1, y + 1, 1, h - 2, rgb, a);
  }
  /** Draw a region of an image. flips: bit0 = X, bit1 = Y. dw/dh scale the region. */
  image(img, sx, sy, sw, sh, dx, dy, flips = 0, alpha = 1, dw = sw, dh = sh) {
    for (let y = 0; y < dh; y++) {
      const ty = Math.floor(dy + y);
      if (ty < 0 || ty >= this.h) continue;
      let syy = Math.floor((y * sh) / dh); if (flips & 2) syy = sh - 1 - syy;
      for (let x = 0; x < dw; x++) {
        const tx = Math.floor(dx + x);
        if (tx < 0 || tx >= this.w) continue;
        let sxx = Math.floor((x * sw) / dw); if (flips & 1) sxx = sw - 1 - sxx;
        const ix = sx + sxx, iy = sy + syy;
        if (ix < 0 || iy < 0 || ix >= img.width || iy >= img.height) continue;
        const so = (iy * img.width + ix) * 4;
        this.blend((ty * this.w + tx) * 4, img.data[so], img.data[so + 1], img.data[so + 2], img.data[so + 3] * alpha);
      }
    }
  }
  scaled(f) {
    const w = Math.max(1, Math.round(this.w * f)), h = Math.max(1, Math.round(this.h * f));
    const c = new Canvas(w, h);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(this.h - 1, Math.floor(y / f));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(this.w - 1, Math.floor(x / f));
        const so = (sy * this.w + sx) * 4, o = (y * w + x) * 4;
        c.d[o] = this.d[so]; c.d[o + 1] = this.d[so + 1]; c.d[o + 2] = this.d[so + 2]; c.d[o + 3] = this.d[so + 3];
      }
    }
    return c;
  }
  blit(src, dx, dy) {
    for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
      const tx = dx + x, ty = dy + y;
      if (tx < 0 || ty < 0 || tx >= this.w || ty >= this.h) continue;
      const so = (y * src.w + x) * 4;
      this.blend((ty * this.w + tx) * 4, src.d[so], src.d[so + 1], src.d[so + 2], src.d[so + 3]);
    }
  }
  toPng() { return png.encode(this.w, this.h, this.d); }
}

// 3x5 digit font for grid coordinates
const FONT = {
  0: "111101101101111", 1: "010110010010111", 2: "111001111100111", 3: "111001111001111", 4: "101101111001001",
  5: "111100111001111", 6: "111100111101111", 7: "111001001001001", 8: "111101111101111", 9: "111101111001111", "-": "000000111000000",
};
function text(c, str, x, y, rgb, s = 1) {
  for (const ch of String(str)) {
    const g = FONT[ch];
    if (g) for (let i = 0; i < 15; i++) if (g[i] === "1") c.rect(x + (i % 3) * s, y + Math.floor(i / 3) * s, s, s, rgb);
    x += 4 * s;
  }
}


// 5x7 font for entity labels (upper case; lower case is drawn as upper case)
const F5 = (() => {
  const g = {
    A: "01110100011000111111100011000110001", B: "11110100011000111110100011000111110", C: "01110100011000010000100001000101110",
    D: "11110100011000110001100011000111110", E: "11111100001000011110100001000011111", F: "11111100001000011110100001000010000",
    G: "01110100011000010111100011000101111", H: "10001100011000111111100011000110001", I: "01110001000010000100001000010001110",
    J: "00111000100001000010000101001001100", K: "10001100101010011000101001001010001", L: "10000100001000010000100001000011111",
    M: "10001110111010110101100011000110001", N: "10001100011100110101100111000110001", O: "01110100011000110001100011000101110",
    P: "11110100011000111110100001000010000", Q: "01110100011000110001101011001001101", R: "11110100011000111110101001001010001",
    S: "01111100001000001110000010000111110", T: "11111001000010000100001000010000100", U: "10001100011000110001100011000101110",
    V: "10001100011000110001100010101000100", W: "10001100011000110101101011010101010", X: "10001100010101000100010101000110001",
    Y: "10001100010101000100001000010000100", Z: "11111000010001000100010001000011111",
    0: "01110100011001110101110011000101110", 1: "00100011000010000100001000010001110", 2: "01110100010000100010001000100011111",
    3: "11111000100010000010000011000101110", 4: "00010001100101010010111110001000010", 5: "11111100001111000001000011000101110",
    6: "00110010001000011110100011000101110", 7: "11111000010001000100010000100001000", 8: "01110100011000101110100011000101110",
    9: "01110100011000101111000010001001100", _: "00000000000000000000000000000011111", "-": "00000000000000011111000000000000000",
    "=": "00000000001111100000111110000000000", ":": "00000011000110000000011000110000000", ".": "00000000000000000000000000110001100",
    ",": "00000000000000000000011000010001000", "/": "00000000010001000100010001000000000", "#": "01010010101111101010111110101001010",
    "?": "01110100010000100010001000000000100", "(": "00010001000100001000010000010000010", ")": "01000001000001000010000100010001000",
    "+": "00000001000010011111001000010000000", " ": "00000000000000000000000000000000000",
  };
  return g;
})();
function label(c, str, x, y, rgb, s = 1) {
  for (const ch of String(str).toUpperCase()) {
    const g = F5[ch] || F5["?"];
    for (let i = 0; i < 35; i++) if (g[i] === "1") c.rect(x + (i % 5) * s, y + Math.floor(i / 5) * s, s, s, rgb);
    x += 6 * s;
  }
}
const labelWidth = (str, s = 1) => String(str).length * 6 * s - s;


/** Entity names above their boxes, on a dark tag, nudged up when they would overlap another label. */
function drawLabels(c, labels, scale) {
  const s = Math.max(c.w, c.h) >= 900 ? 2 : 1;
  const h = 7 * s + 2 * s, placed = [];
  const hit = (a) => placed.some((b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
  for (const l of labels) {
    const w = labelWidth(l.text, s) + 2 * s;
    const cx = (l.x + l.w / 2) * scale;
    const r = { x: Math.round(Math.min(Math.max(0, cx - w / 2), c.w - w)), y: Math.round(l.y * scale) - h - s, w, h };
    for (let i = 0; i < 6 && hit(r); i++) r.y -= h + s;
    if (r.y < 0) { r.y = Math.round((l.y + l.h) * scale) + s; while (hit(r) && r.y < c.h) r.y += h + s; }
    if (r.y + h > c.h) r.y = c.h - h;
    placed.push(r);
    c.rect(r.x, r.y, r.w, r.h, [16, 16, 24], 200);
    c.rect(r.x, r.y + r.h - s, r.w, s, l.col, 255);
    label(c, l.text, r.x + s, r.y + s, [255, 255, 255], s);
  }
}

module.exports = { Canvas, loadImage, hexToRgb, text, label, labelWidth, drawLabels };
