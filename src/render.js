"use strict";
// Software renderer for Tiled maps (orthogonal, isometric, staggered and hexagonal),
// so an AI assistant can see the map it is editing.
const path = require("path");
const { Canvas, loadImage, hexToRgb, text, drawLabels , label } = require("./canvas");
const { eff } = require("./tmx");

function argb(hex, fallback) {
  if (!hex) return fallback;
  const h = String(hex).replace("#", "");
  if (h.length === 8) return { rgb: hexToRgb("#" + h.slice(2)), a: parseInt(h.slice(0, 2), 16) };
  return { rgb: hexToRgb("#" + h), a: 255 };
}

/** Where a tile's image comes from: { img, sx, sy, w, h } or null. */
function tileImage(tm, t, missing) {
  const ts = t.ts;
  if (!ts) { if (t.ref && t.ref.source) missing.add(t.ref.source); return null; }
  if (ts.isCollection) {
    const tile = ts.tiles.get(t.local);
    if (!tile || !tile.image) return null;
    const file = path.resolve(ts.dir, tile.image.source);
    const img = loadImage(file);
    if (!img) { missing.add(tile.image.source); return null; }
    const r = tile.imageRect;
    return r && r.w ? { img, sx: r.x, sy: r.y, w: r.w, h: r.h } : { img, sx: 0, sy: 0, w: img.width, h: img.height };
  }
  const file = path.resolve(ts.dir, ts.image.source);
  const img = loadImage(file);
  if (!img) { missing.add(ts.image.source); return null; }
  const cols = ts.columns || Math.max(1, Math.floor((img.width - ts.margin * 2 + ts.spacing) / (ts.tilewidth + ts.spacing)));
  const id = animatedId(ts, t.local);
  const sx = ts.margin + (id % cols) * (ts.tilewidth + ts.spacing);
  const sy = ts.margin + Math.floor(id / cols) * (ts.tileheight + ts.spacing);
  return { img, sx, sy, w: ts.tilewidth, h: ts.tileheight };
}
const animatedId = (ts, id) => {
  const tile = ts.tiles.get(id);
  return tile && tile.animation && tile.animation.length ? tile.animation[0].tileid : id;
};

/** Draw an image region with Tiled's flips: diagonal (swap axes) first, then horizontal, vertical. */
function blitTile(c, src, dx, dy, dw, dh, fl, alpha) {
  const { img, sx, sy, w: sw, h: sh } = src;
  const W = Math.round(dw), H = Math.round(dh);
  for (let Y = 0; Y < H; Y++) {
    const ty = Math.floor(dy) + Y;
    if (ty < 0 || ty >= c.h) continue;
    for (let X = 0; X < W; X++) {
      const tx = Math.floor(dx) + X;
      if (tx < 0 || tx >= c.w) continue;
      let u = X, v = Y;
      if (fl.flipH) u = W - 1 - u;
      if (fl.flipV) v = H - 1 - v;
      let px, py;
      if (fl.flipD) { px = Math.floor((v * sw) / H); py = Math.floor((u * sh) / W); }
      else { px = Math.floor((u * sw) / W); py = Math.floor((v * sh) / H); }
      const ix = sx + px, iy = sy + py;
      if (ix < 0 || iy < 0 || ix >= img.width || iy >= img.height) continue;
      const so = (iy * img.width + ix) * 4;
      c.blend((ty * c.w + tx) * 4, img.data[so], img.data[so + 1], img.data[so + 2], img.data[so + 3] * alpha);
    }
  }
}

/** Geometry for each orientation: cell -> pixel position of the cell's top-left (its bounding box). */
function geometry(m, b) {
  const tw = m.tilewidth, th = m.tileheight;
  const o = m.orientation;
  if (o === "isometric") {
    const W = (b.w + b.h) * tw / 2, H = (b.w + b.h) * th / 2;
    const ox = b.h * tw / 2;
    return {
      W, H,
      cell: (x, y) => ({ x: (x - b.x - (y - b.y)) * tw / 2 + ox - tw / 2, y: (x - b.x + (y - b.y)) * th / 2 }),
      px: (x, y) => { const tx = x / th - b.x, ty = y / th - b.y; return { x: (tx - ty) * tw / 2 + ox, y: (tx + ty) * th / 2 }; },
    };
  }
  if (o === "staggered" || o === "hexagonal") {
    const side = o === "hexagonal" ? m.hexsidelength || 0 : 0;
    const axisX = m.staggeraxis === "x";
    const odd = (m.staggerindex || "odd") === "odd";
    if (!axisX) {
      const rowH = (th + side) / 2, W = b.w * tw + tw / 2, H = b.h * rowH + (th - rowH);
      const shifted = (y) => ((((y % 2) + 2) % 2 === 1) === odd);
      return { W, H, cell: (x, y) => ({ x: (x - b.x) * tw + (shifted(y) ? tw / 2 : 0), y: (y - b.y) * rowH }), px: (x, y) => ({ x: x - b.x * tw, y: y - b.y * rowH }) };
    }
    const colW = (tw + side) / 2, W = b.w * colW + (tw - colW), H = b.h * th + th / 2;
    const shifted = (x) => ((((x % 2) + 2) % 2 === 1) === odd);
    return { W, H, cell: (x, y) => ({ x: (x - b.x) * colW, y: (y - b.y) * th + (shifted(x) ? th / 2 : 0) }), px: (x, y) => ({ x: x - b.x * colW, y: y - b.y * th }) };
  }
  return { W: b.w * tw, H: b.h * th, cell: (x, y) => ({ x: (x - b.x) * tw, y: (y - b.y) * th }), px: (x, y) => ({ x: x - b.x * tw, y: y - b.y * th }) };
}

function mapBounds(tm) {
  const m = tm.m;
  if (!m.infinite) return { x: 0, y: 0, w: m.width, h: m.height };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const l of tm.allLayers()) {
    if (l.type !== "tilelayer" || !l.cells.size) continue;
    const b = tm.bounds(l);
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  if (x0 === Infinity) return { x: 0, y: 0, w: m.width, h: m.height };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function visibleChain(tm, l) {
  let op = l.opacity, x = l.offsetx || 0, y = l.offsety || 0, vis = l.visible;
  for (let p = tm.parentOf(l); p; p = tm.parentOf(p)) { op *= p.opacity; x += p.offsetx || 0; y += p.offsety || 0; vis = vis && p.visible; }
  return { op, x, y, vis };
}

function drawTileLayer(c, tm, l, geo, b, missing, opts, ch) {
  const m = tm.m;
  const order = [];
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) order.push([x, y]);
  for (const [x, y] of order) {
    const gid = tm.cell(l, x, y);
    if (!gid) continue;
    const t = tm.tileOf(gid);
    if (!t) continue;
    const src = tileImage(tm, t, missing);
    const p = geo.cell(x, y);
    const off = (t.ts && t.ts.tileoffset) || { x: 0, y: 0 };
    if (!src) {
      c.rect(p.x + ch.x, p.y + ch.y, m.tilewidth, m.tileheight, [255, 0, 255], 120 * ch.op);
      continue;
    }
    let w = src.w, h = src.h;
    if (t.flipD) [w, h] = [h, w];
    if (t.ts && t.ts.tilerendersize === "grid") { w = m.tilewidth; h = m.tileheight; }
    // tiles are drawn with their bottom-left corner on the cell's bottom-left corner
    const dx = p.x + off.x + ch.x;
    const dy = p.y + m.tileheight - h + off.y + ch.y;
    blitTile(c, src, dx, dy, w, h, t, ch.op);
  }
}

function polyPoints(o, geo) {
  const rot = ((eff(o, "rotation") || 0) * Math.PI) / 180;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const tf = (px, py) => geo.px(o.x + px * cos - py * sin, o.y + px * sin + py * cos);
  const shape = eff(o, "shape") || "rectangle";
  const w = eff(o, "width") || 0, h = eff(o, "height") || 0;
  if (shape === "polygon" || shape === "polyline") return { pts: eff(o, "points").map(([x, y]) => tf(x, y)), closed: shape === "polygon" };
  if (shape === "ellipse" || shape === "capsule") {
    const pts = [];
    for (let i = 0; i < 32; i++) { const a = (i / 32) * Math.PI * 2; pts.push(tf(w / 2 + (Math.cos(a) * w) / 2, h / 2 + (Math.sin(a) * h) / 2)); }
    return { pts, closed: true };
  }
  return { pts: [tf(0, 0), tf(w, 0), tf(w, h), tf(0, h)], closed: true };
}

function line(c, a, b, rgb, alpha) {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))));
  for (let i = 0; i <= n; i++) c.px(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n, rgb, alpha);
}

function fillPoly(c, pts, rgb, alpha) {
  let y0 = Infinity, y1 = -Infinity;
  for (const p of pts) { y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(c.h - 1, Math.ceil(y1)); y++) {
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if ((a.y <= y + 0.5 && b.y > y + 0.5) || (b.y <= y + 0.5 && a.y > y + 0.5)) xs.push(a.x + ((y + 0.5 - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) c.rect(Math.round(xs[i]), y, Math.round(xs[i + 1]) - Math.round(xs[i]), 1, rgb, alpha);
  }
}

function objectLabel(o) {
  const name = eff(o, "name"), cls = eff(o, "type");
  const s = [name, cls && cls !== name ? cls : null].filter(Boolean).join(" ") || `#${o.id}`;
  return s.length > 24 ? s.slice(0, 23) + "." : s;
}

function drawObjectLayer(c, tm, l, geo, missing, opts, ch, labels) {
  const col = argb(l.color, { rgb: [160, 160, 164], a: 255 });
  const objs = l.draworder === "index" ? l.objects : [...l.objects].sort((a, b) => a.y - b.y);
  for (const o of objs) {
    if (eff(o, "visible") === false) continue;
    const shape = eff(o, "shape") || "rectangle";
    const gid = eff(o, "gid") || (o._tpl && o._tpl.object.gid && !o._own.has("gid") ? o._tpl.object.gid : 0);
    let box;
    if (gid) {
      // tile object: x,y is the bottom-left corner (orthogonal)
      let t = tm.tileOf(gid);
      if (o._tpl && !o._own.has("gid") && o._tpl.tileset) {
        const ref = o._tpl.tileset, id = (gid & 0x0fffffff) - ref.firstgid;
        t = { ref, ts: ref.ts, local: id, flipH: !!(gid & 0x80000000), flipV: !!(gid & 0x40000000), flipD: false };
      }
      const src = t && tileImage(tm, t, missing);
      const w = eff(o, "width") || (src ? src.w : tm.m.tilewidth), h = eff(o, "height") || (src ? src.h : tm.m.tileheight);
      const p = geo.px(o.x, o.y);
      const x = p.x + ch.x - (tm.m.orientation === "isometric" ? w / 2 : 0), y = p.y + ch.y - h;
      if (src) blitTile(c, src, x, y, w, h, t, ch.op * (eff(o, "opacity") ?? 1));
      else c.outline(Math.round(x), Math.round(y), Math.max(2, Math.round(w)), Math.max(2, Math.round(h)), col.rgb, 255);
      box = { x, y, w, h };
    } else if (shape === "point") {
      const p = geo.px(o.x, o.y);
      const x = p.x + ch.x, y = p.y + ch.y;
      c.rect(x - 3, y - 3, 7, 7, [0, 0, 0], 160);
      c.rect(x - 2, y - 2, 5, 5, col.rgb, 255);
      box = { x: x - 3, y: y - 3, w: 7, h: 7 };
    } else {
      const { pts, closed } = polyPoints(o, geo);
      const sh = pts.map((p) => ({ x: p.x + ch.x, y: p.y + ch.y }));
      if (closed && sh.length > 2) fillPoly(c, sh, col.rgb, 60 * ch.op);
      for (let i = 0; i < sh.length - (closed ? 0 : 1); i++) line(c, sh[i], sh[(i + 1) % sh.length], col.rgb, 255 * ch.op);
      const xs = sh.map((p) => p.x), ys = sh.map((p) => p.y);
      box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(1, Math.max(...xs) - Math.min(...xs)), h: Math.max(1, Math.max(...ys) - Math.min(...ys)) };
      if (shape === "text") {
        const t = eff(o, "text") || {};
        labels.push({ x: box.x, y: box.y, w: box.w, h: box.h, text: String(t.text || ""), px: t.pixelsize, col: hexToRgb((t.color || "#000000").slice(-6)), inside: true });
      }
    }
    // name tags for objects that have a name or class (anonymous decoration tiles stay unlabelled)
    if (opts.labels !== false && (eff(o, "name") || eff(o, "type") || !gid)) labels.push({ x: box.x, y: box.y, w: box.w, h: box.h, text: objectLabel(o), col: col.rgb });
  }
}

function drawImageLayer(c, tm, l, missing, ch) {
  if (!l.image || !l.image.source) return;
  const img = loadImage(path.resolve(tm.dir, l.image.source));
  if (!img) { missing.add(l.image.source); return; }
  const stepX = l.repeatx ? img.width : Infinity, stepY = l.repeaty ? img.height : Infinity;
  for (let y = ch.y; y < c.h; y += stepY) {
    for (let x = ch.x; x < c.w; x += stepX) {
      c.image(img, 0, 0, img.width, img.height, x, y, 0, ch.op);
      if (stepX === Infinity) break;
    }
    if (stepY === Infinity) break;
  }
}

function drawLayers(c, tm, layers, geo, b, missing, opts, labels) {
  for (const l of layers) {
    if (opts.layers && !opts.layers.includes(l.name) && !opts.layers.includes(tm.layerPath(l)) && l.type !== "group") continue;
    if (opts.hide && (opts.hide.includes(l.name) || opts.hide.includes(tm.layerPath(l)))) continue;
    const ch = visibleChain(tm, l);
    if (!ch.vis && !(opts.layers && (opts.layers.includes(l.name) || opts.layers.includes(tm.layerPath(l))))) continue;
    if (l.type === "tilelayer") drawTileLayer(c, tm, l, geo, b, missing, opts, ch);
    else if (l.type === "objectgroup" && opts.objects !== false) drawObjectLayer(c, tm, l, geo, missing, opts, ch, labels);
    else if (l.type === "imagelayer") drawImageLayer(c, tm, l, missing, ch);
    else if (l.type === "group") drawLayers(c, tm, l.layers, geo, b, missing, opts, labels);
  }
}

function addGrid(c, tm, b, scale) {
  const m = tm.m;
  const gw = m.tilewidth * scale, gh = m.tileheight * scale;
  const margin = 22;
  const out = new Canvas(c.w + margin, c.h + margin);
  out.fill([24, 24, 32]);
  out.image({ width: c.w, height: c.h, data: c.d }, 0, 0, c.w, c.h, margin, margin);
  const fine = Math.min(gw, gh) >= 6;
  const step = Math.min(gw, gh) >= 12 ? 5 : 10;
  for (let i = 0; i <= b.w; i++) {
    const x = b.x + i, major = x % 5 === 0;
    if (!major && !fine) continue;
    out.rect(margin + Math.round(i * gw), margin, 1, c.h, major ? [255, 255, 255] : [0, 0, 0], major ? 70 : 40);
    if (x % step === 0 && i < b.w) text(out, x, margin + Math.round(i * gw) + 2, 8, [220, 220, 230]);
  }
  for (let j = 0; j <= b.h; j++) {
    const y = b.y + j, major = y % 5 === 0;
    if (!major && !fine) continue;
    out.rect(margin, margin + Math.round(j * gh), c.w, 1, major ? [255, 255, 255] : [0, 0, 0], major ? 70 : 40);
    if (y % step === 0 && j < b.h) text(out, y, 2, margin + Math.round(j * gh) + 2, [220, 220, 230]);
  }
  return out;
}

function renderMap(tm, opts = {}) {
  const m = tm.m;
  const b = opts.region || mapBounds(tm);
  const geo = geometry(m, b);
  const extraH = Math.max(0, ...m.tilesets.filter((r) => r.ts).map((r) => r.ts.tileheight - m.tileheight));
  const W = Math.ceil(geo.W), H = Math.ceil(geo.H + extraH);
  if (W * H > 64e6) throw new Error(`The map is too big to render at once (${W}x${H}px). Render a region instead.`);
  const c = new Canvas(W, H);
  const bg = argb(m.backgroundcolor, null);
  if (bg) c.fill(bg.rgb, bg.a); else c.fill([40, 40, 48]);
  const shift = { x: 0, y: extraH };
  const geo2 = { ...geo, cell: (x, y) => { const p = geo.cell(x, y); return { x: p.x + shift.x, y: p.y + shift.y }; }, px: (x, y) => { const p = geo.px(x, y); return { x: p.x + shift.x, y: p.y + shift.y }; } };
  const missing = new Set(), labels = [];
  drawLayers(c, tm, m.layers, geo2, b, missing, opts, labels);
  const maxDim = Math.max(W, H);
  // a requested zoom is honoured up to a 4096px picture (bigger images are slow and most clients reject them)
  const scale = opts.scale > 0 ? Math.min(opts.scale, 4096 / maxDim) : (maxDim < 800 ? Math.max(1, Math.floor(1600 / maxDim)) : Math.min(1, 1600 / maxDim));
  let out = scale === 1 ? c : c.scaled(scale);
  // text objects: their text, clipped to the box (an approximation of the real font)
  for (const t of labels.filter((l) => l.inside)) {
    const sz = Math.max(1, Math.round((t.px || 16) * scale / 11));
    const maxChars = Math.max(1, Math.floor((t.w * scale - 4) / (6 * sz)));
    let y = Math.round(t.y * scale) + 2;
    for (const raw of t.text.split("\n")) {
      for (let i = 0; i < Math.max(raw.length, 1); i += maxChars) {
        if (y + 7 * sz > (t.y + t.h) * scale) break;
        label(out, raw.slice(i, i + maxChars), Math.round(t.x * scale) + 2, y, t.col, sz);
        y += 9 * sz;
      }
    }
  }
  if (labels.length && opts.labels !== false) drawLabels(out, labels.filter((l) => !l.inside), scale);
  const ortho = m.orientation === "orthogonal";
  if (opts.grid && ortho) out = addGrid(out, tm, b, scale);
  return { png: out.toPng(), width: out.w, height: out.h, scale, missingImages: [...missing], bounds: b, gridOffset: opts.grid && ortho ? 22 : 0 };
}

/** A tileset with its tile ids, so the assistant can pick tiles by looking. */
function renderTileset(tm, ref, opts = {}) {
  const ts = ref.ts;
  const missing = new Set();
  const count = tm.tileCount(ref);
  const cols = ts.isCollection ? Math.min(8, Math.max(1, count)) : ts.columns || 1;
  const rows = Math.ceil(count / cols);
  const cw = ts.isCollection ? Math.max(...[...ts.tiles.values()].map((t) => (t.image && t.image.width) || ts.tilewidth || 32)) : ts.tilewidth;
  const chh = ts.isCollection ? Math.max(...[...ts.tiles.values()].map((t) => (t.image && t.image.height) || ts.tileheight || 32)) : ts.tileheight;
  const auto = Math.max(1, Math.min(4, Math.floor(1400 / Math.max(cols * cw, 1))));
  const scale = opts.scale > 0 ? Math.max(1, Math.min(Math.round(opts.scale), Math.floor(4096 / Math.max(cols * cw, rows * chh, 1)) || 1)) : auto;
  const pad = 1;
  const c = new Canvas(cols * (cw * scale + pad) + pad, rows * (chh * scale + pad + 9) + pad);
  c.fill([30, 30, 38]);
  for (let id = 0; id < count; id++) {
    const x = pad + (id % cols) * (cw * scale + pad), y = pad + Math.floor(id / cols) * (chh * scale + pad + 9);
    const src = tileImage(tm, { ts, local: id, ref }, missing);
    c.rect(x, y, cw * scale, chh * scale, [50, 50, 60]);
    if (src) blitTile(c, { ...src, sx: src.sx, sy: src.sy }, x, y, src.w * scale, src.h * scale, {}, 1);
    text(c, id, x + 1, y + chh * scale + 2, [230, 230, 240]);
  }
  return { png: c.toPng(), width: c.w, height: c.h, columns: cols, count, missingImages: [...missing] };
}

module.exports = { renderMap, renderTileset, mapBounds };
