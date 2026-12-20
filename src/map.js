"use strict";
// A Tiled map on disk: loading (TMX or JSON), safe saving with backups, and helpers
// shared by the read, edit and render code.
const fs = require("fs");
const path = require("path");
const tmx = require("./tmx");

const BACKUP_DIR = ".tiled-mcp-backups";
const MAX_BACKUPS = 20;
const FLAG_H = 0x80000000, FLAG_V = 0x40000000, FLAG_D = 0x20000000, FLAG_HEX = 0x10000000;
const GID_MASK = 0x0fffffff;

function formatOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".tmx" || ext === ".xml") return "tmx";
  if (ext === ".tmj" || ext === ".json") return "tmj";
  throw new Error(`${path.basename(file)}: open a Tiled map (.tmx, .tmj or .json)`);
}

class TiledMap {
  constructor(file) {
    this.file = path.resolve(file);
    if (!fs.existsSync(this.file)) throw new Error(`Map not found: ${this.file}`);
    this.format = formatOf(this.file);
    this.reload();
  }

  reload() {
    if (this.format === "tmx") this.m = tmx.loadTmx(this.file);
    else this.m = require("./tmj").loadTmj(this.file);
    this.mtime = fs.statSync(this.file).mtimeMs;
  }

  refreshIfChanged() {
    if (fs.statSync(this.file).mtimeMs !== this.mtime) this.reload();
  }

  get dir() { return path.dirname(this.file); }

  // ---------- layers ----------
  allLayers() { return tmx.allLayers(this.m.layers); }

  /** Path of a layer like "Ground" or "Group/Ground". */
  layerPath(l) {
    const find = (layers, prefix) => {
      for (const x of layers) {
        const p = prefix ? `${prefix}/${x.name}` : x.name;
        if (x === l) return p;
        if (x.type === "group") { const r = find(x.layers, p); if (r) return r; }
      }
      return null;
    };
    return find(this.m.layers, "");
  }

  /** Find a layer by name, "Group/Name" path, id, or index in the flat list. */
  layer(ref, type) {
    const all = this.allLayers();
    let l = null;
    if (typeof ref === "number" || /^\d+$/.test(String(ref))) {
      const n = Number(ref);
      l = all.find((x) => x.id === n) || null;
    }
    if (!l) l = all.find((x) => this.layerPath(x) === ref) || null;
    if (!l) {
      const byName = all.filter((x) => x.name === ref);
      if (byName.length > 1) throw new Error(`Several layers are named "${ref}": use the path (${byName.map((x) => this.layerPath(x)).join(", ")}) or the layer id`);
      l = byName[0] || null;
    }
    if (!l) {
      const lower = all.filter((x) => x.name.toLowerCase() === String(ref).toLowerCase());
      if (lower.length === 1) l = lower[0];
    }
    if (!l) throw new Error(`No layer "${ref}". Layers: ${all.map((x) => `${this.layerPath(x)} (${x.type})`).join(", ")}`);
    const kind = (t) => ({ tilelayer: "a tile layer", objectgroup: "an object layer", imagelayer: "an image layer", group: "a group" })[t] || t;
    if (type && l.type !== type) throw new Error(`Layer "${this.layerPath(l)}" is ${kind(l.type)}, not ${kind(type)}`);
    return l;
  }

  parentOf(l) {
    const find = (layers, parent) => {
      for (const x of layers) {
        if (x === l) return parent;
        if (x.type === "group") { const r = find(x.layers, x); if (r !== undefined) return r; }
      }
      return undefined;
    };
    return find(this.m.layers, null);
  }

  // ---------- tiles ----------
  /** Resolve a gid (with flip flags) to its tileset and local id. */
  tileOf(gid) {
    gid = gid >>> 0;
    const id = gid & GID_MASK;
    if (!id) return null;
    let best = null;
    for (const ref of this.m.tilesets) if (ref.firstgid <= id && (!best || ref.firstgid > best.firstgid)) best = ref;
    if (!best) return null;
    return { ref: best, ts: best.ts, local: id - best.firstgid, flipH: !!(gid & FLAG_H), flipV: !!(gid & FLAG_V), flipD: !!(gid & FLAG_D), gid };
  }

  tilesetName(ref) { return ref.ts ? ref.ts.name : path.basename(ref.source || "?"); }

  tileset(ref) {
    const list = this.m.tilesets;
    if (ref === undefined || ref === null) {
      if (list.length === 1) return list[0];
      throw new Error(`This map has ${list.length} tilesets; say which: ${list.map((t) => this.tilesetName(t)).join(", ")}`);
    }
    const t = list.find((x) => this.tilesetName(x) === ref) || list.find((x) => this.tilesetName(x).toLowerCase() === String(ref).toLowerCase())
      || (/^\d+$/.test(String(ref)) ? list[Number(ref)] : null);
    if (!t) throw new Error(`No tileset "${ref}". Tilesets: ${list.map((x) => this.tilesetName(x)).join(", ")}`);
    if (!t.ts) throw new Error(`Tileset ${t.source} could not be loaded: ${t.error}`);
    return t;
  }

  tileCount(ref) {
    const ts = ref.ts;
    if (!ts) return 0;
    if (ts.isCollection) return ts.tiles.size ? Math.max(...ts.tiles.keys()) + 1 : 0;
    return ts.tilecount;
  }

  /** gid for a tile given as { tileset, id } / "Tileset:12" / a gid number / a tile class name. */
  gid(spec, flips = {}) {
    let g;
    if (spec === 0 || spec === null || spec === "empty" || spec === "") return 0;
    if (typeof spec === "number") g = spec;
    else if (typeof spec === "object") {
      const ref = this.tileset(spec.tileset);
      const id = Number(spec.id ?? spec.tileId);
      if (!Number.isInteger(id) || id < 0 || id >= this.tileCount(ref)) throw new Error(`Tile id ${spec.id} is outside tileset "${this.tilesetName(ref)}" (0-${this.tileCount(ref) - 1})`);
      g = ref.firstgid + id;
    } else {
      const s = String(spec);
      const m = /^(.*?)[:#](\d+)$/.exec(s);
      if (m) return this.gid({ tileset: m[1] || undefined, id: Number(m[2]) }, flips);
      if (/^\d+$/.test(s)) g = Number(s);
      else {
        // a tile class ("type") name
        const hits = [];
        for (const ref of this.m.tilesets) if (ref.ts) for (const t of ref.ts.tiles.values()) if (t.type === s) hits.push(ref.firstgid + t.id);
        if (!hits.length) throw new Error(`No tile "${s}". Give a tile as "Tileset:id" (e.g. "${this.tilesetName(this.m.tilesets[0] || { source: "tiles" })}:0"), a gid, or a tile class name.`);
        g = hits[0];
      }
    }
    if (!this.tileOf(g)) throw new Error(`gid ${g} is not in any tileset`);
    return (g | (flips.flipH ? FLAG_H : 0) | (flips.flipV ? FLAG_V : 0) | (flips.flipD ? FLAG_D : 0)) >>> 0;
  }

  describeGid(gid) {
    const t = this.tileOf(gid);
    if (!t) return gid ? `gid ${gid >>> 0} (no tileset)` : "empty";
    const tile = t.ts && t.ts.tiles.get(t.local);
    const flags = [t.flipH && "flipH", t.flipV && "flipV", t.flipD && "flipD"].filter(Boolean);
    return `${this.tilesetName(t.ref)}:${t.local}${tile && tile.type ? ` (${tile.type})` : ""}${flags.length ? " " + flags.join("+") : ""}`;
  }

  // ---------- cells ----------
  inBounds(l, x, y) {
    if (this.m.infinite) return true;
    return x >= 0 && y >= 0 && x < l.width && y < l.height;
  }
  cell(l, x, y) {
    if (this.m.infinite) return l.cells.get(`${x},${y}`) || 0;
    if (!this.inBounds(l, x, y)) return 0;
    return l.data[y * l.width + x] >>> 0;
  }
  setCell(l, x, y, gid) {
    if (this.m.infinite) {
      if (gid) l.cells.set(`${x},${y}`, gid >>> 0); else l.cells.delete(`${x},${y}`);
      return true;
    }
    if (!this.inBounds(l, x, y)) return false;
    l.data[y * l.width + x] = gid >>> 0;
    return true;
  }
  /** Bounds of a tile layer: the map for finite maps, the painted area for infinite ones. */
  bounds(l) {
    if (!this.m.infinite) return { x: 0, y: 0, w: l.width, h: l.height };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [k, gid] of l.cells) {
      if (!gid) continue;
      const [x, y] = k.split(",").map(Number);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    if (x0 === Infinity) return { x: 0, y: 0, w: this.m.width, h: this.m.height };
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  // ---------- objects ----------
  allObjects() {
    const out = [];
    for (const l of this.allLayers()) if (l.type === "objectgroup") for (const o of l.objects) out.push({ layer: l, o });
    return out;
  }
  object(id) {
    const hit = this.allObjects().find((x) => x.o.id === Number(id));
    if (!hit) throw new Error(`No object with id ${id}`);
    return hit;
  }

  // ---------- saving ----------
  backup() {
    const bdir = path.join(this.dir, BACKUP_DIR);
    fs.mkdirSync(bdir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const base = path.basename(this.file);
    const dst = path.join(bdir, `${base}.${stamp}`);
    fs.copyFileSync(this.file, dst);
    const all = this.listBackups();
    for (const old of all.slice(0, Math.max(0, all.length - MAX_BACKUPS))) fs.rmSync(old, { force: true });
    return dst;
  }
  listBackups() {
    const bdir = path.join(this.dir, BACKUP_DIR);
    if (!fs.existsSync(bdir)) return [];
    const base = path.basename(this.file) + ".";
    return fs.readdirSync(bdir).filter((d) => d.startsWith(base)).sort().map((d) => path.join(bdir, d));
  }
  restore(file) {
    fs.copyFileSync(file, this.file);
    this.reload();
  }

  serialize() {
    return this.format === "tmx" ? tmx.saveTmx(this.m) : require("./tmj").saveTmj(this.m);
  }

  save() {
    if (fs.statSync(this.file).mtimeMs !== this.mtime) {
      throw new Error("The map changed on disk since it was loaded (was it saved in Tiled?). Nothing was written. Call tiled_open_map again, then repeat the edit.");
    }
    const out = this.serialize();
    const snap = this.backup();
    const tmp = this.file + ".tmp-tiled-mcp";
    fs.writeFileSync(tmp, out);
    fs.renameSync(tmp, this.file);
    this.mtime = fs.statSync(this.file).mtimeMs;
    this.reload(); // fresh element links and snapshots for the next edit
    return snap;
  }
}

module.exports = { TiledMap, FLAG_H, FLAG_V, FLAG_D, FLAG_HEX, GID_MASK, BACKUP_DIR };
