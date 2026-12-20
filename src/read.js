"use strict";
// Read-only views of a Tiled map for the assistant: structure, ASCII tile maps, objects.
const path = require("path");
const { eff } = require("./tmx");

const propText = (props) => (props || []).map((p) => `${p.name}=${p.type === "class" ? "{...}" : p.type === "list" ? "[...]" : JSON.stringify(p.value)}${p.type !== "string" && p.type !== "class" && p.type !== "list" ? ` (${p.type})` : ""}`).join(", ");

function summary(tm) {
  const m = tm.m;
  const lines = [];
  lines.push(`Map ${path.basename(tm.file)} (${tm.format.toUpperCase()}${m.tiledversion ? `, saved by Tiled ${m.tiledversion}` : ""})`);
  lines.push(`${m.orientation}${m.orientation === "hexagonal" ? ` (side ${m.hexsidelength || 0}, stagger ${m.staggeraxis || "y"}/${m.staggerindex || "odd"})` : m.orientation === "staggered" ? ` (stagger ${m.staggeraxis || "y"}/${m.staggerindex || "odd"})` : ""}, ${m.infinite ? "infinite" : `${m.width}x${m.height} tiles`}, tiles ${m.tilewidth}x${m.tileheight}px${m.infinite ? "" : ` (${m.width * m.tilewidth}x${m.height * m.tileheight}px)`}, render order ${m.renderorder}`);
  if (m.class) lines.push(`Class: ${m.class}`);
  if (m.backgroundcolor) lines.push(`Background: ${m.backgroundcolor}`);
  if ((m.properties || []).length) lines.push(`Properties: ${propText(m.properties)}`);
  lines.push("", "Tilesets:");
  for (const ref of m.tilesets) {
    if (!ref.ts) { lines.push(`- ${ref.source} (firstgid ${ref.firstgid}): COULD NOT LOAD: ${ref.error}`); continue; }
    const ts = ref.ts;
    const n = tm.tileCount(ref);
    const where = ref.source ? `external ${ref.source}` : "embedded";
    const img = ts.isCollection ? "image collection" : `${ts.image.source} (${ts.columns} columns)`;
    lines.push(`- "${ts.name}" ids 0-${n - 1} (gids ${ref.firstgid}-${ref.firstgid + n - 1}), ${ts.tilewidth}x${ts.tileheight}px, ${img}, ${where}`);
    const classes = new Map();
    for (const t of ts.tiles.values()) if (t.type) classes.set(t.type, [...(classes.get(t.type) || []), t.id]);
    if (classes.size) lines.push(`    tile classes: ${[...classes].slice(0, 30).map(([c, ids]) => `${c} [${ids.slice(0, 6).join(",")}${ids.length > 6 ? ",..." : ""}]`).join("; ")}`);
    const withProps = [...ts.tiles.values()].filter((t) => (t.properties || []).length);
    if (withProps.length) lines.push(`    ${withProps.length} tiles have properties, e.g. ${withProps.slice(0, 3).map((t) => `${t.id}: ${propText(t.properties)}`).join("; ")}`);
    const anim = [...ts.tiles.values()].filter((t) => t.animation);
    if (anim.length) lines.push(`    animated tiles: ${anim.slice(0, 10).map((t) => t.id).join(", ")}`);
    for (const w of ts.wangsets) lines.push(`    terrain set "${w.name}" (${w.type}): ${w.colors.map((c) => c.name || "?").join(", ")} — ${w.wangtiles.length} tiles; paint with tiled_paint_terrain`);
  }
  lines.push("", "Layers (bottom to top):");
  const walk = (layers, depth) => {
    for (const l of layers) {
      const pad = "  ".repeat(depth);
      const flags = [!l.visible && "hidden", l.locked && "locked", l.opacity !== 1 && `opacity ${l.opacity}`, (l.offsetx || l.offsety) && `offset ${l.offsetx},${l.offsety}`, l.class && `class ${l.class}`].filter(Boolean);
      let info = "";
      if (l.type === "tilelayer") {
        let used = 0;
        const b = tm.bounds(l);
        for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) if (tm.cell(l, x, y)) used++;
        info = `${used} tiles painted${m.infinite ? ` in ${b.w}x${b.h} at ${b.x},${b.y}` : ""}`;
      } else if (l.type === "objectgroup") {
        const cls = new Map();
        for (const o of l.objects) { const c = eff(o, "type") || (eff(o, "gid") ? "tile" : eff(o, "shape") || "rectangle"); cls.set(c, (cls.get(c) || 0) + 1); }
        info = `${l.objects.length} objects${cls.size ? ` (${[...cls].map(([c, n]) => `${n} ${c}`).join(", ")})` : ""}`;
      } else if (l.type === "imagelayer") info = l.image ? l.image.source : "no image";
      lines.push(`${pad}- [${l.id}] "${l.name}" ${l.type}${info ? ": " + info : ""}${flags.length ? ` (${flags.join(", ")})` : ""}${(l.properties || []).length ? ` props: ${propText(l.properties)}` : ""}`);
      if (l.type === "group") walk(l.layers, depth + 1);
    }
  };
  walk(m.layers, 0);
  lines.push("", `Next layer id ${m.nextlayerid}, next object id ${m.nextobjectid}.`);
  return lines.join("\n");
}

const CHARS = "#ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789@$%&*+=~^<>(){}[]!;:|";

/** A tile layer as ASCII (one character per cell) with a legend, or an object layer as a list. */
function readLayer(tm, ref, opts = {}) {
  const l = tm.layer(ref);
  if (l.type === "objectgroup") return listObjects(tm, l.objects.map((o) => ({ layer: l, o })), opts);
  if (l.type === "group") return `"${tm.layerPath(l)}" is a group with ${l.layers.length} layers: ${l.layers.map((x) => x.name).join(", ")}`;
  if (l.type === "imagelayer") return `Image layer "${tm.layerPath(l)}": ${l.image ? l.image.source : "no image"}${l.repeatx ? ", repeats horizontally" : ""}${l.repeaty ? ", repeats vertically" : ""}`;
  const b0 = tm.bounds(l);
  const b = { x: opts.x ?? b0.x, y: opts.y ?? b0.y, w: Math.min(opts.width ?? b0.w, 200), h: Math.min(opts.height ?? b0.h, 200) };
  const count = new Map();
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) { const g = tm.cell(l, x, y); if (g) count.set(g, (count.get(g) || 0) + 1); }
  const sorted = [...count].sort((a, z) => z[1] - a[1]);
  const ch = new Map(sorted.slice(0, CHARS.length).map(([g], i) => [g, CHARS[i]]));
  const rows = [];
  const digits = (n) => String(n).padStart(3);
  for (let y = b.y; y < b.y + b.h; y++) {
    let r = "";
    for (let x = b.x; x < b.x + b.w; x++) { const g = tm.cell(l, x, y); r += g ? ch.get(g) || "?" : "."; }
    rows.push(`${digits(y)} ${r}`);
  }
  let head = "    ";
  for (let x = b.x; x < b.x + b.w; x++) head += x % 10 === 0 ? String(Math.floor(Math.abs(x) / 10) % 10) : x % 5 === 0 ? "+" : " ";
  const legend = sorted.slice(0, CHARS.length).map(([g, n]) => `${ch.get(g)} = ${tm.describeGid(g)} x${n}`);
  if (sorted.length > CHARS.length) legend.push(`? = ${sorted.length - CHARS.length} other tiles`);
  return [
    `Tile layer "${tm.layerPath(l)}" cells x ${b.x}..${b.x + b.w - 1}, y ${b.y}..${b.y + b.h - 1}${b0.w > 200 || b0.h > 200 ? " (cropped: pass x, y, width, height to see more)" : ""}. "." is empty. The top row of numbers marks x every 10 cells.`,
    head, ...rows, "", "Legend:", ...legend,
  ].join("\n");
}

function objectLine(tm, { layer, o }) {
  const m = tm.m;
  const shape = eff(o, "shape") || "rectangle";
  const gid = eff(o, "gid");
  const w = eff(o, "width") || 0, h = eff(o, "height") || 0;
  const parts = [`#${o.id}`];
  const name = eff(o, "name"), cls = eff(o, "type");
  if (name) parts.push(`"${name}"`);
  if (cls) parts.push(`class ${cls}`);
  parts.push(gid ? `tile ${tm.describeGid(gid)}` : shape);
  const cell = m.orientation === "orthogonal" ? ` cell ${Math.floor(o.x / m.tilewidth)},${Math.floor((gid ? o.y - 1 : o.y) / m.tileheight)}` : "";
  parts.push(`at ${+o.x.toFixed(2)},${+o.y.toFixed(2)}px${cell}`);
  if (w || h) parts.push(`size ${+w.toFixed(2)}x${+h.toFixed(2)}`);
  if (eff(o, "rotation")) parts.push(`rotation ${eff(o, "rotation")}`);
  if (shape === "polygon" || shape === "polyline") parts.push(`${eff(o, "points").length} points`);
  if (shape === "text") parts.push(`text "${(eff(o, "text") || {}).text}"`);
  if (eff(o, "visible") === false) parts.push("hidden");
  if (o.template) parts.push(`template ${o.template}`);
  const props = eff(o, "properties");
  if (props && props.length) parts.push(`props: ${propText(props)}`);
  parts.push(`[layer ${layer.name}]`);
  return parts.join(" ");
}

function listObjects(tm, items, opts = {}) {
  const limit = opts.limit || 200;
  const lines = items.slice(0, limit).map((x) => objectLine(tm, x));
  if (items.length > limit) lines.push(`... and ${items.length - limit} more (narrow the search)`);
  return items.length ? lines.join("\n") : "No objects.";
}

function findObjects(tm, a) {
  const m = tm.m;
  let items = tm.allObjects();
  if (a.layer) { const l = tm.layer(a.layer, "objectgroup"); items = items.filter((x) => x.layer === l); }
  const low = (s) => String(s || "").toLowerCase();
  if (a.name) items = items.filter((x) => low(eff(x.o, "name")).includes(low(a.name)));
  if (a.class) items = items.filter((x) => low(eff(x.o, "type")) === low(a.class));
  if (a.property) items = items.filter((x) => (eff(x.o, "properties") || []).some((p) => p.name === a.property && (a.value === undefined || String(p.value) === String(a.value))));
  if (a.region) {
    const [x0, y0, w, h] = a.region; // cells
    items = items.filter(({ o }) => { const cx = o.x / m.tilewidth, cy = o.y / m.tileheight; return cx >= x0 && cy >= y0 && cx < x0 + w && cy < y0 + h; });
  }
  return `${items.length} object${items.length === 1 ? "" : "s"}\n` + listObjects(tm, items, a);
}

function tilesetInfo(tm, ref) {
  const ts = ref.ts;
  const lines = [`Tileset "${ts.name}": ${tm.tileCount(ref)} tiles of ${ts.tilewidth}x${ts.tileheight}px, firstgid ${ref.firstgid}${ref.source ? `, file ${ref.source}` : ""}.`, `Refer to a tile as "${ts.name}:<id>".`];
  const tiles = [...ts.tiles.values()].filter((t) => t.type || (t.properties || []).length || t.animation || t.probability !== 1).sort((a, b) => a.id - b.id);
  if (tiles.length) {
    lines.push("Tiles with data:");
    for (const t of tiles.slice(0, 300)) lines.push(`  ${t.id}${t.type ? ` class ${t.type}` : ""}${(t.properties || []).length ? ` ${propText(t.properties)}` : ""}${t.animation ? ` animation ${t.animation.map((f) => f.tileid).join(">")}` : ""}${t.probability !== 1 ? ` probability ${t.probability}` : ""}`);
  }
  for (const w of ts.wangsets) {
    lines.push(`Terrain set "${w.name}" (${w.type}, ${w.wangtiles.length} tiles): ${w.colors.map((c, i) => `${i + 1}=${c.name}`).join(", ")}`);
  }
  return lines.join("\n");
}

module.exports = { summary, readLayer, findObjects, listObjects, tilesetInfo, propText };
