# Changelog

## 1.0.1 (20 Dec 2026)
- Tool arguments are now checked against each tool's schema. Misspelled argument names (for example `flipX` instead of `flipH`) are refused with the list of valid ones, instead of being silently ignored. Numbers given as text ("3") and "true"/"false" are accepted. Values of the wrong type get a clear message.
- Rendering a map whose tileset file is missing no longer fails: those tiles show as magenta squares and the missing file is named.
- Missing tileset files are reported as "file not found (full path)".
- Terrain painting and tile replacement respect layers locked in Tiled, like tile painting already did. Pass `force: true` to change them anyway.
- Replacing tiles inside a region only touches cells that exist on the layer.
- Very large shapes (over 4 million cells) and zooms that would make pictures over 4096 px are refused or capped instead of hanging.
- New options: `index` for tiled_add_layer, `halign`/`valign` for text objects, `objectLayerName` for tiled_new_map.
- Tested with a new stress test: every tool on all 156 maps from Tiled's examples and tests (TMX and JSON), with real edits undone byte for byte. A fuzz test sent 6,000 random and malformed calls; none of them caused an internal error.

## 1.0.0 (20 Dec 2026)
- First release.
