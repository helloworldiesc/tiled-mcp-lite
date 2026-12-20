"use strict";
// TMJ/TSJ/TJ (Tiled JSON) <-> the shared map model.
// The file is parsed into plain JSON and every model object keeps a link to its JSON
// object. Saving writes changed pieces back into that JSON the way Tiled's
// MapToVariantConverter does, then prints it with a port of Tiled's JsonWriter, so a map
// Tiled wrote comes back byte for byte where nothing changed (both ported from Tiled,
// BSD-licensed libtiled and the permissive qjsonparser JsonWriter; see NOTICE).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { g15 } = require("./gfmt");
const tmx = require("./tmx");

// ---------- JsonWriter port ----------
function escapeJson(s) {
  let out = "";
  for (const ch of String(s)) {
    const code = ch.codePointAt(0);
    if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "/") out += "\\/";
    else if (code > 127) {
      // QString works in UTF-16 code units
      for (const unit of code > 0xffff ? [Math.floor((code - 0x10000) / 0x400) + 0xd800, ((code - 0x10000) % 0x400) + 0xdc00] : [code]) out += "\\u" + unit.toString(16).padStart(4, "0");
    } else out += ch;
  }
  return out;
}
function numberText(n) {
  if (!Number.isFinite(n)) return "null";
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  return g15(n);
}
/** Stringify like Tiled: sorted keys, 4-space indent per level, arrays wrapped every `wrap` items. */
function stringify(value, { format = true, wrap = 0 } = {}) {
  const parts = [];
  const IND = "    ";
  const walk = (v, depth) => {
    if (Array.isArray(v)) {
      const indent = IND.repeat(depth);
      parts.push("[");
      for (let i = 0; i < v.length; i++) {
        if (i !== 0) {
          parts.push(",");
          if (format) parts.push(wrap && i % wrap === 0 ? "\n" + indent : " ");
        }
        walk(v[i], depth + 1);
      }
      parts.push("]");
    } else if (v && typeof v === "object") {
      const indent = IND.repeat(depth);
      parts.push(format && depth !== 0 ? "\n" + indent + "{\n" : "{");
      const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
      keys.forEach((k, i) => {
        if (i) { parts.push(","); if (format) parts.push("\n"); }
        if (format) parts.push(indent + " ");
        parts.push('"' + escapeJson(k) + '":');
        walk(v[k], depth + 1);
      });
      if (format) parts.push("\n" + indent);
      parts.push("}");
    } else if (typeof v === "string") parts.push('"' + escapeJson(v) + '"');
    else if (typeof v === "number") parts.push(numberText(v));
    else if (typeof v === "boolean") parts.push(v ? "true" : "false");
    else parts.push("null");
  };
  walk(value, 0);
  return parts.join("");
}

// ---------- properties ----------
function readPropsJson(owner) {
  const p = owner && owner.properties;
  if (!p) return [];
  if (Array.isArray(p)) {
    return p.map((x) => {
      const out = { name: x.name, type: x.type || "string", value: x.value };
      if (x.propertytype) out.propertytype = x.propertytype;
      if (out.type === "class" || out.type === "list") out._json = x.value; // kept as written
      return out;
    });
  }
  // version 1: { name: value } plus propertytypes
  const types = owner.propertytypes || {};
  return Object.keys(p).sort().map((name) => ({ name, type: types[name] || "string", value: p[name] }));
}
function propsJson(props) {
  return [...props].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((p) => {
    const o = { name: p.name, type: p.type, value: p._json !== undefined ? p._json : p.value };
    if (p.propertytype) o.propertytype = p.propertytype;
    return o;
  });
}
const propsSnap = (props) => JSON.stringify((props || []).map(({ _raw, ...p }) => p));
function setProps(obj, props) {
  if (props && props.length) obj.properties = propsJson(props);
  else delete obj.properties;
  delete obj.propertytypes;
}

// ---------- tilesets ----------
function tsFromJson(j, dir) {
  const ts = {
    name: j.name || "", class: j.class, tilewidth: j.tilewidth || 0, tileheight: j.tileheight || 0,
    spacing: j.spacing || 0, margin: j.margin || 0, tilecount: j.tilecount || 0, columns: j.columns || 0,
    objectalignment: j.objectalignment || "unspecified", tilerendersize: j.tilerendersize || "tile", fillmode: j.fillmode || "stretch",
    tileoffset: j.tileoffset ? { x: j.tileoffset.x || 0, y: j.tileoffset.y || 0 } : { x: 0, y: 0 }, dir,
    properties: readPropsJson(j), image: j.image ? { source: j.image, width: j.imagewidth, height: j.imageheight, trans: j.transparentcolor } : null,
    tiles: new Map(), wangsets: [],
  };
  if (j.grid) ts.grid = { orientation: j.grid.orientation, width: j.grid.width, height: j.grid.height };
  const tiles = Array.isArray(j.tiles) ? j.tiles : j.tiles ? Object.entries(j.tiles).map(([id, t]) => ({ id: Number(id), ...t })) : [];
  for (const t of tiles) {
    const tile = { id: t.id, type: t.type ?? t.class, probability: t.probability ?? 1, properties: readPropsJson(t) };
    if (t.image) { tile.image = { source: t.image, width: t.imagewidth, height: t.imageheight }; tile.imageRect = t.x !== undefined && t.width ? { x: t.x, y: t.y, w: t.width, h: t.height } : null; }
    if (t.animation) tile.animation = t.animation.map((f) => ({ tileid: f.tileid, duration: f.duration }));
    if (t.objectgroup) tile.objectgroup = (t.objectgroup.objects || []).map((o) => readObjectJson(o, null));
    ts.tiles.set(tile.id, tile);
  }
  if (j.tileproperties) {
    for (const [id, props] of Object.entries(j.tileproperties)) {
      const tile = ts.tiles.get(Number(id)) || { id: Number(id), probability: 1, properties: [] };
      tile.properties = readPropsJson({ properties: props, propertytypes: (j.tilepropertytypes || {})[id] });
      ts.tiles.set(tile.id, tile);
    }
  }
  for (const w of j.wangsets || []) {
    ts.wangsets.push({
      name: w.name, type: w.type || "mixed", tile: w.tile ?? -1,
      colors: (w.colors || []).map((c) => ({ name: c.name, color: c.color, tile: c.tile ?? -1, probability: c.probability ?? 1, properties: readPropsJson(c) })),
      wangtiles: (w.wangtiles || []).map((t) => ({ tileid: t.tileid, wangid: t.wangid.slice() })),
      properties: readPropsJson(w),
    });
  }
  ts.isCollection = !ts.image;
  if (!ts.columns && ts.image && ts.image.width) ts.columns = Math.floor((ts.image.width - ts.margin * 2 + ts.spacing) / (ts.tilewidth + ts.spacing));
  return ts;
}
function loadTsj(file) {
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  if (j.type && j.type !== "tileset") throw new Error(`${file} is not a Tiled tileset`);
  const ts = tsFromJson(j, path.dirname(file));
  ts.file = file;
  return ts;
}
function loadAnyTileset(file) {
  return /\.(tsj|json)$/i.test(file) ? loadTsj(file) : tmx.loadTsx(file);
}
/** An embedded tileset as Tiled writes it into a JSON map. */
function tilesetJson(ref) {
  if (ref.source) return { firstgid: ref.firstgid, source: ref.source };
  const ts = ref.ts;
  const o = {
    firstgid: ref.firstgid, name: ts.name, class: ts.class || undefined, tilewidth: ts.tilewidth, tileheight: ts.tileheight,
    spacing: ts.spacing || 0, margin: ts.margin || 0, tilecount: ts.tilecount, columns: ts.columns,
  };
  if (ts.objectalignment && ts.objectalignment !== "unspecified") o.objectalignment = ts.objectalignment;
  if (ts.tilerendersize && ts.tilerendersize !== "tile") o.tilerendersize = ts.tilerendersize;
  if (ts.fillmode && ts.fillmode !== "stretch") o.fillmode = ts.fillmode;
  setProps(o, ts.properties);
  if (ts.tileoffset && (ts.tileoffset.x || ts.tileoffset.y)) o.tileoffset = { x: ts.tileoffset.x, y: ts.tileoffset.y };
  if (ts.image) {
    o.image = ts.image.source;
    if (ts.image.trans) o.transparentcolor = ts.image.trans.startsWith("#") ? ts.image.trans : "#" + ts.image.trans;
    o.imagewidth = ts.image.width || 0;
    o.imageheight = ts.image.height || 0;
  }
  return o;
}

// ---------- templates (.tj, or .tx via the XML reader) ----------
const tjCache = new Map();
function loadTemplateAny(file) {
  if (!/\.tj$/i.test(file) && !/\.json$/i.test(file)) return tmx.loadTemplate(file);
  const st = fs.statSync(file);
  const hit = tjCache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.tpl;
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  const dir = path.dirname(file);
  let tsRef = null;
  if (j.tileset) tsRef = j.tileset.source ? { firstgid: j.tileset.firstgid || 1, source: j.tileset.source, ts: loadAnyTileset(path.resolve(dir, j.tileset.source)) } : { firstgid: j.tileset.firstgid || 1, ts: tsFromJson(j.tileset, dir) };
  const tpl = { file, object: readObjectJson(j.object, null), tileset: tsRef };
  tjCache.set(file, { mtime: st.mtimeMs, tpl });
  return tpl;
}

// ---------- objects ----------
const OBJ_FIELDS = ["name", "type", "gid", "width", "height", "rotation", "opacity", "visible", "shape", "text", "properties"];
function objSnap(o) {
  return JSON.stringify([o.id, o.template, o.x, o.y, o.points, ...OBJ_FIELDS.map((k) => (k === "properties" ? propsSnap(o[k]) : o[k])), [...o._own].sort()]);
}
function readObjectJson(j, dir) {
  const o = { id: j.id || 0, _raw: j, _own: new Set(), x: j.x || 0, y: j.y || 0 };
  const own = (k, v) => { if (v !== undefined) { o[k] = v; o._own.add(k); } };
  if (j.template !== undefined) o.template = j.template;
  own("name", j.name);
  o._classAttr = j.class !== undefined ? "class" : j.type !== undefined ? "type" : null;
  own("type", j.type ?? j.class);
  if (j.gid !== undefined) own("gid", j.gid >>> 0);
  own("width", j.width);
  own("height", j.height);
  own("rotation", j.rotation);
  own("opacity", j.opacity);
  own("visible", j.visible);
  if (j.properties) own("properties", readPropsJson(j));
  for (const shape of ["ellipse", "point", "capsule"]) if (j[shape]) own("shape", shape);
  for (const shape of ["polygon", "polyline"]) if (j[shape]) { own("shape", shape); o.points = j[shape].map((p) => [p.x, p.y]); o._own.add("points"); }
  if (j.text) {
    const t = j.text;
    own("shape", "text");
    own("text", {
      text: t.text || "", fontfamily: t.fontfamily || "sans-serif", pixelsize: t.pixelsize ?? 16, wrap: !!t.wrap, color: t.color || "#000000",
      bold: !!t.bold, italic: !!t.italic, underline: !!t.underline, strikeout: !!t.strikeout, kerning: t.kerning !== false, halign: t.halign || "left", valign: t.valign || "top",
    });
  }
  o._snap = objSnap(o);
  if (o.template && dir) {
    try { o._tpl = loadTemplateAny(path.resolve(dir, o.template)); } catch (e) { o._tplError = e.message; }
  }
  return o;
}
function textJson(t) {
  const o = { text: t.text || "" };
  if (t.fontfamily && t.fontfamily !== "sans-serif") o.fontfamily = t.fontfamily;
  if (t.pixelsize !== undefined && t.pixelsize !== 16) o.pixelsize = t.pixelsize;
  if (t.wrap) o.wrap = true;
  if (t.color && t.color !== "#000000" && t.color !== "#ff000000") o.color = t.color;
  for (const k of ["bold", "italic", "underline", "strikeout"]) if (t[k]) o[k] = true;
  if (t.kerning === false) o.kerning = false;
  if (t.halign && t.halign !== "left") o.halign = t.halign;
  if (t.valign && t.valign !== "top") o.valign = t.valign;
  return o;
}
function objectJson(o, version) {
  const isTpl = !!o.template;
  const has = (k) => !isTpl || o._own.has(k);
  const j = {};
  setProps(j, o._own.has("properties") || !isTpl ? o.properties : null);
  if (isTpl) j.template = o.template;
  if (o.id) j.id = o.id;
  if (has("name")) j.name = o.name || "";
  const classKey = o._classAttr || (version === "1.9" ? "class" : "type");
  if (!isTpl || o.type) j[classKey] = o.type || "";
  if (has("gid") && o.gid) j.gid = o.gid >>> 0;
  j.x = o.x;
  j.y = o.y;
  if (has("width") || has("height")) { j.width = o.width || 0; j.height = o.height || 0; }
  if (has("rotation")) j.rotation = o.rotation || 0;
  if (has("opacity")) j.opacity = o.opacity ?? 1;
  if (has("visible")) j.visible = o.visible !== false;
  const shape = o.shape || "rectangle";
  if (!isTpl || o._own.has("shape") || o._own.has("points") || o._own.has("text")) {
    if (shape === "polygon" || shape === "polyline") j[shape] = o.points.map(([x, y]) => ({ x, y }));
    else if (shape === "ellipse" || shape === "point" || shape === "capsule") j[shape] = true;
    else if (shape === "text") j.text = textJson(o.text);
  }
  return j;
}

// ---------- layers ----------
const GEN = ["id", "name", "class", "x", "y", "width", "height", "visible", "locked", "opacity", "tintcolor", "offsetx", "offsety", "parallaxx", "parallaxy", "mode"];
function attrSnap(l) {
  const extra = l.type === "objectgroup" ? [l.color, l.draworder] : l.type === "imagelayer" ? [l.repeatx, l.repeaty, JSON.stringify(l.image)] : [];
  return JSON.stringify([...GEN.map((k) => l[k]), ...extra]);
}
function decodeJsonData(d, w, h, encoding, compression) {
  const out = new Uint32Array(w * h);
  if (Array.isArray(d)) { for (let i = 0; i < out.length && i < d.length; i++) out[i] = d[i] >>> 0; return out; }
  if (typeof d === "string") {
    let buf = Buffer.from(d, "base64");
    if (compression === "zlib") buf = zlib.inflateSync(buf);
    else if (compression === "gzip") buf = zlib.gunzipSync(buf);
    else if (compression === "zstd") {
      if (!zlib.zstdDecompressSync) throw new Error("This Node.js version cannot read zstd-compressed layers (needs Node 22.15 or newer)");
      buf = zlib.zstdDecompressSync(buf);
    }
    for (let i = 0; i < out.length && i * 4 + 3 < buf.length; i++) out[i] = buf.readUInt32LE(i * 4);
  }
  return out;
}
function encodeJsonData(cells, enc, comp, level) {
  if (enc !== "base64") return Array.from(cells, (v) => v >>> 0);
  let buf = Buffer.alloc(cells.length * 4);
  cells.forEach((v, i) => buf.writeUInt32LE(v >>> 0, i * 4));
  const opts = level >= 0 ? { level } : {};
  if (comp === "zlib") buf = zlib.deflateSync(buf, opts);
  else if (comp === "gzip") buf = zlib.gzipSync(buf, opts);
  else if (comp === "zstd") buf = zlib.zstdCompressSync(buf);
  return buf.toString("base64");
}
function readLayersJson(list, m, dir) {
  const out = [];
  for (const j of list || []) {
    const l = {
      type: j.type, id: j.id || 0, name: j.name || "", class: j.class, x: j.x || 0, y: j.y || 0,
      visible: j.visible !== false, locked: !!j.locked, opacity: j.opacity ?? 1, tintcolor: j.tintcolor,
      offsetx: j.offsetx || 0, offsety: j.offsety || 0, parallaxx: j.parallaxx ?? 1, parallaxy: j.parallaxy ?? 1, mode: j.mode,
      properties: readPropsJson(j), _raw: j,
    };
    if (j.type === "tilelayer") {
      l.encoding = j.encoding === "base64" ? "base64" : "csv";
      l.compression = j.compression || "";
      if (m.infinite) {
        l.width = m.width; l.height = m.height;
        l.cells = new Map();
        for (const ch of j.chunks || []) {
          const data = decodeJsonData(ch.data, ch.width, ch.height, l.encoding, l.compression);
          for (let i = 0; i < data.length; i++) if (data[i]) l.cells.set(`${ch.x + (i % ch.width)},${ch.y + Math.floor(i / ch.width)}`, data[i]);
        }
        l._dataSnap = JSON.stringify([...l.cells].sort());
      } else {
        l.width = j.width ?? m.width; l.height = j.height ?? m.height;
        l.data = decodeJsonData(j.data, l.width, l.height, l.encoding, l.compression);
        l._dataSnap = Buffer.from(l.data.buffer).toString("base64");
      }
    } else if (j.type === "objectgroup") {
      l.color = j.color;
      l.draworder = j.draworder || "topdown";
      l.objects = (j.objects || []).map((o) => readObjectJson(o, dir));
    } else if (j.type === "imagelayer") {
      l.image = j.image ? { source: j.image, width: j.imagewidth, height: j.imageheight, trans: j.transparentcolor } : null;
      l.repeatx = !!j.repeatx;
      l.repeaty = !!j.repeaty;
    } else if (j.type === "group") {
      l.layers = readLayersJson(j.layers, m, dir);
    } else continue;
    l._attrSnap = attrSnap(l);
    l._propsSnap = propsSnap(l.properties);
    out.push(l);
  }
  return out;
}
/** Write the common layer keys into `j` the way addLayerAttributes does. */
function layerAttrsInto(j, l, m) {
  for (const k of ["id", "class", "locked", "offsetx", "offsety", "parallaxx", "parallaxy", "tintcolor", "mode"]) delete j[k];
  j.type = l.type;
  if (l.id) j.id = l.id;
  j.name = l.name || "";
  if (l.class) j.class = l.class;
  j.x = l.x || 0;
  j.y = l.y || 0;
  j.visible = l.visible !== false;
  if (l.locked) j.locked = true;
  j.opacity = l.opacity ?? 1;
  if (l.offsetx || l.offsety) { j.offsetx = l.offsetx || 0; j.offsety = l.offsety || 0; }
  if ((l.parallaxx ?? 1) !== 1) j.parallaxx = l.parallaxx;
  if ((l.parallaxy ?? 1) !== 1) j.parallaxy = l.parallaxy;
  if (l.tintcolor) j.tintcolor = l.tintcolor;
  if (l.mode && l.mode !== "normal") j.mode = l.mode;
  if (l.type === "tilelayer" && !m.infinite) { j.width = l.width; j.height = l.height; }
  if (l.type === "objectgroup") { if (l.color) j.color = l.color; else delete j.color; j.draworder = l.draworder || "topdown"; }
  if (l.type === "imagelayer") {
    if (l.image && l.image.source) { j.image = l.image.source; if (l.image.width) { j.imagewidth = l.image.width; j.imageheight = l.image.height; } }
    else { j.image = ""; delete j.imagewidth; delete j.imageheight; }
    if (l.repeatx) j.repeatx = true; else delete j.repeatx;
    if (l.repeaty) j.repeaty = true; else delete j.repeaty;
  }
}
function chunkRects(l, cs) {
  const seen = new Map();
  for (const [k, gid] of l.cells) {
    if (!gid) continue;
    const [x, y] = k.split(",").map(Number);
    const cx = x - (((x % cs.width) + cs.width) % cs.width), cy = y - (((y % cs.height) + cs.height) % cs.height);
    seen.set(`${cx},${cy}`, { x: cx, y: cy, w: cs.width, h: cs.height });
  }
  return [...seen.values()].sort((a, b) => a.y - b.y || a.x - b.x);
}
function tileDataInto(j, l, m) {
  delete j.encoding; delete j.compression;
  if (l.encoding === "base64") { j.encoding = "base64"; j.compression = l.compression || ""; }
  const level = m.compressionlevel ?? -1;
  if (m.infinite) {
    const cs = m.chunksize || { width: 16, height: 16 };
    const rects = chunkRects(l, cs);
    j.chunks = rects.map((r) => {
      const cells = new Uint32Array(r.w * r.h);
      for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) cells[y * r.w + x] = l.cells.get(`${r.x + x},${r.y + y}`) || 0;
      return { x: r.x, y: r.y, width: r.w, height: r.h, data: encodeJsonData(cells, l.encoding, l.compression, level) };
    });
    if (rects.length) {
      const x0 = Math.min(...rects.map((r) => r.x)), y0 = Math.min(...rects.map((r) => r.y));
      const x1 = Math.max(...rects.map((r) => r.x + r.w)), y1 = Math.max(...rects.map((r) => r.y + r.h));
      Object.assign(j, { startx: x0, starty: y0, width: x1 - x0, height: y1 - y0 });
    } else Object.assign(j, { startx: 0, starty: 0, width: 0, height: 0 });
    delete j.data;
  } else {
    j.data = encodeJsonData(l.data, l.encoding, l.compression, level);
  }
}
function layerJson(l, m) {
  const j = {};
  layerAttrsInto(j, l, m);
  setProps(j, l.properties);
  if (l.type === "tilelayer") tileDataInto(j, l, m);
  if (l.type === "objectgroup") j.objects = l.objects.map((o) => objectJson(o, m.version));
  if (l.type === "group") j.layers = l.layers.map((c) => layerJson(c, m));
  return j;
}
function syncLayersJson(layers, m) {
  return layers.map((l) => {
    if (!l._raw) return layerJson(l, m);
    const j = l._raw;
    if (attrSnap(l) !== l._attrSnap) layerAttrsInto(j, l, m);
    if (propsSnap(l.properties) !== l._propsSnap) setProps(j, l.properties);
    if (l.type === "tilelayer") {
      const snap = m.infinite ? JSON.stringify([...l.cells].sort()) : Buffer.from(l.data.buffer).toString("base64");
      if (snap !== l._dataSnap) tileDataInto(j, l, m);
    } else if (l.type === "objectgroup") {
      j.objects = l.objects.map((o) => (o._raw && objSnap(o) === o._snap ? o._raw : objectJson(o, m.version)));
    } else if (l.type === "group") {
      j.layers = syncLayersJson(l.layers, m);
    }
    return j;
  });
}

// ---------- map ----------
const MAP_KEYS = ["version", "tiledversion", "class", "orientation", "renderorder", "compressionlevel", "width", "height", "tilewidth", "tileheight", "infinite", "hexsidelength", "staggeraxis", "staggerindex", "skewx", "skewy", "parallaxoriginx", "parallaxoriginy", "backgroundcolor", "nextlayerid", "nextobjectid"];

function loadTmj(file) {
  const text = fs.readFileSync(file, "utf8");
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { throw new Error(`${path.basename(file)} is not valid JSON: ${e.message}`); }
  if (!raw || typeof raw !== "object" || (raw.type && raw.type !== "map") || !Array.isArray(raw.layers)) throw new Error(`${path.basename(file)} is not a Tiled JSON map`);
  const dir = path.dirname(file);
  const m = {
    format: "tmj", file, dir, _json: raw, _eol: text.includes("\r\n") ? "\r\n" : "\n", _minified: !/\n/.test(text.trim()), _trailing: /\r?\n$/.test(text) ? (text.endsWith("\r\n") ? "\r\n" : "\n") : "",
    version: raw.version !== undefined ? String(raw.version) : undefined, tiledversion: raw.tiledversion, class: raw.class,
    orientation: raw.orientation || "orthogonal", renderorder: raw.renderorder || "right-down", compressionlevel: raw.compressionlevel ?? -1,
    width: raw.width, height: raw.height, tilewidth: raw.tilewidth, tileheight: raw.tileheight, infinite: !!raw.infinite,
    hexsidelength: raw.hexsidelength || 0, staggeraxis: raw.staggeraxis, staggerindex: raw.staggerindex, skewx: raw.skewx || 0, skewy: raw.skewy || 0,
    parallaxoriginx: raw.parallaxoriginx || 0, parallaxoriginy: raw.parallaxoriginy || 0, backgroundcolor: raw.backgroundcolor,
    nextlayerid: raw.nextlayerid ?? 1, nextobjectid: raw.nextobjectid ?? 1, properties: readPropsJson(raw), tilesets: [],
  };
  if (raw.editorsettings && raw.editorsettings.chunksize) m.chunksize = { width: raw.editorsettings.chunksize.width, height: raw.editorsettings.chunksize.height };
  for (const t of raw.tilesets || []) {
    const ref = { firstgid: t.firstgid || 1, _json: t };
    if (t.source !== undefined) {
      ref.source = t.source;
      try { ref.ts = loadAnyTileset(path.resolve(dir, t.source)); } catch (e) { ref.error = e.code === "ENOENT" ? `file not found (${path.resolve(dir, t.source)})` : e.message; ref.ts = null; }
    } else ref.ts = tsFromJson(t, dir);
    m.tilesets.push(ref);
  }
  m.layers = readLayersJson(raw.layers, m, dir);
  m._attrSnap = JSON.stringify(MAP_KEYS.map((k) => m[k]));
  m._propsSnap = propsSnap(m.properties);
  const first = tmx.allLayers(m.layers).find((l) => l.type === "tilelayer" && l._raw);
  m.defaultEncoding = first ? { encoding: first.encoding, compression: first.compression } : { encoding: "csv", compression: "" };
  return m;
}

function saveTmj(m) {
  const j = m._json;
  if (JSON.stringify(MAP_KEYS.map((k) => m[k])) !== m._attrSnap) {
    j.type = "map";
    for (const k of ["orientation", "renderorder", "width", "height", "tilewidth", "tileheight", "nextlayerid", "nextobjectid", "compressionlevel"]) j[k] = m[k];
    j.infinite = !!m.infinite;
    if (m.class) j.class = m.class; else delete j.class;
    if (m.backgroundcolor) j.backgroundcolor = m.backgroundcolor; else delete j.backgroundcolor;
  }
  if (propsSnap(m.properties) !== m._propsSnap) setProps(j, m.properties);
  j.tilesets = m.tilesets.map((ref) => {
    if (ref._json) { ref._json.firstgid = ref.firstgid; return ref._json; }
    return tilesetJson(ref);
  });
  j.layers = syncLayersJson(m.layers, m);
  const wrap = m.infinite ? (m.chunksize || { width: 16 }).width : m.width;
  let out = stringify(j, { format: !m._minified, wrap });
  if (m._eol !== "\n") out = out.replace(/\n/g, m._eol);
  return out + m._trailing;
}

/** A complete new JSON map (used for tiled_new_map with a .tmj name). */
function newTmjText(opts) {
  const w = opts.width, h = opts.height;
  const layers = opts.layers.map((name, i) => ({ data: new Array(w * h).fill(0), height: h, id: i + 1, name, opacity: 1, type: "tilelayer", visible: true, width: w, x: 0, y: 0 }));
  let id = layers.length + 1;
  if (opts.objectLayer !== false) layers.push({ draworder: "topdown", id: id++, name: opts.objectLayerName || "Objects", objects: [], opacity: 1, type: "objectgroup", visible: true, x: 0, y: 0 });
  const j = {
    compressionlevel: -1, height: h, infinite: false, layers, nextlayerid: id, nextobjectid: 1, orientation: opts.orientation || "orthogonal",
    renderorder: "right-down", tiledversion: "1.11.2", tileheight: opts.tileheight, tilesets: opts.tilesets || [], tilewidth: opts.tilewidth, type: "map", version: "1.10", width: w,
  };
  return stringify(j, { format: true, wrap: w });
}

module.exports = { loadTmj, saveTmj, loadTsj, loadAnyTileset, loadTemplateAny, stringify, tsFromJson, tilesetJson, newTmjText, _test: { layerJson, propsJson, objectJson } };
