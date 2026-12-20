"use strict";
// Terrain painting with Tiled terrain sets ("Wang sets").
// A wang id lists 8 colours clockwise from the top edge:
//   0 top, 1 top-right, 2 right, 3 bottom-right, 4 bottom, 5 bottom-left, 6 left, 7 top-left
// (even indexes are edges, odd ones corners; 0 means "any").
// Painting a terrain on cells makes those cells that terrain all over; their neighbours
// get transition tiles whose shared corners/edges match. Written from the format
// description, independently of Tiled's own brush.

const CORNERS = [1, 3, 5, 7];
const EDGES = [0, 2, 4, 6];

/** All terrain sets in the map's tilesets. */
function wangSets(tm) {
  const out = [];
  for (const ref of tm.m.tilesets) {
    if (!ref.ts) continue;
    ref.ts.wangsets.forEach((ws, i) => out.push({ ref, ws, index: i }));
  }
  return out;
}

function findWangSet(tm, setName, colorName) {
  const all = wangSets(tm);
  if (!all.length) throw new Error("No tileset in this map has a terrain set. Paint tiles directly with tiled_paint_tiles, or add a terrain set in Tiled first.");
  let pool = all;
  if (setName) {
    pool = all.filter((s) => s.ws.name === setName || s.ws.name.toLowerCase() === String(setName).toLowerCase());
    if (!pool.length) throw new Error(`No terrain set "${setName}". Terrain sets: ${all.map((s) => `"${s.ws.name}" (${s.ws.colors.map((c) => c.name).join(", ")})`).join("; ")}`);
  }
  if (colorName !== undefined) {
    const hits = pool.filter((s) => colorIndex(s.ws, colorName, false) > 0);
    if (hits.length === 1) return hits[0];
    if (!hits.length) throw new Error(`No terrain "${colorName}". Terrains: ${pool.map((s) => `${s.ws.name}: ${s.ws.colors.map((c) => c.name).join(", ")}`).join("; ")}`);
    pool = hits;
  }
  if (pool.length > 1) throw new Error(`Several terrain sets have that terrain; pass terrainSet: ${pool.map((s) => s.ws.name).join(", ")}`);
  return pool[0];
}

function colorIndex(ws, name, strict = true) {
  if (typeof name === "number" || /^\d+$/.test(String(name))) {
    const n = Number(name);
    if (n >= 1 && n <= ws.colors.length) return n;
  }
  const i = ws.colors.findIndex((c) => c.name === name);
  if (i >= 0) return i + 1;
  const j = ws.colors.findIndex((c) => (c.name || "").toLowerCase() === String(name).toLowerCase());
  if (j >= 0) return j + 1;
  if (strict) throw new Error(`Terrain set "${ws.name}" has no terrain "${name}". Its terrains: ${ws.colors.map((c, k) => `${k + 1}=${c.name}`).join(", ")}`);
  return 0;
}

function positions(ws) {
  return ws.type === "corner" ? CORNERS : ws.type === "edge" ? EDGES : [...EDGES, ...CORNERS];
}

/** Lookups for one terrain set: gid -> wang id, and candidate tiles. */
function index(tm, set) {
  const { ref, ws } = set;
  const byGid = new Map();
  const cands = [];
  for (const wt of ws.wangtiles) {
    const gid = ref.firstgid + wt.tileid;
    byGid.set(gid, wt.wangid);
    const tile = ref.ts.tiles.get(wt.tileid);
    cands.push({ gid, wangid: wt.wangid, p: tile ? tile.probability : 1 });
  }
  return { byGid, cands };
}

function rand(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The best tile for a wanted wang id (0 = don't care). Returns { gid, misses }. */
function pick(idx, want, pos, x, y, seed, current) {
  let best = [], bestMiss = Infinity;
  for (const c of idx.cands) {
    let miss = 0;
    for (const i of pos) if (want[i] && c.wangid[i] !== want[i]) miss++;
    if (miss < bestMiss) { bestMiss = miss; best = [c]; }
    else if (miss === bestMiss) best.push(c);
  }
  if (!best.length) return null;
  // keep the current tile if it fits as well as anything else
  if (current && best.some((c) => c.gid === current)) return { gid: current, misses: bestMiss };
  const total = best.reduce((s, c) => s + c.p, 0);
  let r = rand(x, y, seed) * total;
  for (const c of best) { r -= c.p; if (r <= 0) return { gid: c.gid, misses: bestMiss }; }
  return { gid: best[best.length - 1].gid, misses: bestMiss };
}

// Each wang id position of a cell is a "slot" shared with neighbours (corners are map
// vertices, edges are borders between two cells).
function slotKey(x, y, i) {
  switch (i) {
    case 7: return `v${x},${y}`;
    case 1: return `v${x + 1},${y}`;
    case 3: return `v${x + 1},${y + 1}`;
    case 5: return `v${x},${y + 1}`;
    case 0: return `h${x},${y}`;
    case 4: return `h${x},${y + 1}`;
    case 6: return `e${x},${y}`;
    case 2: return `e${x + 1},${y}`;
  }
}
function slotCells(key) {
  const [x, y] = key.slice(1).split(",").map(Number);
  if (key[0] === "v") return [[x - 1, y - 1], [x, y - 1], [x - 1, y], [x, y]];
  if (key[0] === "h") return [[x, y - 1], [x, y]];
  return [[x - 1, y], [x, y]];
}

/**
 * Paint terrain `color` on `cells` ([[x,y],...]) of tile layer `l`.
 *
 * Works on the corners/edges cells share ("slots"), ring by ring around the painted area:
 * 1. the painted cells' slots become the terrain and are frozen;
 * 2. for ring k = 1, 2, ... (cells k steps from the painted area), if any cell of the ring
 *    no longer forms an existing tile, the ring's outer slots are re-coloured as one
 *    closed loop: several starting colourings are tried (as it was, or one buffer terrain
 *    all round) and improved cell by cell, scoring broken cells in the ring, broken cells
 *    in the next ring, and the number of changes. The ring is then frozen. Because whole
 *    rings are settled, a fix closes around the painted area instead of running off
 *    across the map;
 * 3. every touched cell gets a tile matching its slots (weighted by tile probability,
 *    keeping the current tile when it already matches).
 * Empty cells and tiles from outside the terrain set are left alone.
 */
function paintTerrain(tm, l, set, color, cells, opts = {}) {
  const ws = set.ws;
  const c = colorIndex(ws, color);
  const idx = index(tm, set);
  const pos = positions(ws);
  const seed = opts.seed ?? 1;
  const MAX_RING = opts.maxRing ?? 8;
  const key = (x, y) => `${x},${y}`;
  const painted = new Set(cells.map(([x, y]) => key(x, y)));
  const curGid = (x, y) => tm.cell(l, x, y) & 0x0fffffff;
  const ours = (x, y) => {
    if (!tm.inBounds(l, x, y)) return false;
    if (painted.has(key(x, y))) return true;
    const g = curGid(x, y);
    return g ? idx.byGid.has(g) : !!opts.fillEmpty;
  };
  // original slot colours, learned lazily from the current tiles
  const orig = new Map(), learned = new Set();
  const learn = (x, y) => {
    const k = key(x, y);
    if (learned.has(k)) return;
    learned.add(k);
    const id = idx.byGid.get(curGid(x, y));
    if (!id) return;
    for (const i of pos) { const sk = slotKey(x, y, i); if (!orig.has(sk) && id[i]) orig.set(sk, id[i]); }
  };
  const slots = new Map(); // changed colours
  const colorOf = (sk) => (slots.has(sk) ? slots.get(sk) : orig.get(sk) || 0);
  const wantOf = (x, y, over) => {
    const w = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const i of pos) { const sk = slotKey(x, y, i); w[i] = over && over.has(sk) ? over.get(sk) : colorOf(sk); }
    return w;
  };
  const fits = (cand, want) => pos.every((i) => !want[i] || cand.wangid[i] === want[i]);
  const memo = new Map();
  const anyFits = (want) => {
    const k = want.join(",");
    let v = memo.get(k);
    if (v === undefined) { v = idx.cands.some((cand) => fits(cand, want)); memo.set(k, v); }
    return v;
  };
  const valid = (x, y, over) => !ours(x, y) || anyFits(wantOf(x, y, over));

  // distance of each nearby cell from the painted area (Chebyshev), by rings
  const dist = new Map();
  const rings = [cells.map(([x, y]) => [x, y])];
  for (const [x, y] of cells) dist.set(key(x, y), 0);
  for (let k = 1; k <= MAX_RING + 1; k++) {
    const ring = [];
    for (const [x, y] of rings[k - 1]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy, nk = key(nx, ny);
      if (dist.has(nk) || !tm.inBounds(l, nx, ny)) continue;
      dist.set(nk, k);
      ring.push([nx, ny]);
    }
    rings.push(ring);
  }
  for (const r of rings) for (const [x, y] of r) learn(x, y);
  for (const [x, y] of cells) for (const i of pos) slots.set(slotKey(x, y, i), c);
  // a slot's ring = the smallest distance of the cells sharing it
  const slotRing = (sk) => Math.min(...slotCells(sk).map(([x, y]) => dist.get(key(x, y)) ?? Infinity));

  const touched = new Set(cells.map(([x, y]) => key(x, y)));
  let rounds = 0;
  for (let k = 1; k <= MAX_RING; k++) {
    const inner = rings[k].filter(([x, y]) => ours(x, y));
    const bad = inner.filter(([x, y]) => !valid(x, y));
    if (!bad.length) break;
    rounds = k;
    const outer = rings[k + 1].filter(([x, y]) => ours(x, y));
    // the slots this ring may change: those of ring-k cells not shared with ring k-1
    const free = new Set();
    for (const [x, y] of inner) for (const i of pos) { const sk = slotKey(x, y, i); if (slotRing(sk) === k) free.add(sk); }
    const freeList = [...free].sort();
    const score = (over) => {
      let s = 0;
      for (const [x, y] of inner) if (!valid(x, y, over)) s += 1000;
      for (const [x, y] of outer) if (!valid(x, y, over)) s += 10;
      for (const sk of freeList) if ((over.get(sk) || 0) !== (orig.get(sk) || 0)) s += 1;
      return s;
    };
    // weight of a broken cell: this ring must fit, the next ring should
    const weight = (x, y) => { const d = dist.get(key(x, y)); return d === k ? 1000 : d === k + 1 ? 10 : 0; };
    const brokenUnder = (x, y, over, extra) => {
      if (!ours(x, y)) return false;
      const w = [0, 0, 0, 0, 0, 0, 0, 0];
      for (const i of pos) { const sk = slotKey(x, y, i); w[i] = extra.has(sk) ? extra.get(sk) : over.has(sk) ? over.get(sk) : colorOf(sk); }
      return !anyFits(w);
    };
    const NONE = new Map();
    // improve in place: repeatedly re-tile broken ring cells, accepting moves that lower the score
    const improve = (over) => {
      for (let pass = 0; pass < 30; pass++) {
        let moved = false;
        for (const [x, y] of inner) {
          if (!brokenUnder(x, y, over, NONE)) continue;
          let best = null, bestDelta = 0;
          for (const cand of idx.cands) {
            const extra = new Map();
            let ok = true, delta = 0;
            for (const i of pos) {
              const sk = slotKey(x, y, i), v = cand.wangid[i];
              const have = over.has(sk) ? over.get(sk) : colorOf(sk);
              if (v === have || !v) continue;
              if (!free.has(sk)) { ok = false; break; }
              extra.set(sk, v);
              const o = orig.get(sk) || 0;
              delta += (v !== o ? 1 : 0) - (have !== o ? 1 : 0);
            }
            if (!ok || !extra.size) continue;
            const seen = new Set();
            for (const sk of extra.keys()) for (const [cx, cy] of slotCells(sk)) {
              const ck = key(cx, cy);
              if (seen.has(ck)) continue;
              seen.add(ck);
              const wgt = weight(cx, cy);
              if (!wgt) continue;
              delta += wgt * ((brokenUnder(cx, cy, over, extra) ? 1 : 0) - (brokenUnder(cx, cy, over, NONE) ? 1 : 0));
            }
            if (delta < bestDelta) { bestDelta = delta; best = extra; }
          }
          if (best) { for (const [sk, v] of best) over.set(sk, v); moved = true; }
        }
        if (!moved) break;
      }
      return over;
    };
    const starts = [new Map()];
    for (let b = 1; b <= ws.colors.length; b++) {
      const m = new Map();
      for (const sk of freeList) if ((orig.get(sk) || 0) !== c) m.set(sk, b);
      starts.push(m);
    }
    let best = null, bestScore = Infinity;
    for (const st of starts) {
      const start = new Map();
      for (const sk of freeList) start.set(sk, st.has(sk) ? st.get(sk) : colorOf(sk));
      const res = improve(start);
      const sc = score(res);
      if (sc < bestScore) { bestScore = sc; best = res; }
    }
    for (const [sk, v] of best) if (v !== colorOf(sk)) {
      slots.set(sk, v);
      for (const [x, y] of slotCells(sk)) touched.add(key(x, y));
    }
    for (const [x, y] of bad) touched.add(key(x, y));
  }
  // painted cells' neighbours always get a fresh look (their shared slots changed)
  for (const [x, y] of rings[1]) touched.add(key(x, y));

  // pick tiles
  let changed = 0, imperfect = 0;
  const writes = [];
  for (const k of touched) {
    const [x, y] = k.split(",").map(Number);
    if (!ours(x, y)) continue;
    const want = wantOf(x, y);
    const cur = curGid(x, y);
    const curId = idx.byGid.get(cur);
    if (curId && fits({ wangid: curId }, want)) continue; // keep it (flips included)
    const got = idx.cands.filter((cand) => fits(cand, want));
    if (!got.length) {
      imperfect++;
      const p = pick(idx, want, pos, x, y, seed, cur);
      if (p && p.gid !== cur) writes.push([x, y, p.gid]);
      continue;
    }
    const total = got.reduce((s, g) => s + g.p, 0);
    let r = rand(x, y, seed) * total, chosen = got[got.length - 1];
    for (const g of got) { r -= g.p; if (r <= 0) { chosen = g; break; } }
    writes.push([x, y, chosen.gid]);
  }
  for (const [x, y, gid] of writes) if ((tm.cell(l, x, y) >>> 0) !== gid) { tm.setCell(l, x, y, gid); changed++; }
  return { changed, imperfect, rings: rounds, terrain: ws.colors[c - 1].name, set: ws.name };
}

/** Dominant terrain of each cell, for a readable view of terrain-tiled layers. */
function terrainView(tm, l, set, b) {
  const idx = index(tm, set);
  const ws = set.ws;
  const letters = ws.colors.map((col, i) => {
    const base = (col.name || `T${i + 1}`)[0].toUpperCase();
    return base;
  });
  // make letters unique
  const used = new Set();
  const chars = letters.map((ch, i) => {
    let cand = ch;
    const pool = (ws.colors[i].name || "") + "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const p of pool.toUpperCase()) { if (!used.has(p) && /[A-Z]/.test(p)) { cand = p; break; } }
    used.add(cand);
    return cand;
  });
  const rows = [];
  for (let y = b.y; y < b.y + b.h; y++) {
    let r = "";
    for (let x = b.x; x < b.x + b.w; x++) {
      const g = tm.cell(l, x, y) & 0x0fffffff;
      const id = idx.byGid.get(g);
      if (!g) { r += "."; continue; }
      if (!id) { r += "?"; continue; }
      const count = new Map();
      for (const v of id) if (v) count.set(v, (count.get(v) || 0) + 1);
      const top = [...count].sort((a, z) => z[1] - a[1]);
      const mixed = top.length > 1;
      const ch = top.length ? chars[top[0][0] - 1] : "?";
      r += mixed ? ch.toLowerCase() : ch;
    }
    rows.push(`${String(y).padStart(3)} ${r}`);
  }
  const legend = ws.colors.map((col, i) => `${chars[i]} = ${col.name} (lower case: edge of ${col.name})`);
  return { rows, legend };
}

module.exports = { wangSets, findWangSet, paintTerrain, terrainView, colorIndex };
