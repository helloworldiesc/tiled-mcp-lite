# Tiled MCP Lite

A free, read-only [MCP](https://modelcontextprotocol.io) server that lets AI assistants
(Claude Code, Claude Desktop, Cursor, Windsurf, VS Code Copilot) **look at your
[Tiled](https://www.mapeditor.org) maps**.

Ask "show me the map", "where are all the Enemy objects?" or "is anything broken in this
map?", and the assistant reads your `.tmx` or `.tmj` file directly. It also renders maps
and tilesets to images, using your real tilesets, with a coordinate grid and object names.

![Tiled MCP](docs/cover.png)

*An unofficial community tool, not affiliated with or endorsed by Tiled or its author.*

## Tools

| Tool | What it does |
|---|---|
| `tiled_open_map` | Map overview: size, orientation, tilesets (tile classes, terrain sets), layer tree, properties |
| `tiled_get_layer` | A tile layer as an ASCII grid with a legend, or by terrain; an object layer as a list |
| `tiled_find_objects` | Find objects by name, class, property, layer or region |
| `tiled_tileset_info` | Tiles with classes, properties and animations; terrain sets |
| `tiled_render_map` | Picture of the map, a region or some layers, with an optional grid and object names |
| `tiled_render_tileset` | Picture of a tileset with tile ids |
| `tiled_validate` | Finds missing files, unknown tiles, duplicate or out-of-range ids and broken templates |

It never writes to your map. It reads orthogonal, isometric, staggered and hexagonal maps,
infinite maps, every layer type and data encoding (CSV, base64, zlib, gzip; zstd on Node 22.15+),
external `.tsx`/`.tsj` tilesets and object templates. It needs Node.js 18 or newer and has
no dependencies.

`examples/demo.tmx` is a small map with an original terrain tileset to try it on.

## Want the AI to edit maps too?

**[Tiled MCP (full edition)](https://strelizas.itch.io/tiled-mcp)** adds 14 editing tools:

- **Terrain painting:** paint Grass, Water, Sand or whatever your terrain sets define, and the transition tiles around it are chosen for you.
- **Tiles:** rectangles, lines, ellipses, flood fill, ASCII stamps, flips and rotation, replace.
- **Objects:** tiles, rectangles, ellipses, points, polygons, text and templates, with custom properties.
- **Layers and maps:** add, reorder, update and delete layers and groups, resize maps, add tilesets, create new maps.
- **Safety:** backups, undo, dry runs, and output written exactly the way Tiled writes it.

## Install

**Claude Desktop, the easy way:** download the `.mcpb` file from the [releases page](https://github.com/helloworldiesc/tiled-mcp-lite/releases) and double-click it, then click Install. It uses Claude Desktop's built-in Node.js.

**Any other client:**

1. Install [Node.js](https://nodejs.org) 18 or newer.
2. Download or clone this folder.
3. Add it to your client. Replace `/path/to` with the real path:

```
claude mcp add tiled -- node /path/to/tiled-mcp-lite/src/server.js
```

Or, in a JSON config (Claude Desktop, Cursor, Windsurf, and others):

```json
{ "mcpServers": { "tiled": { "command": "node", "args": ["/path/to/tiled-mcp-lite/src/server.js"] } } }
```

On Windows, use forward slashes, for example `C:/tools/tiled-mcp-lite/src/server.js`.

Optionally set the `TILED_MAP` environment variable to a map to open by default.

## Licence

MIT. See `LICENSE`. The map format code is ported from Tiled's BSD-licensed libtiled; see
`THIRD_PARTY_NOTICES.txt`.
