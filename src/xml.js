"use strict";
// Lossless XML for Tiled files. Parsing keeps every byte, so serialising an untouched
// tree gives the file back exactly. Elements that were changed are rewritten the way
// Tiled's QXmlStreamWriter writes them (auto-formatting, one-space indent).

class El {
  constructor(name, attrs = [], children = []) {
    this.type = "el";
    this.name = name;
    this.attrs = attrs; // [{ name, value }]
    this.children = children;
    this.raw = null; // original start tag, kept while untouched
    this.selfClosing = false;
    this.dirty = true; // true: start tag is rebuilt from attrs
  }
  get(name) {
    const a = this.attrs.find((x) => x.name === name);
    return a ? a.value : undefined;
  }
  num(name, def) {
    const v = this.get(name);
    return v === undefined || v === "" ? def : Number(v);
  }
  /** Replace all attributes, in the given order. Undefined/null values are left out. */
  setAttrs(list) {
    const next = [];
    for (const [name, value] of list) if (value !== undefined && value !== null) next.push({ name, value: String(value) });
    const same = next.length === this.attrs.length && next.every((a, i) => a.name === this.attrs[i].name && a.value === this.attrs[i].value);
    if (!same) { this.attrs = next; this.dirty = true; }
  }
  set(name, value) {
    const a = this.attrs.find((x) => x.name === name);
    if (value === undefined || value === null) {
      if (a) { this.attrs = this.attrs.filter((x) => x !== a); this.dirty = true; }
      return;
    }
    value = String(value);
    if (a) { if (a.value !== value) { a.value = value; this.dirty = true; } }
    else { this.attrs.push({ name, value }); this.dirty = true; }
  }
  elements(name) {
    return this.children.filter((c) => c.type === "el" && (!name || c.name === name));
  }
  first(name) {
    return this.children.find((c) => c.type === "el" && c.name === name) || null;
  }
  text() {
    return this.children.filter((c) => c.type === "text").map((c) => c.value).join("");
  }
}

class Text {
  constructor(value, raw = null) {
    this.type = "text";
    this.value = value;
    this.raw = raw; // original source, kept while untouched
  }
}

class Other {
  constructor(raw) { this.type = "other"; this.raw = raw; } // declaration, comment, CDATA, doctype
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unescape(s) {
  // XML parsers see every line break as "\n" (XML 1.0 section 2.11)
  return s.replace(/\r\n?/g, "\n").replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
}

let EOL = "\n"; // line ending of the document being written

function parse(src) {
  const root = new El("#document");
  root.eol = /\r\n/.test(src) ? "\r\n" : "\n";
  root.dirty = false;
  const stack = [root];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const top = stack[stack.length - 1];
    const lt = src.indexOf("<", i);
    if (lt !== i) {
      const end = lt === -1 ? n : lt;
      const raw = src.slice(i, end);
      top.children.push(new Text(unescape(raw), raw));
      i = end;
      continue;
    }
    if (src.startsWith("<!--", i)) {
      const e = src.indexOf("-->", i);
      if (e < 0) throw new Error("Unclosed XML comment");
      top.children.push(new Other(src.slice(i, e + 3)));
      i = e + 3;
    } else if (src.startsWith("<![CDATA[", i)) {
      const e = src.indexOf("]]>", i);
      if (e < 0) throw new Error("Unclosed CDATA");
      const raw = src.slice(i, e + 3);
      const t = new Text(src.slice(i + 9, e), raw);
      top.children.push(t);
      i = e + 3;
    } else if (src.startsWith("<?", i)) {
      const e = src.indexOf("?>", i);
      if (e < 0) throw new Error("Unclosed XML declaration");
      top.children.push(new Other(src.slice(i, e + 2)));
      i = e + 2;
    } else if (src.startsWith("<!", i)) {
      const e = src.indexOf(">", i);
      top.children.push(new Other(src.slice(i, e + 1)));
      i = e + 1;
    } else if (src[i + 1] === "/") {
      const e = src.indexOf(">", i);
      const name = src.slice(i + 2, e).trim();
      const el = stack.pop();
      if (!el || el.name !== name) throw new Error(`XML: </${name}> does not match <${el && el.name}> at offset ${i}`);
      el.rawEnd = src.slice(i, e + 1);
      i = e + 1;
    } else {
      // start tag: find the closing '>' outside quotes
      let j = i + 1, q = null;
      for (; j < n; j++) {
        const c = src[j];
        if (q) { if (c === q) q = null; }
        else if (c === '"' || c === "'") q = c;
        else if (c === ">") break;
      }
      if (j >= n) throw new Error("Unclosed XML tag");
      const raw = src.slice(i, j + 1);
      const selfClosing = src[j - 1] === "/";
      const inner = raw.slice(1, selfClosing ? -2 : -1);
      const m = /^[^\s/>]+/.exec(inner);
      const el = new El(m[0]);
      const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let a;
      while ((a = re.exec(inner.slice(m[0].length)))) el.attrs.push({ name: a[1], value: unescape(a[3] ?? a[4]) });
      el.raw = raw;
      el.selfClosing = selfClosing;
      el.dirty = false;
      top.children.push(el);
      if (!selfClosing) stack.push(el);
      i = j + 1;
    }
  }
  if (stack.length !== 1) throw new Error(`XML: <${stack[stack.length - 1].name}> is never closed`);
  return root;
}

// QXmlStreamWriter escaping
const escAttr = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  .replace(/\n/g, "&#10;").replace(/\r/g, "&#13;").replace(/\t/g, "&#9;");
const escText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#13;");

function startTag(el, close) {
  return "<" + el.name + el.attrs.map((a) => ` ${a.name}="${escAttr(a.value)}"`).join("") + (close ? "/>" : ">");
}

/** Serialise a parsed tree; untouched parts come out byte for byte. */
function serialize(node) {
  if (node.type === "text") return node.raw ?? escText(node.value).replace(/\n/g, EOL);
  if (node.type === "other") return node.raw;
  if (node.name === "#document") {
    EOL = node.eol || "\n";
    return node.children.map(serialize).join("");
  }
  if (node.fresh) return writeFresh(node, node.depth ?? 0).replace(/\n/g, EOL);
  const empty = node.children.length === 0;
  if (empty && (node.selfClosing || node.dirty)) return !node.dirty && node.raw ? node.raw : startTag(node, true);
  const open = !node.dirty && node.raw && !node.selfClosing ? node.raw : startTag(node, false);
  return open + node.children.map(serialize).join("") + (node.rawEnd || `</${node.name}>`);
}

/** Write a new subtree the way Tiled does: children on their own lines, one space per level. */
function writeFresh(el, depth) {
  const kids = el.children;
  if (!kids.length) return startTag(el, true);
  const hasText = kids.some((c) => c.type === "text");
  let s = startTag(el, false);
  if (hasText) {
    for (const c of kids) s += c.type === "text" ? (c.raw ?? escText(c.value)) : writeFresh(c, depth + 1);
    return s + `</${el.name}>`;
  }
  for (const c of kids) s += "\n" + " ".repeat(depth + 1) + writeFresh(c, depth + 1);
  return s + "\n" + " ".repeat(depth) + `</${el.name}>`;
}

/** Build a new element tree (written Tiled-style on save). */
function el(name, attrs, children = []) {
  const e = new El(name);
  e.setAttrs(attrs || []);
  e.children = children.filter(Boolean).map((c) => (typeof c === "string" ? new Text(c) : c));
  e.fresh = true;
  return e;
}

function depthOf(parentDepth) { return parentDepth + 1; }

/** Insert `child` into `parent` at element position `index` (default: after the last element),
 *  adding the line break and indentation Tiled would write. `depth` is the parent's depth. */
function insertChild(parent, child, depth, index) {
  child.depth = depth + 1;
  const pad = "\n" + " ".repeat(depth + 1);
  const els = parent.elements();
  if (!els.length) {
    // an empty or self-closing parent: open it up
    parent.children = [new Text(pad), child, new Text("\n" + " ".repeat(depth))];
    if (parent.selfClosing) { parent.selfClosing = false; parent.raw = null; parent.dirty = true; }
    return;
  }
  if (index === undefined || index >= els.length) {
    const last = els[els.length - 1];
    const at = parent.children.indexOf(last) + 1;
    parent.children.splice(at, 0, new Text(pad), child);
  } else {
    const before = els[Math.max(0, index)];
    const at = parent.children.indexOf(before);
    parent.children.splice(at, 0, child, new Text(pad));
  }
}

/** Remove an element and the whitespace that introduced it. */
function removeChild(parent, child) {
  const i = parent.children.indexOf(child);
  if (i < 0) return;
  const prev = parent.children[i - 1];
  if (prev && prev.type === "text" && /^\s*$/.test(prev.value)) parent.children.splice(i - 1, 2);
  else parent.children.splice(i, 1);
  if (!parent.elements().length && parent.children.every((c) => c.type === "text" && /^\s*$/.test(c.value)) && parent.name !== "#document") {
    parent.children = [];
    parent.dirty = true; // Tiled writes an empty element as <x/>
  }
}

/** Replace an element in place (keeps the surrounding whitespace). */
function replaceChild(parent, oldEl, newEl, depth) {
  const i = parent.children.indexOf(oldEl);
  if (i < 0) throw new Error("replaceChild: not a child");
  newEl.depth = depth + 1;
  parent.children[i] = newEl;
}

/** Set an element's text content (e.g. layer data). */
function setText(el, value) {
  el.children = [new Text(value)];
}

module.exports = { parse, serialize, writeFresh, el, El, Text, insertChild, removeChild, replaceChild, setText, escAttr, escText, depthOf };
