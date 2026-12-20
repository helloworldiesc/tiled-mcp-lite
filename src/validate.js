"use strict";
// Read-only checks of a loaded map (shared by both editions).
const fs = require("fs");
const path = require("path");

function validate(tm) {
  const m = tm.m;
  const issues = [];
  const ids = new Map(), lids = new Map();
  for (const ref of m.tilesets) {
    if (!ref.ts) { issues.push(`Tileset ${ref.source} could not be loaded: ${ref.error}`); continue; }
    if (ref.ts.image && ref.ts.image.source && !fs.existsSync(path.resolve(ref.ts.dir, ref.ts.image.source))) issues.push(`Tileset "${ref.ts.name}": image ${ref.ts.image.source} is missing`);
  }
  for (const l of tm.allLayers()) {
    if (l.id && lids.has(l.id)) issues.push(`Layer id ${l.id} is used twice ("${lids.get(l.id)}" and "${l.name}")`);
    lids.set(l.id, l.name);
    if (m.nextlayerid && l.id >= m.nextlayerid) issues.push(`Layer "${l.name}" has id ${l.id} but nextlayerid is ${m.nextlayerid}`);
    if (l.type === "tilelayer") {
      let bad = 0;
      const b = tm.bounds(l);
      for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) { const g = tm.cell(l, x, y); if (g && !tm.tileOf(g)) bad++; }
      if (bad) issues.push(`Layer "${l.name}": ${bad} cells use tiles that are in no tileset`);
    }
    if (l.type === "objectgroup") for (const o of l.objects) {
      if (ids.has(o.id)) issues.push(`Object id ${o.id} is used twice`);
      ids.set(o.id, true);
      if (o.id >= m.nextobjectid) issues.push(`Object #${o.id} has an id >= nextobjectid (${m.nextobjectid})`);
      if (o._tplError) issues.push(`Object #${o.id}: template ${o.template} could not be loaded (${o._tplError})`);
      const gid = o._own.has("gid") ? o.gid : 0;
      if (gid && !tm.tileOf(gid)) issues.push(`Object #${o.id} uses a tile that is in no tileset`);
    }
    if (l.type === "imagelayer" && l.image && l.image.source && !fs.existsSync(path.resolve(tm.dir, l.image.source))) issues.push(`Image layer "${l.name}": ${l.image.source} is missing`);
  }
  return issues.length ? `${issues.length} problem(s):\n- ${issues.join("\n- ")}` : "No problems found: tiles, ids, templates and files all check out.";
}

module.exports = { validate };
