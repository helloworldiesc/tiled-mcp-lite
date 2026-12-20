"use strict";
// TMX/TSX/TX (Tiled XML) <-> the shared map model.
// Reading keeps a link from every model object to its XML element. Saving rewrites only
// what changed, in Tiled's own attribute order and formatting (a port of the relevant
// parts of Tiled's libtiled/mapwriter.cpp, BSD licence, see NOTICE).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const X = require("./xml");
const { g } = require("./gfmt");

const FLIP_MASK = 0xf0000000;
const bool01 = (v) => (v ? "1" : "0");

// ---------- properties ----------
function scalarFromString(type, s) {
  switch (type) {
    case "int": case "object": return s === "" ? 0 : parseInt(s, 10);
    case "float": return s === "" ? 0 : Number(s);
    case "bool": return s === "true";
    default: return s;
  }
}
function scalarToString(type, v) {
  if (type === "bool") return v ? "true" : "false";
  if (type === "int" || type === "object") return String(Math.trunc(Number(v) || 0));
  if (type === "float") { const s = String(Number(v)); return s.replace(/e([+-])(\d)$/, "e$10$2"); }
  return v == null ? "" : String(v);
}

function readPropValue(pe) {
  const type = pe.get("type") || "string";
  const p = { type };
  if (pe.get("propertytype") !== undefined) p.propertytype = pe.get("propertytype");
  if (type === "class") {
    const inner = pe.first("properties");
    p.value = inner ? readProperties(inner) : [];
  } else if (type === "list") {
    p.value = pe.elements("item").map(readPropValue);
  } else {
    const raw = pe.get("value") !== undefined ? pe.get("value") : pe.text();
    p.value = scalarFromString(type, raw);
    p._raw = raw;
  }
  return p;
}
function readProperties(propsEl) {
  if (!propsEl) return [];
  return propsEl.elements("property").map((pe) => ({ name: pe.get("name"), ...readPropValue(pe) }));
}
function writePropValue(attrs, children, p) {
  if (p.type !== "string") attrs.push(["type", p.type]);
  if (p.propertytype) attrs.push(["propertytype", p.propertytype]);
  if (p.type === "class") {
    const members = [...(p.value || [])].sort(byName);
    if (members.length) children.push(X.el("properties", [], members.map(propEl)));
  } else if (p.type === "list") {
    for (const item of p.value || []) {
      const a = [], c = [];
      writePropValue(a, c, item);
      children.push(X.el("item", a, c));
    }
  } else {
    const s = p._raw !== undefined && scalarFromString(p.type, p._raw) === p.value ? p._raw : scalarToString(p.type, p.value);
    if (s.includes("\n")) children.push(s);
    else attrs.push(["value", s]);
  }
}
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
function propEl(p) {
  const attrs = [["name", p.name]], children = [];
  writePropValue(attrs, children, p);
  return X.el("property", attrs, children);
}
function propertiesEl(props) {
  if (!props || !props.length) return null;
  return X.el("properties", [], [...props].sort(byName).map(propEl));
}
const propsSnap = (props) => JSON.stringify((props || []).map(({ _raw, ...p }) => p));

// ---------- tilesets ----------
function readImage(ie) {
  if (!ie) return null;
  const img = { source: ie.get("source") };
  if (ie.get("trans") !== undefined) img.trans = ie.get("trans");
  if (ie.get("width") !== undefined) img.width = ie.num("width");
  if (ie.get("height") !== undefined) img.height = ie.num("height");
  return img;
}
function imageEl(img) {
  if (!img || !img.source) return null;
  return X.el("image", [["source", img.source], ["trans", img.trans], ["width", img.width || undefined], ["height", img.height || undefined]]);
}

function readTilesetEl(te, dir) {
  const ts = {
    name: te.get("name") || "", class: te.get("class"),
    tilewidth: te.num("tilewidth", 0), tileheight: te.num("tileheight", 0),
    spacing: te.num("spacing", 0), margin: te.num("margin", 0),
    tilecount: te.num("tilecount", 0), columns: te.num("columns", 0),
    objectalignment: te.get("objectalignment") || "unspecified",
    tilerendersize: te.get("tilerendersize") || "tile", fillmode: te.get("fillmode") || "stretch",
    tileoffset: { x: 0, y: 0 }, dir, properties: readProperties(te.first("properties")),
    image: readImage(te.first("image")), tiles: new Map(), wangsets: [],
  };
  const to = te.first("tileoffset");
  if (to) ts.tileoffset = { x: to.num("x", 0), y: to.num("y", 0) };
  const gr = te.first("grid");
  if (gr) ts.grid = { orientation: gr.get("orientation"), width: gr.num("width"), height: gr.num("height") };
  for (const t of te.elements("tile")) {
    const tile = { id: t.num("id"), type: t.get("type") ?? t.get("class"), probability: t.num("probability", 1), properties: readProperties(t.first("properties")) };
    const im = readImage(t.first("image"));
    if (im) { tile.image = im; tile.imageRect = t.get("x") !== undefined ? { x: t.num("x"), y: t.num("y"), w: t.num("width"), h: t.num("height") } : null; }
    const og = t.first("objectgroup");
    if (og) tile.objectgroup = og.elements("object").map((o) => readObject(o, null, null));
    const an = t.first("animation");
    if (an) tile.animation = an.elements("frame").map((f) => ({ tileid: f.num("tileid"), duration: f.num("duration") }));
    ts.tiles.set(tile.id, tile);
  }
  const ws = te.first("wangsets");
  if (ws) {
    for (const w of ws.elements("wangset")) {
      ts.wangsets.push({
        name: w.get("name"), type: w.get("type") || "mixed", tile: w.num("tile", -1),
        colors: w.elements("wangcolor").map((c) => ({ name: c.get("name"), color: c.get("color"), tile: c.num("tile", -1), probability: c.num("probability", 1), properties: readProperties(c.first("properties")) })),
        wangtiles: w.elements("wangtile").map((t) => ({ tileid: t.num("tileid"), wangid: t.get("wangid").split(",").map(Number) })),
        properties: readProperties(w.first("properties")),
      });
    }
  }
  ts.isCollection = !ts.image;
  if (!ts.columns && ts.image && ts.image.width) ts.columns = Math.floor((ts.image.width - ts.margin * 2 + ts.spacing) / (ts.tilewidth + ts.spacing));
  return ts;
}

function loadTsx(file) {
  const doc = X.parse(fs.readFileSync(file, "utf8"));
  const te = doc.first("tileset");
  if (!te) throw new Error(`${file} is not a Tiled tileset`);
  const ts = readTilesetEl(te, path.dirname(file));
  ts.file = file;
  return ts;
}

/** Write an embedded tileset (inside a map) the way Tiled does. */
function tilesetEl(ref, version) {
  const ts = ref.ts;
  if (ref.source) return X.el("tileset", [["firstgid", ref.firstgid], ["source", ref.source]]);
  const children = [];
  if (ts.tileoffset && (ts.tileoffset.x || ts.tileoffset.y)) children.push(X.el("tileoffset", [["x", ts.tileoffset.x], ["y", ts.tileoffset.y]]));
  if (ts.grid) children.push(X.el("grid", [["orientation", ts.grid.orientation], ["width", ts.grid.width], ["height", ts.grid.height]]));
  children.push(propertiesEl(ts.properties));
  children.push(imageEl(ts.image));
  const classAttr = classAttrName(version);
  for (const tile of [...ts.tiles.values()].sort((a, b) => a.id - b.id)) {
    const kids = [propertiesEl(tile.properties)];
    if (ts.isCollection) kids.push(imageEl(tile.image));
    if (tile.animation) kids.push(X.el("animation", [], tile.animation.map((f) => X.el("frame", [["tileid", f.tileid], ["duration", f.duration]]))));
    if (!ts.isCollection && !tile.type && !(tile.properties || []).length && tile.probability === 1 && !tile.animation) continue;
    kids.unshift(null);
    children.push(X.el("tile", [["id", tile.id], [classAttr, tile.type || undefined], ["probability", tile.probability !== 1 ? g(tile.probability) : undefined]], kids));
  }
  return X.el("tileset", [
    ["firstgid", ref.firstgid], ["name", ts.name], ["class", ts.class || undefined], ["tilewidth", ts.tilewidth], ["tileheight", ts.tileheight],
    ["spacing", ts.spacing || undefined], ["margin", ts.margin || undefined], ["tilecount", ts.tilecount], ["columns", ts.columns],
    ["objectalignment", ts.objectalignment !== "unspecified" ? ts.objectalignment : undefined],
    ["tilerendersize", ts.tilerendersize !== "tile" ? ts.tilerendersize : undefined], ["fillmode", ts.fillmode !== "stretch" ? ts.fillmode : undefined],
  ], children);
}

/** Tiled writes an object's or tile's class as "type", except in 1.9-compatible files. */
const classAttrName = (version) => (version === "1.9" ? "class" : "type");

// ---------- templates ----------
const templateCache = new Map();
function loadTemplate(file) {
  const st = fs.statSync(file);
  const hit = templateCache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.tpl;
  const doc = X.parse(fs.readFileSync(file, "utf8"));
  const te = doc.first("template");
  if (!te) throw new Error(`${file} is not a Tiled object template`);
  const tsEl = te.first("tileset");
  let tsRef = null;
  if (tsEl) {
    const src = tsEl.get("source");
    tsRef = src ? { firstgid: tsEl.num("firstgid", 1), source: src, ts: loadTsx(path.resolve(path.dirname(file), src)) } : { firstgid: tsEl.num("firstgid", 1), ts: readTilesetEl(tsEl, path.dirname(file)) };
  }
  const obj = readObject(te.first("object"), null, null);
  const tpl = { file, object: obj, tileset: tsRef };
  templateCache.set(file, { mtime: st.mtimeMs, tpl });
  return tpl;
}

// ---------- objects ----------
const OBJ_FIELDS = ["name", "type", "gid", "width", "height", "rotation", "opacity", "visible", "shape", "text", "properties"];

function readObject(oe, dir, mapCtx) {
  const o = { id: oe.num("id", 0), _el: oe, _own: new Set() };
  const own = (k, v) => { if (v !== undefined) { o[k] = v; o._own.add(k); } };
  if (oe.get("template") !== undefined) o.template = oe.get("template");
  own("name", oe.get("name"));
  const cls = oe.get("type") ?? oe.get("class");
  o._classAttr = oe.get("class") !== undefined ? "class" : oe.get("type") !== undefined ? "type" : null;
  own("type", cls);
  if (oe.get("gid") !== undefined) own("gid", Number(oe.get("gid")));
  o.x = oe.num("x", 0);
  o.y = oe.num("y", 0);
  o._rawPos = [oe.get("x"), oe.get("y")];
  own("width", oe.get("width") !== undefined ? oe.num("width") : undefined);
  own("height", oe.get("height") !== undefined ? oe.num("height") : undefined);
  own("rotation", oe.get("rotation") !== undefined ? oe.num("rotation") : undefined);
  own("opacity", oe.get("opacity") !== undefined ? oe.num("opacity") : undefined);
  own("visible", oe.get("visible") !== undefined ? oe.get("visible") !== "0" : undefined);
  const props = oe.first("properties");
  if (props) own("properties", readProperties(props));
  for (const shape of ["ellipse", "point", "capsule"]) if (oe.first(shape)) own("shape", shape);
  for (const shape of ["polygon", "polyline"]) {
    const pe = oe.first(shape);
    if (pe) {
      own("shape", shape);
      o.points = pe.get("points").trim().split(/\s+/).map((p) => p.split(",").map(Number));
      o._own.add("points");
    }
  }
  const te = oe.first("text");
  if (te) {
    own("shape", "text");
    own("text", {
      text: te.text(), fontfamily: te.get("fontfamily") || "sans-serif", pixelsize: te.num("pixelsize", 16), wrap: te.get("wrap") === "1",
      color: te.get("color") || "#000000", bold: te.get("bold") === "1", italic: te.get("italic") === "1", underline: te.get("underline") === "1",
      strikeout: te.get("strikeout") === "1", kerning: te.get("kerning") !== "0", halign: te.get("halign") || "left", valign: te.get("valign") || "top",
    });
  }
  // remember extra children (Tiled never writes any, but keep unknown ones)
  o._snap = objSnap(o);
  if (o.template && dir) {
    try { o._tpl = require("./tmj").loadTemplateAny(path.resolve(dir, o.template)); } catch (e) { o._tplError = e.message; }
  }
  return o;
}
function objSnap(o) {
  return JSON.stringify([o.id, o.template, o.x, o.y, o.points, ...OBJ_FIELDS.map((k) => (k === "properties" ? propsSnap(o[k]) : o[k])), [...o._own].sort()]);
}

/** An object's effective value for a field, falling back to its template. */
function eff(o, k) {
  if (o._own.has(k) || !o._tpl) {
    if (k === "points" && o.points) return o.points;
    if (o[k] !== undefined) return o[k];
  } else {
    const t = o._tpl.object;
    if (t[k] !== undefined) return t[k];
  }
  return { name: "", type: "", width: 0, height: 0, rotation: 0, opacity: 1, visible: true, shape: "rectangle", properties: [] }[k];
}

function textEl(t) {
  return X.el("text", [
    ["fontfamily", t.fontfamily !== "sans-serif" ? t.fontfamily : undefined], ["pixelsize", t.pixelsize !== 16 ? t.pixelsize : undefined],
    ["wrap", t.wrap ? "1" : undefined], ["color", t.color && t.color !== "#000000" && t.color !== "#ff000000" ? t.color : undefined],
    ["bold", t.bold ? "1" : undefined], ["italic", t.italic ? "1" : undefined], ["underline", t.underline ? "1" : undefined],
    ["strikeout", t.strikeout ? "1" : undefined], ["kerning", t.kerning === false ? "0" : undefined],
    ["halign", t.halign && t.halign !== "left" ? t.halign : undefined], ["valign", t.valign && t.valign !== "top" ? t.valign : undefined],
  ], [t.text || ""]);
}

function objectEl(o, version) {
  const isTpl = !!o.template;
  const has = (k) => (isTpl ? o._own.has(k) : true);
  const shape = o.shape || "rectangle";
  const classAttr = o._classAttr || classAttrName(version);
  const pos = (v, raw) => (raw !== undefined && Number(raw) === v ? raw : g(v));
  const attrs = [["id", o.id], ["template", o.template]];
  if (isTpl ? o._own.has("name") : o.name) attrs.push(["name", o.name || ""]);
  if (o.type) attrs.push([classAttr, o.type]);
  if (isTpl ? o._own.has("gid") : o.gid) attrs.push(["gid", o.gid >>> 0]);
  attrs.push(["x", pos(o.x, o._rawPos && o._rawPos[0])], ["y", pos(o.y, o._rawPos && o._rawPos[1])]);
  if (has("width") || has("height")) {
    if (o.width) attrs.push(["width", g(o.width)]);
    if (o.height) attrs.push(["height", g(o.height)]);
  }
  if (isTpl ? o._own.has("rotation") : o.rotation) attrs.push(["rotation", g(o.rotation || 0)]);
  if (isTpl ? o._own.has("opacity") : o.opacity !== undefined && o.opacity !== 1) attrs.push(["opacity", g(o.opacity ?? 1)]);
  if (isTpl ? o._own.has("visible") : o.visible === false) attrs.push(["visible", o.visible === false ? "0" : "1"]);
  const kids = [propertiesEl(o.properties)];
  if (!isTpl || o._own.has("shape") || o._own.has("points") || o._own.has("text")) {
    if (shape === "polygon" || shape === "polyline") kids.push(X.el(shape, [["points", o.points.map(([x, y]) => `${g(x)},${g(y)}`).join(" ")]]));
    else if (shape === "ellipse" || shape === "point" || shape === "capsule") kids.push(X.el(shape, []));
    else if (shape === "text") kids.push(textEl(o.text));
  }
  return X.el("object", attrs, kids);
}

// ---------- layers ----------
const GEN_ATTRS = ["id", "name", "class", "x", "y", "width", "height", "visible", "locked", "opacity", "tintcolor", "offsetx", "offsety", "parallaxx", "parallaxy", "mode"];

function readLayerCommon(le, type) {
  return {
    type, id: le.num("id", 0), name: le.get("name") || "", class: le.get("class"),
    x: le.num("x", 0), y: le.num("y", 0), visible: le.get("visible") !== "0", locked: le.get("locked") === "1",
    opacity: le.num("opacity", 1), tintcolor: le.get("tintcolor"), offsetx: le.num("offsetx", 0), offsety: le.num("offsety", 0),
    parallaxx: le.num("parallaxx", 1), parallaxy: le.num("parallaxy", 1), mode: le.get("mode"),
    properties: readProperties(le.first("properties")), _el: le, _raw: Object.fromEntries(le.attrs.map((a) => [a.name, a.value])),
  };
}
function layerAttrs(l) {
  const r = l._raw || {};
  const num = (k, v) => (r[k] !== undefined && Number(r[k]) === v ? r[k] : g(v));
  const a = [];
  if (l.id) a.push(["id", l.id]);
  if (l.name) a.push(["name", l.name]);
  if (l.class) a.push(["class", l.class]);
  if (l.x) a.push(["x", l.x]);
  if (l.y) a.push(["y", l.y]);
  if (l.type === "tilelayer") a.push(["width", l.width], ["height", l.height]);
  if (!l.visible) a.push(["visible", "0"]);
  if (l.locked) a.push(["locked", "1"]);
  if (l.opacity !== 1) a.push(["opacity", num("opacity", l.opacity)]);
  if (l.tintcolor) a.push(["tintcolor", l.tintcolor]);
  if (l.offsetx || l.offsety) a.push(["offsetx", num("offsetx", l.offsetx)], ["offsety", num("offsety", l.offsety)]);
  if (l.parallaxx !== 1) a.push(["parallaxx", num("parallaxx", l.parallaxx)]);
  if (l.parallaxy !== 1) a.push(["parallaxy", num("parallaxy", l.parallaxy)]);
  if (l.mode && l.mode !== "normal") a.push(["mode", l.mode]);
  return a;
}
function attrSnap(l) {
  const extra = l.type === "objectgroup" ? [l.color, l.draworder] : l.type === "imagelayer" ? [l.repeatx, l.repeaty, JSON.stringify(l.image)] : [];
  return JSON.stringify([...GEN_ATTRS.map((k) => l[k]), ...extra]);
}

function decodeData(de, w, h, encoding, compression) {
  const enc = encoding ?? (de.get("encoding") || "xml");
  const comp = compression ?? (de.get("compression") || "");
  const out = new Uint32Array(w * h);
  if (enc === "csv") {
    const nums = de.text().split(",").map((s) => s.trim()).filter((s) => s !== "");
    for (let i = 0; i < out.length && i < nums.length; i++) out[i] = Number(nums[i]) >>> 0;
  } else if (enc === "base64") {
    let buf = Buffer.from(de.text().trim(), "base64");
    if (comp === "zlib") buf = zlib.inflateSync(buf);
    else if (comp === "gzip") buf = zlib.gunzipSync(buf);
    else if (comp === "zstd") {
      if (!zlib.zstdDecompressSync) throw new Error("This Node.js version cannot read zstd-compressed layers (needs Node 22.15 or newer)");
      buf = zlib.zstdDecompressSync(buf);
    }
    for (let i = 0; i < out.length && i * 4 + 3 < buf.length; i++) out[i] = buf.readUInt32LE(i * 4);
  } else {
    const tiles = de.elements("tile");
    for (let i = 0; i < out.length && i < tiles.length; i++) out[i] = (Number(tiles[i].get("gid")) || 0) >>> 0;
  }
  return { data: out, encoding: enc, compression: comp };
}

function encodeCells(cells, w, enc, comp, level) {
  if (enc === "csv") {
    let s = "\n";
    const h = cells.length / w;
    for (let y = 0; y < h; y++) {
      const row = [];
      for (let x = 0; x < w; x++) row.push(cells[y * w + x]);
      s += row.join(",") + (y < h - 1 ? "," : "") + "\n";
    }
    return s;
  }
  if (enc === "base64") {
    let buf = Buffer.alloc(cells.length * 4);
    cells.forEach((v, i) => buf.writeUInt32LE(v >>> 0, i * 4));
    const opts = level >= 0 ? { level } : {};
    if (comp === "zlib") buf = zlib.deflateSync(buf, opts);
    else if (comp === "gzip") buf = zlib.gzipSync(buf, opts);
    else if (comp === "zstd") buf = zlib.zstdCompressSync(buf);
    return buf.toString("base64");
  }
  return null;
}

function dataEl(l, map) {
  const enc = l.encoding || "csv", comp = l.compression || "";
  const attrs = [["encoding", enc === "xml" ? undefined : enc], ["compression", comp || undefined]];
  const cellEls = (cells) => [...cells].map((gid) => X.el("tile", gid ? [["gid", gid >>> 0]] : []));
  const body = (cells, w, depthIndent) => {
    if (enc === "xml") return cellEls(cells);
    const s = encodeCells(cells, w, enc, comp, map.compressionlevel ?? -1);
    return enc === "csv" ? [s] : ["\n" + " ".repeat(depthIndent + 1) + s + "\n" + " ".repeat(depthIndent)];
  };
  if (map.infinite) {
    const cs = map.chunksize || { width: 16, height: 16 };
    const chunks = chunkRects(l, cs);
    return (depth) => X.el("data", attrs, chunks.map((r) => X.el("chunk", [["x", r.x], ["y", r.y], ["width", r.w], ["height", r.h]], body(chunkCells(l, r), r.w, depth + 1))));
  }
  return (depth) => X.el("data", attrs, body(l.data, l.width, depth));
}

// infinite layers keep a sparse cell map: "x,y" -> gid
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
function chunkCells(l, r) {
  const out = new Uint32Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) out[y * r.w + x] = l.cells.get(`${r.x + x},${r.y + y}`) || 0;
  return out;
}

function readLayers(parentEl, map, dir) {
  const out = [];
  for (const le of parentEl.elements()) {
    let l;
    if (le.name === "layer") {
      l = readLayerCommon(le, "tilelayer");
      l.width = le.num("width", map.width);
      l.height = le.num("height", map.height);
      const de = le.first("data");
      if (map.infinite) {
        l.cells = new Map();
        l.encoding = de ? de.get("encoding") || "xml" : "csv";
        l.compression = de ? de.get("compression") || "" : "";
        for (const ce of de ? de.elements("chunk") : []) {
          const w = ce.num("width"), h = ce.num("height"), cx = ce.num("x"), cy = ce.num("y");
          const { data } = decodeData(ce, w, h, l.encoding, l.compression);
          for (let i = 0; i < data.length; i++) if (data[i]) l.cells.set(`${cx + (i % w)},${cy + Math.floor(i / w)}`, data[i]);
        }
        l._dataSnap = JSON.stringify([...l.cells].sort());
      } else if (de) {
        Object.assign(l, decodeData(de, l.width, l.height));
        l._dataSnap = Buffer.from(l.data.buffer).toString("base64");
      } else {
        l.data = new Uint32Array(l.width * l.height);
        l.encoding = "csv";
      }
    } else if (le.name === "objectgroup") {
      l = readLayerCommon(le, "objectgroup");
      l.color = le.get("color");
      l.draworder = le.get("draworder") || "topdown";
      l.objects = le.elements("object").map((o) => readObject(o, dir, map));
    } else if (le.name === "imagelayer") {
      l = readLayerCommon(le, "imagelayer");
      l.image = readImage(le.first("image"));
      l.repeatx = le.get("repeatx") === "1";
      l.repeaty = le.get("repeaty") === "1";
    } else if (le.name === "group") {
      l = readLayerCommon(le, "group");
      l.layers = readLayers(le, map, dir);
    } else continue;
    l._attrSnap = attrSnap(l);
    l._propsSnap = propsSnap(l.properties);
    out.push(l);
  }
  return out;
}

function layerEl(l, map, depth) {
  const head = [];
  if (l.type === "objectgroup") {
    if (l.color) head.push(["color", l.color]);
    if (l.draworder && l.draworder !== "topdown") head.push(["draworder", l.draworder]);
  }
  const attrs = [...head, ...layerAttrs(l)];
  if (l.type === "imagelayer") {
    if (l.repeatx) attrs.push(["repeatx", "1"]);
    if (l.repeaty) attrs.push(["repeaty", "1"]);
  }
  const name = { tilelayer: "layer", objectgroup: "objectgroup", imagelayer: "imagelayer", group: "group" }[l.type];
  let kids;
  if (l.type === "tilelayer") kids = [propertiesEl(l.properties), dataEl(l, map)(depth + 1)];
  else if (l.type === "objectgroup") kids = [propertiesEl(l.properties), ...l.objects.map((o) => objectEl(o, map.version))];
  else if (l.type === "imagelayer") kids = [imageEl(l.image), propertiesEl(l.properties)];
  else kids = [propertiesEl(l.properties), ...l.layers.map((c) => layerEl(c, map, depth + 1))];
  return X.el(name, attrs, kids);
}

// ---------- map ----------
function mapAttrs(m) {
  const r = m._raw || {};
  return [
    ["version", m.version], ["tiledversion", m.tiledversion], ["class", m.class || undefined], ["orientation", m.orientation], ["renderorder", m.renderorder],
    ["compressionlevel", m.compressionlevel >= 0 ? m.compressionlevel : undefined], ["width", m.width], ["height", m.height],
    ["tilewidth", m.tilewidth], ["tileheight", m.tileheight], ["infinite", bool01(m.infinite)],
    ["hexsidelength", m.orientation === "hexagonal" ? m.hexsidelength : undefined],
    ["staggeraxis", m.orientation === "staggered" || m.orientation === "hexagonal" ? m.staggeraxis : undefined],
    ["staggerindex", m.orientation === "staggered" || m.orientation === "hexagonal" ? m.staggerindex : undefined],
    ["skewx", m.skewx || undefined], ["skewy", m.skewy || undefined],
    ["parallaxoriginx", m.parallaxoriginx || m.parallaxoriginy ? r.parallaxoriginx ?? g(m.parallaxoriginx) : undefined],
    ["parallaxoriginy", m.parallaxoriginx || m.parallaxoriginy ? r.parallaxoriginy ?? g(m.parallaxoriginy) : undefined],
    ["backgroundcolor", m.backgroundcolor], ["nextlayerid", m.nextlayerid], ["nextobjectid", m.nextobjectid],
  ];
}
const MAP_KEYS = ["version", "tiledversion", "class", "orientation", "renderorder", "compressionlevel", "width", "height", "tilewidth", "tileheight", "infinite", "hexsidelength", "staggeraxis", "staggerindex", "skewx", "skewy", "parallaxoriginx", "parallaxoriginy", "backgroundcolor", "nextlayerid", "nextobjectid"];

function loadTmx(file) {
  const src = fs.readFileSync(file, "utf8");
  const doc = X.parse(src);
  const me = doc.first("map");
  if (!me) throw new Error(`${file} is not a Tiled map (no <map> element)`);
  const dir = path.dirname(file);
  const m = {
    format: "tmx", file, dir, _doc: doc, _el: me, _raw: Object.fromEntries(me.attrs.map((a) => [a.name, a.value])),
    version: me.get("version"), tiledversion: me.get("tiledversion"), class: me.get("class"),
    orientation: me.get("orientation") || "orthogonal", renderorder: me.get("renderorder") || "right-down",
    compressionlevel: me.num("compressionlevel", -1), width: me.num("width"), height: me.num("height"),
    tilewidth: me.num("tilewidth"), tileheight: me.num("tileheight"), infinite: me.get("infinite") === "1",
    hexsidelength: me.num("hexsidelength", 0), staggeraxis: me.get("staggeraxis"), staggerindex: me.get("staggerindex"),
    skewx: me.num("skewx", 0), skewy: me.num("skewy", 0), parallaxoriginx: me.num("parallaxoriginx", 0), parallaxoriginy: me.num("parallaxoriginy", 0),
    backgroundcolor: me.get("backgroundcolor"), nextlayerid: me.num("nextlayerid", 1), nextobjectid: me.num("nextobjectid", 1),
    properties: readProperties(me.first("properties")), tilesets: [],
  };
  const es = me.first("editorsettings");
  const cs = es && es.first("chunksize");
  if (cs) m.chunksize = { width: cs.num("width"), height: cs.num("height") };
  for (const te of me.elements("tileset")) {
    const ref = { firstgid: te.num("firstgid", 1), _el: te };
    if (te.get("source") !== undefined) {
      ref.source = te.get("source");
      try { ref.ts = require("./tmj").loadAnyTileset(path.resolve(dir, ref.source)); } catch (e) { ref.error = e.code === "ENOENT" ? `file not found (${path.resolve(dir, ref.source)})` : e.message; ref.ts = null; }
    } else ref.ts = readTilesetEl(te, dir);
    m.tilesets.push(ref);
  }
  m.layers = readLayers(me, m, dir);
  m._attrSnap = JSON.stringify(MAP_KEYS.map((k) => m[k]));
  m._propsSnap = propsSnap(m.properties);
  // which data format new layers should use: the one the map already uses
  const first = allLayers(m.layers).find((l) => l.type === "tilelayer" && l._el);
  m.defaultEncoding = first ? { encoding: first.encoding, compression: first.compression } : { encoding: "csv", compression: "" };
  return m;
}

function allLayers(layers, out = []) {
  for (const l of layers) { out.push(l); if (l.type === "group") allLayers(l.layers, out); }
  return out;
}

// --- saving: only changed pieces are rewritten ---
function syncProperties(el, props, snap, depth, insertAt) {
  if (propsSnap(props) === snap) return;
  const old = el.first("properties");
  const fresh = propertiesEl(props);
  if (old && fresh) X.replaceChild(el, old, fresh, depth);
  else if (old) X.removeChild(el, old);
  else if (fresh) X.insertChild(el, fresh, depth, insertAt(el));
}
const LAYER_TAGS = new Set(["layer", "objectgroup", "imagelayer", "group"]);

function setAttrsKeepingUnknown(el, list, known) {
  const unknown = el.attrs.filter((a) => !known.has(a.name)).map((a) => [a.name, a.value]);
  el.setAttrs([...list, ...unknown]);
}
const LAYER_KNOWN = new Set([...GEN_ATTRS, "color", "draworder", "repeatx", "repeaty"]);

function syncLayers(parentEl, layers, m, depth) {
  // remove layer elements that are no longer in the model
  const keep = new Set(layers.map((l) => l._el).filter(Boolean));
  for (const e of parentEl.elements()) if (LAYER_TAGS.has(e.name) && !keep.has(e)) X.removeChild(parentEl, e);
  for (const l of layers) {
    if (!l._el) continue;
    const le = l._el;
    if (attrSnap(l) !== l._attrSnap) {
      const head = l.type === "objectgroup" ? [["color", l.color], ["draworder", l.draworder !== "topdown" ? l.draworder : undefined]] : [];
      const tail = l.type === "imagelayer" ? [["repeatx", l.repeatx ? "1" : undefined], ["repeaty", l.repeaty ? "1" : undefined]] : [];
      setAttrsKeepingUnknown(le, [...head, ...layerAttrs(l), ...tail], LAYER_KNOWN);
      if (l.type === "imagelayer" && JSON.stringify(readImage(le.first("image"))) !== JSON.stringify(l.image)) {
        const old = le.first("image"), fresh = imageEl(l.image);
        if (old && fresh) X.replaceChild(le, old, fresh, depth + 1); else if (old) X.removeChild(le, old); else if (fresh) X.insertChild(le, fresh, depth + 1, 0);
      }
    }
    syncProperties(le, l.properties, l._propsSnap, depth + 1, (el) => (l.type === "imagelayer" ? el.elements().length : 0));
    if (l.type === "tilelayer") {
      const snap = m.infinite ? JSON.stringify([...l.cells].sort()) : Buffer.from(l.data.buffer).toString("base64");
      if (snap !== l._dataSnap) {
        const old = le.first("data");
        const fresh = dataEl(l, m)(depth + 2);
        if (old) X.replaceChild(le, old, fresh, depth + 1); else X.insertChild(le, fresh, depth + 1);
      }
    } else if (l.type === "objectgroup") {
      const keepO = new Set(l.objects.map((o) => o._el).filter(Boolean));
      for (const e of le.elements("object")) if (!keepO.has(e)) X.removeChild(le, e);
      let prev = null;
      for (const o of l.objects) {
        if (!o._el) {
          const fresh = objectEl(o, m.version);
          const objs = le.elements("object");
          const idx = prev ? le.elements().indexOf(prev) + 1 : le.elements().length - objs.length;
          X.insertChild(le, fresh, depth + 1, prev ? idx : objs.length ? le.elements().indexOf(objs[0]) : undefined);
          o._el = fresh;
        } else if (objSnap(o) !== o._snap) {
          const fresh = objectEl(o, m.version);
          X.replaceChild(le, o._el, fresh, depth + 1);
          o._el = fresh;
        }
        prev = o._el;
      }
    } else if (l.type === "group") {
      syncLayers(le, l.layers, m, depth + 1);
    }
  }
  // new layers and order
  const current = parentEl.elements().filter((e) => LAYER_TAGS.has(e.name));
  const wanted = layers.map((l) => l._el);
  const sameOrder = current.length === wanted.length && current.every((e, i) => e === wanted[i]);
  if (!sameOrder) {
    for (const e of current) X.removeChild(parentEl, e);
    for (const l of layers) {
      const node = l._el || layerEl(l, m, depth + 1);
      if (!l._el) l._el = node;
      if (!node.fresh) node.depth = depth + 1;
      X.insertChild(parentEl, node, depth);
    }
  }
}

function saveTmx(m) {
  const me = m._el;
  if (JSON.stringify(MAP_KEYS.map((k) => m[k])) !== m._attrSnap) setAttrsKeepingUnknown(me, mapAttrs(m), new Set(MAP_KEYS));
  syncProperties(me, m.properties, m._propsSnap, 0, (el) => (el.first("editorsettings") ? 1 : 0));
  // tilesets
  const keepT = new Set(m.tilesets.map((t) => t._el).filter(Boolean));
  for (const e of me.elements("tileset")) if (!keepT.has(e)) X.removeChild(me, e);
  for (const ref of m.tilesets) {
    if (ref._el) continue;
    const fresh = tilesetEl(ref, m.version);
    const els = me.elements();
    const lastTs = me.elements("tileset").pop();
    const firstLayer = els.find((e) => LAYER_TAGS.has(e.name));
    X.insertChild(me, fresh, 0, lastTs ? els.indexOf(lastTs) + 1 : firstLayer ? els.indexOf(firstLayer) : undefined);
    ref._el = fresh;
  }
  syncLayers(me, m.layers, m, 0);
  return X.serialize(m._doc);
}

module.exports = { loadTmx, saveTmx, loadTsx, loadTemplate, allLayers, eff, readProperties, scalarFromString, scalarToString, FLIP_MASK, layerEl, objectEl, propertiesEl };
