#!/usr/bin/env node
"use strict";
// Tiled MCP server: stdio JSON-RPC (Model Context Protocol), zero dependencies.
const fs = require("fs");
const path = require("path");
const { TiledMap } = require("./map");
const read = require("./read");
const R = require("./render");
const W = require("./wang");
// The full edition ships the editing modules; a read-only edition can leave ops.js out.
let ops = null;
try { ops = require("./ops"); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
const EDITION = ops ? "full" : "lite";
const STORE_URL = "https://strelizas.itch.io/tiled-mcp";

const VERSION = "1.0.1";
let map = null;

function getMap(args) {
  // TILED_MAP may come from an extension setting left blank (empty or an unfilled ${...} placeholder)
  const envMap = /^\s*$|\$\{/.test(process.env.TILED_MAP || "") ? null : process.env.TILED_MAP;
  const p = args.map || (map ? map.file : envMap);
  if (!p) throw new Error("No map open. Call tiled_open_map with the path to your .tmx or .tmj file first.");
  const full = path.resolve(p);
  if (!map || map.file !== full) map = new TiledMap(full);
  else map.refreshIfChanged();
  return map;
}

function edit(args, fn) {
  const tm = getMap(args);
  let result;
  try {
    result = fn(tm);
  } catch (e) {
    tm.reload(); // drop half-applied changes
    throw e;
  }
  if (args.dryRun) { tm.reload(); return `[dry run, nothing written] ${result}`; }
  tm.save();
  return result;
}

const S = (type, description, extra = {}) => ({ type, description, ...extra });
const mapArg = S("string", "Path to the .tmx/.tmj map. Optional after tiled_open_map.");
const layerArg = S("string", "Layer name, \"Group/Name\" path, or layer id");
const dryRunArg = S("boolean", "Check the edit without writing anything");
const cellList = S("array", "List of [x, y] cells", { items: { type: "array", items: { type: "integer" } } });
const rectArg = (d) => S("array", d, { items: { type: "integer" }, minItems: 4, maxItems: 4 });
const tileArg = S(["string", "integer", "object"], "Tile as \"Tileset:id\" (e.g. \"terrain:12\"), a tile class name, or a raw gid. \"empty\" erases.");
const shapeProps = {
  cells: cellList,
  rect: rectArg("Filled rectangle [x, y, width, height] in cells"),
  outline: rectArg("Rectangle outline [x, y, width, height] in cells"),
  line: S("array", "Line through cells [x0, y0, x1, y1, x2, y2, ...]", { items: { type: "integer" } }),
  ellipse: rectArg("Filled ellipse inside [x, y, width, height] in cells"),
};
const flipProps = {
  flipH: S("boolean", "Flip horizontally"), flipV: S("boolean", "Flip vertically"),
  rotate: S("integer", "Rotate clockwise: 90, 180 or 270"),
};
const propsArg = S("object", "Custom properties: {\"name\": value}. Type is inferred (int, float, bool, string); for others pass {\"type\": \"color\"|\"file\"|\"object\", \"value\": ...}. null removes a property.");

// Check and gently coerce arguments against a tool's schema, so a confused client gets a
// clear message instead of an odd result: numbers for names become strings, "3" becomes 3,
// "true" becomes true, null means "not given". Unknown argument names are refused.
function typeOf(v) {
  if (v === null || v === undefined) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}
function coerce(v, schema, where) {
  const types = [].concat(schema.type || []);
  if (!types.length) return v;
  let t = typeOf(v);
  const accepts = (x) => types.includes(x) || (x === "integer" && types.includes("number"));
  if (!accepts(t)) {
    if (t === "string" && v.trim() !== "" && !isNaN(Number(v)) && (accepts(typeOf(Number(v))))) v = Number(v);
    else if (t === "string" && /^(true|false)$/i.test(v) && types.includes("boolean")) v = /^true$/i.test(v);
    else if ((t === "integer" || t === "number") && types.includes("string")) v = String(v);
    else if (t === "number" && types.includes("integer") && Number.isFinite(v)) throw new Error(`${where} must be a whole number, got ${v}`);
    else throw new Error(`${where} must be ${types.join(" or ").replace("integer", "a whole number").replace("array", "a list").replace("object", "an object {...}")}, got ${t === "null" ? "null" : t === "array" ? "a list" : t === "object" ? "an object" : JSON.stringify(v)}`);
    t = typeOf(v);
  }
  if ((t === "integer" || t === "number") && !Number.isFinite(v)) throw new Error(`${where} must be a finite number`);
  if (schema.enum && !schema.enum.includes(v)) throw new Error(`${where} must be one of: ${schema.enum.join(", ")}`);
  if (t === "array") {
    if (schema.minItems !== undefined && v.length < schema.minItems) throw new Error(`${where} needs ${schema.minItems === schema.maxItems ? "exactly" : "at least"} ${schema.minItems} items, got ${v.length}`);
    if (schema.maxItems !== undefined && v.length > schema.maxItems) throw new Error(`${where} takes at most ${schema.maxItems} items, got ${v.length}`);
    if (schema.items) v = v.map((x, i) => coerce(x, schema.items, `${where}[${i}]`));
  }
  return v;
}
function checkArgs(tool, args) {
  if (typeOf(args) !== "object") throw new Error("Arguments must be an object {...}");
  const props = tool.inputSchema.properties || {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (!(k in props)) throw new Error(`${tool.name} has no argument "${k}". Arguments: ${Object.keys(props).join(", ")}`);
    if (v === null || v === undefined) continue;
    out[k] = coerce(v, props[k], `"${k}"`);
  }
  for (const r of tool.inputSchema.required || []) if (out[r] === undefined || out[r] === "") throw new Error(`${tool.name} needs "${r}"`);
  return out;
}

function text(s) { return { text: s }; }
const text_ = text;

const tools = [
  // ---------------- reading ----------------
  {
    name: "tiled_open_map",
    description: "Open a Tiled map (.tmx or .tmj) and return its structure: size, orientation, tilesets (with tile classes and terrain sets), the layer tree, map properties and object counts. Call this first.",
    inputSchema: { type: "object", properties: { path: S("string", "Path to the .tmx or .tmj file") }, required: ["path"] },
    run: (a) => { map = new TiledMap(path.resolve(a.path)); return text(read.summary(map)); },
  },
  {
    name: "tiled_new_map",
    edit: true,
    description: "Create a new, empty map file (.tmx, or .tmj for JSON) with tile layers and an object layer, optionally using a tileset (.tsx/.tsj, or a PNG to cut into tiles), and open it.",
    inputSchema: {
      type: "object",
      properties: {
        path: S("string", "New file path ending in .tmx or .tmj"), width: S("integer", "Width in cells (default 30)"), height: S("integer", "Height in cells (default 20)"),
        tileWidth: S("integer", "Tile width px (default: the tileset's, else 16)"), tileHeight: S("integer", "Tile height px"),
        tileset: S("string", "A .tsx/.tsj tileset or a PNG image, relative to the new map"), tilesetName: S("string", "Name for a tileset made from a PNG"),
        orientation: S("string", "orthogonal (default) or isometric", { enum: ["orthogonal", "isometric"] }),
        layers: S("array", "Tile layer names, bottom first (default [\"Ground\"])", { items: { type: "string" } }),
        objectLayer: S("boolean", "Add an object layer named Objects (default true)"), objectLayerName: S("string", "Name of that object layer (default Objects)"), overwrite: S("boolean", "Replace an existing file"),
      },
      required: ["path"],
    },
    run: (a) => {
      const file = path.resolve(a.path);
      if (fs.existsSync(file) && !a.overwrite) throw new Error(`${file} already exists. Open it with tiled_open_map, or pass overwrite: true.`);
      const text = ops.newMapText(file, a);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if (fs.existsSync(file)) { map = new TiledMap(file); map.backup(); }
      fs.writeFileSync(file, text);
      map = new TiledMap(file);
      return text_(`Created ${file}.\n\n` + read.summary(map));
    },
  },
  {
    name: "tiled_get_layer",
    description: "Read a layer. Tile layers come back as an ASCII grid (one character per cell, '.' empty) with a legend naming each tile; object layers as a list of objects with positions and properties. terrain: true shows a tile layer as terrain names instead (for maps with terrain sets).",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, layer: layerArg,
        x: S("integer", "First column (default: layer start)"), y: S("integer", "First row"),
        width: S("integer", "Columns to show (max 200)"), height: S("integer", "Rows to show (max 200)"),
        terrain: S(["boolean", "string"], "Show terrains instead of tiles; true, or the terrain set's name"),
      },
      required: ["layer"],
    },
    run: (a) => {
      const tm = getMap(a);
      if (!a.terrain) return text(read.readLayer(tm, a.layer, a));
      const l = tm.layer(a.layer, "tilelayer");
      const set = W.findWangSet(tm, typeof a.terrain === "string" ? a.terrain : undefined);
      const b0 = tm.bounds(l);
      const b = { x: a.x ?? b0.x, y: a.y ?? b0.y, w: Math.min(a.width ?? b0.w, 200), h: Math.min(a.height ?? b0.h, 200) };
      const v = W.terrainView(tm, l, set, b);
      return text([`Layer "${tm.layerPath(l)}" by terrain (set "${set.ws.name}"), cells x ${b.x}..${b.x + b.w - 1}. "." empty, "?" a tile outside the set.`, ...v.rows, "", ...v.legend].join("\n"));
    },
  },
  {
    name: "tiled_find_objects",
    description: "Find objects across all object layers by name (substring), class, property (and value), layer or region. Returns id, position (px and cell), size, shape or tile, and properties.",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, name: S("string", "Name contains"), class: S("string", "Class (type) equals"),
        property: S("string", "Has this property"), value: S(["string", "number", "boolean"], "...with this value"),
        layer: layerArg, region: rectArg("Only inside [x, y, width, height] in cells"), limit: S("integer", "Max results (default 200)"),
      },
    },
    run: (a) => text(read.findObjects(getMap(a), a)),
  },
  {
    name: "tiled_tileset_info",
    description: "Details of a tileset: tile count and size, tiles with classes, properties, animations or probabilities, and its terrain sets. Use with tiled_render_tileset to pick tiles.",
    inputSchema: { type: "object", properties: { map: mapArg, tileset: S("string", "Tileset name (optional if the map has one)") } },
    run: (a) => { const tm = getMap(a); return text(read.tilesetInfo(tm, tm.tileset(a.tileset))); },
  },
  {
    name: "tiled_render_map",
    description: "Render the map to an image as it looks in Tiled: tile layers with flips, objects (tiles, shapes, text, names), image layers, opacity and offsets. Works for orthogonal, isometric, staggered and hexagonal maps. Use grid: true (orthogonal) to see cell coordinates before and after edits.",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg,
        grid: S("boolean", "Overlay the cell grid with coordinates (orthogonal maps)"),
        region: rectArg("Only render [x, y, width, height] in cells"),
        layers: S("array", "Only these layers (names or paths), hidden ones included", { items: { type: "string" } }),
        hide: S("array", "Leave out these layers", { items: { type: "string" } }),
        objects: S("boolean", "Draw objects (default true)"),
        labels: S("boolean", "Name tags on objects (default true)"),
        scale: S("number", "Zoom (default: fit about 1600px)"),
      },
    },
    run: (a) => {
      const tm = getMap(a);
      const opts = { grid: a.grid, layers: a.layers, hide: a.hide, objects: a.objects, labels: a.labels, scale: a.scale };
      if (a.region) opts.region = { x: a.region[0], y: a.region[1], w: a.region[2], h: a.region[3] };
      const r = R.renderMap(tm, opts);
      const m = tm.m;
      const note = `${path.basename(tm.file)}: ${m.infinite ? "infinite" : `${m.width}x${m.height}`} ${m.orientation} map, cells ${m.tilewidth}x${m.tileheight}px, rendered at ${+r.scale.toFixed(3)}x` +
        (r.gridOffset ? `. Numbers on the edges are cell coordinates (x along the top, y down the left).` : "") +
        (r.missingImages.length ? `. Missing images: ${r.missingImages.join(", ")}` : "");
      return { image: r.png, text: note };
    },
  },
  {
    name: "tiled_render_tileset",
    description: "Show a tileset's tiles with their ids underneath, to choose tiles for tiled_paint_tiles (refer to them as \"Tileset:id\").",
    inputSchema: { type: "object", properties: { map: mapArg, tileset: S("string", "Tileset name (optional if the map has one)"), scale: S("integer", "Zoom") } },
    run: (a) => {
      const tm = getMap(a);
      const ref = tm.tileset(a.tileset);
      const r = R.renderTileset(tm, ref, { scale: a.scale });
      return { image: r.png, text: `"${ref.ts.name}": ${r.count} tiles, ${r.columns} per row. The number under each tile is its id: paint it as "${ref.ts.name}:<id>".` + (r.missingImages.length ? ` Missing images: ${r.missingImages.join(", ")}` : "") };
    },
  },
  {
    name: "tiled_validate",
    description: "Check the map for problems: missing tileset or image files, tiles from no tileset, duplicate or out-of-range ids, broken templates.",
    inputSchema: { type: "object", properties: { map: mapArg } },
    run: (a) => text(require("./validate").validate(getMap(a))),
  },

  // ---------------- editing ----------------
  {
    name: "tiled_paint_tiles",
    edit: true,
    description: "Paint tiles on a tile layer: single cells, rectangles, outlines, lines, ellipses, a flood fill, or an ASCII stamp with a legend (best for rooms and structures). tile: \"empty\" erases. Saved at once with a backup; tiled_undo reverts.",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, layer: layerArg, tile: tileArg, ...shapeProps, ...flipProps,
        fill: S("array", "Flood fill from [x, y]: replaces the connected area of the same tile", { items: { type: "integer" } }),
        stamp: S("object", "{ at: [x, y], rows: [\"##..##\", ...], legend: { \"#\": \"Tileset:3\", \".\": \"empty\" } }. A space leaves the cell alone; '.' erases unless the legend says otherwise."),
        force: S("boolean", "Paint even if the layer is locked"), dryRun: dryRunArg,
      },
      required: ["layer"],
    },
    run: (a) => text(edit(a, (tm) => ops.paintTiles(tm, a))),
  },
  {
    name: "tiled_replace_tiles",
    edit: true,
    description: "Swap every use of one tile for another, on one layer or all tile layers, optionally only in a region.",
    inputSchema: {
      type: "object",
      properties: { map: mapArg, from: tileArg, to: tileArg, layer: layerArg, region: rectArg("Only inside [x, y, width, height] in cells"), keepFlips: S("boolean", "Keep each cell's flips"), ...flipProps, force: S("boolean", "Include locked layers"), dryRun: dryRunArg },
      required: ["from", "to"],
    },
    run: (a) => text(edit(a, (tm) => ops.replaceTiles(tm, a))),
  },
  {
    name: "tiled_paint_terrain",
    edit: true,
    description: "Paint a terrain (from the tileset's terrain sets, e.g. Grass, Water) on cells. The matching transition tiles around the area are chosen automatically, like Tiled's terrain brush. See terrain names in tiled_open_map or tiled_tileset_info.",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, layer: layerArg, terrain: S("string", "Terrain name (or its number in the set)"), terrainSet: S("string", "Terrain set name, if several have that terrain"),
        ...shapeProps, seed: S("integer", "Changes which tile variants are picked"), fillEmpty: S("boolean", "Also put transitions on empty neighbouring cells"), force: S("boolean", "Paint even if the layer is locked"), dryRun: dryRunArg,
      },
      required: ["layer", "terrain"],
    },
    run: (a) => text(edit(a, (tm) => ops.paintTerrain(tm, a))),
  },
  {
    name: "tiled_add_object",
    edit: true,
    description: "Add an object to an object layer: a rectangle, ellipse, point, polygon, polyline, text, a tile object (tile), or an instance of a template (.tx). Position by cell ([x, y], orthogonal maps) or by x/y in pixels.",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, layer: layerArg, name: S("string", "Object name"), class: S("string", "Object class (type)"),
        shape: S("string", "rectangle (default), ellipse, point, polygon, polyline, text or capsule", { enum: ["rectangle", "ellipse", "point", "polygon", "polyline", "text", "capsule"] }),
        tile: tileArg, template: S("string", "Template file (.tx), relative to the map"),
        cell: S("array", "[x, y] cell", { items: { type: "integer" } }), x: S("number", "x in pixels"), y: S("number", "y in pixels (bottom edge for tile objects)"),
        width: S("number", "Width px"), height: S("number", "Height px"), rotation: S("number", "Degrees clockwise"),
        points: S("array", "Polygon/polyline points [[x, y], ...] relative to the object", { items: { type: "array", items: { type: "number" } } }),
        text: S("string", "Text for text objects"), pixelSize: S("integer", "Font size"), color: S("string", "Text colour #rrggbb"), wrap: S("boolean", "Wrap text"),
        halign: S("string", "Text alignment", { enum: ["left", "center", "right", "justify"] }), valign: S("string", "Text vertical alignment", { enum: ["top", "center", "bottom"] }),
        visible: S("boolean", "Visible (default true)"), properties: propsArg, ...flipProps, dryRun: dryRunArg,
      },
      required: ["layer"],
    },
    run: (a) => text(edit(a, (tm) => ops.addObject(tm, a))),
  },
  {
    name: "tiled_update_object",
    edit: true,
    description: "Change an object by id: name, class, position (cell, x/y, or dx/dy to move), size, rotation, tile, points, text, visibility, properties, or move it to another layer.",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, id: S("integer", "Object id"), name: S("string", "New name"), class: S("string", "New class"),
        cell: S("array", "[x, y] cell", { items: { type: "integer" } }), x: S("number", "x px"), y: S("number", "y px"), dx: S("number", "Move by px"), dy: S("number", "Move by px"),
        width: S("number", "Width px"), height: S("number", "Height px"), rotation: S("number", "Degrees"), tile: tileArg,
        points: S("array", "New points", { items: { type: "array", items: { type: "number" } } }), text: S("string", "New text"),
        visible: S("boolean", "Visibility"), properties: propsArg, layer: S("string", "Move to this object layer"), ...flipProps, dryRun: dryRunArg,
      },
      required: ["id"],
    },
    run: (a) => text(edit(a, (tm) => ops.updateObject(tm, a))),
  },
  {
    name: "tiled_delete_objects",
    edit: true,
    description: "Delete objects by id.",
    inputSchema: { type: "object", properties: { map: mapArg, ids: S("array", "Object ids", { items: { type: "integer" } }), dryRun: dryRunArg }, required: ["ids"] },
    run: (a) => text(edit(a, (tm) => ops.deleteObjects(tm, a))),
  },
  {
    name: "tiled_set_properties",
    edit: true,
    description: "Set or remove custom properties on the map, a layer, or an object (target: \"map\", a layer name, or an object id).",
    inputSchema: {
      type: "object",
      properties: { map: mapArg, target: S(["string", "integer"], "\"map\" (default), a layer name/path, or an object id"), targetType: S("string", "\"layer\" if a layer's name is a number", { enum: ["layer", "object"] }), properties: propsArg, dryRun: dryRunArg },
      required: ["properties"],
    },
    run: (a) => text(edit(a, (tm) => ops.setProperties(tm, a))),
  },
  {
    name: "tiled_add_layer",
    edit: true,
    description: "Add a tile, object, image or group layer, above or below another layer or inside a group. New tile layers are the map's size and use the map's data encoding.",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, name: S("string", "Layer name"), type: S("string", "tile (default), object, image or group", { enum: ["tile", "object", "image", "group"] }),
        above: S("string", "Put it just above this layer"), below: S("string", "Put it just below this layer"), parent: S("string", "Inside this group"),
        class: S("string", "Layer class"), opacity: S("number", "0-1"), visible: S("boolean", "Visible"), color: S("string", "Object layer colour"),
        image: S("string", "Image for image layers"), repeatX: S("boolean", "Repeat image horizontally"), repeatY: S("boolean", "Repeat image vertically"),
        index: S("integer", "Position among its siblings (0 = bottom), instead of above/below"),
        properties: propsArg, dryRun: dryRunArg,
      },
      required: ["name"],
    },
    run: (a) => text(edit(a, (tm) => ops.addLayer(tm, a))),
  },
  {
    name: "tiled_update_layer",
    edit: true,
    description: "Change a layer: rename, class, visibility, lock, opacity, offset, parallax, tint, colour, image, properties, or reorder it (index, above, below).",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, layer: layerArg, name: S("string", "New name"), class: S("string", "Class"), visible: S("boolean", "Visible"), locked: S("boolean", "Locked"),
        opacity: S("number", "0-1"), offset: S("array", "[x, y] px", { items: { type: "number" } }), parallax: S("array", "[x, y] factors", { items: { type: "number" } }),
        tint: S("string", "#rrggbb or #aarrggbb, \"\" to clear"), color: S("string", "Object layer colour"), image: S("string", "Image layer file"),
        index: S("integer", "Position among its siblings, 0 = bottom"), above: S("string", "Move just above this layer"), below: S("string", "Move just below this layer"),
        properties: propsArg, dryRun: dryRunArg,
      },
      required: ["layer"],
    },
    run: (a) => text(edit(a, (tm) => ops.updateLayer(tm, a))),
  },
  {
    name: "tiled_delete_layer",
    edit: true,
    description: "Delete a layer. Refuses non-empty layers unless deleteContent is true (a backup is kept either way).",
    inputSchema: { type: "object", properties: { map: mapArg, layer: layerArg, deleteContent: S("boolean", "Delete even if it has tiles/objects"), dryRun: dryRunArg }, required: ["layer"] },
    run: (a) => text(edit(a, (tm) => ops.deleteLayer(tm, a))),
  },
  {
    name: "tiled_resize_map",
    edit: true,
    description: "Resize a fixed-size map. offset [x, y] shifts all content by that many cells (e.g. [2, 0] adds 2 columns on the left when widening by 2). Objects move with it.",
    inputSchema: { type: "object", properties: { map: mapArg, width: S("integer", "New width in cells"), height: S("integer", "New height in cells"), offset: S("array", "[x, y] cells", { items: { type: "integer" } }), dryRun: dryRunArg } },
    run: (a) => text(edit(a, (tm) => ops.resizeMap(tm, a))),
  },
  {
    name: "tiled_add_tileset",
    edit: true,
    description: "Add a tileset to the map: an existing .tsx file (source), or a new embedded tileset cut from a PNG (image + tileWidth/tileHeight).",
    inputSchema: {
      type: "object",
      properties: {
        map: mapArg, source: S("string", ".tsx file, relative to the map"), image: S("string", "PNG file, relative to the map"),
        tileWidth: S("integer", "Tile width px (default: map's)"), tileHeight: S("integer", "Tile height px"), spacing: S("integer", "px between tiles"), margin: S("integer", "px around the image"),
        name: S("string", "Tileset name (default: image file name)"), dryRun: dryRunArg,
      },
    },
    run: (a) => text(edit(a, (tm) => ops.addTileset(tm, a))),
  },
  {
    name: "tiled_undo",
    edit: true,
    description: "Undo the last edit(s) made through this server by restoring the backup taken before it. steps=2 undoes two edits.",
    inputSchema: { type: "object", properties: { map: mapArg, steps: S("integer", "How many edits to undo (default 1)") } },
    run: (a) => {
      const tm = getMap(a);
      const list = tm.listBackups();
      const n = Math.max(1, a.steps || 1);
      if (list.length < n) throw new Error(`Only ${list.length} backup(s) available`);
      const snap = list[list.length - n];
      tm.restore(snap);
      // the restored snapshots are used up so the next undo goes further back
      for (const s of list.slice(list.length - n)) fs.rmSync(s, { force: true });
      return text(`Restored ${path.basename(snap)}. ${list.length - n} backup(s) left.`);
    },
  },
];

function available() { return tools.filter((t) => ops || !t.edit); }

// ------------------------------------------------------------------ JSON-RPC over stdio
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\n"); }

function toContent(result) {
  if (result && Buffer.isBuffer(result.image)) {
    return [{ type: "image", data: result.image.toString("base64"), mimeType: "image/png" }, { type: "text", text: result.text || "" }];
  }
  if (result && typeof result.text === "string") return [{ type: "text", text: result.text }];
  return [{ type: "text", text: JSON.stringify(result, null, 1) }];
}

const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];

function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => id !== undefined && send({ jsonrpc: "2.0", id, error: { code, message } });
  switch (method) {
    case "initialize": {
      const asked = params && params.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: ops ? "tiled-mcp" : "tiled-mcp-lite", version: VERSION },
        instructions: ops
          ? "Tools to read, render and edit Tiled maps (.tmx/.tmj). Start with tiled_open_map. Every edit is saved at once with a backup and keeps the rest of the file exactly as Tiled wrote it; tiled_undo reverts. Render with tiled_render_map (grid: true) to check your work. If the map is open in Tiled, Tiled will offer to reload it after an edit."
          : `Tiled MCP Lite: read, inspect and render Tiled maps (read-only). Start with tiled_open_map. Editing (tiles, terrain, objects, layers, undo) is in the full edition: ${STORE_URL}`,
      });
    }
    case "ping": return reply({});
    case "tools/list": return reply({ tools: available().map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const tool = tools.find((t) => t.name === (params && params.name));
      if (tool && tool.edit && !ops) return reply({ content: [{ type: "text", text: `${tool.name} is part of the full edition of Tiled MCP (tiles, terrain, objects, layers, undo): ${STORE_URL}` }], isError: true });
      if (!tool) return fail(-32602, `Unknown tool ${params && params.name}`);
      try {
        return reply({ content: toContent(tool.run(checkArgs(tool, params.arguments || {}))) });
      } catch (e) {
        return reply({ content: [{ type: "text", text: "Error: " + e.message }], isError: true });
      }
    }
    case "resources/list": return reply({ resources: [] });
    case "prompts/list": return reply({ prompts: [] });
    default:
      if (method && method.startsWith("notifications/")) return;
      return fail(-32601, `Method not found: ${method}`);
  }
}

if (require.main === module) {
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue; }
      try { handle(msg); } catch (e) { process.stderr.write(String(e && e.stack) + "\n"); }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

module.exports = { tools, handle, EDITION, VERSION };
