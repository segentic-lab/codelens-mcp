# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-07-06

### Added
- `function_body` tool: verbatim source of one function (with decorators) by
  bare or dotted-qualified name — the focused read that replaces whole-file
  Reads. Ambiguous names fail with a candidate list (qualified name or `line`
  disambiguates); bodies cap at 20k chars with the true length flagged.
- `map` tool: per-file structural overview of a whole directory tree in one
  call (skips node_modules/dist/venv/etc.; capped at 200 files with an
  explicit `truncated` flag).
- `find` tool: locate function/method/class definitions by name across a
  directory (substring or exact match; capped at 100 matches / 300 files).
- `info` tool: version, working directory (the path sandbox root), supported
  languages, tool list, and all output caps.
- Batching: `overview`, `functions`, and `comments` accept up to 20 paths per
  call; per-file results with an honest `{requested, succeeded, failed}` summary.
- Syntax-error honesty: every parse result carries `hasErrors`; `overview` and
  `functions` add `parseErrors` line ranges when the file has syntax errors.
- `functions` now finds nested functions, namespace members, object-literal
  methods, class-field arrows, getters/setters, and generators; each entry has
  `parent` (dotted enclosing scope) and `endLine`.
- Python: `__all__` becomes `exports`; nested classes and nested/conditional
  functions are reported; `.mts`/`.cts` extensions supported.
- `comments`: `markersOnly` parameter; comment text clipped at 600 chars with
  `textTruncated` flag.
- Output caps everywhere (500 list entries, 30 params, 100 methods/class,
  2 MB file size), always paired with explicit truncation flags — including
  nested lists (`params`, `methods`) and `parseErrors`.
- `export default () => {}` / `export default function () {}` and
  object-literal function properties (`{ onClick: () => {} }`) are listed
  (as `default` / the property name) — previously produced zero entries.
- `find` lists files it could not search in `skipped` with the reason; an
  unsearched file never counts as scanned.
- Test suite: 62 tests (51 unit + 11 end-to-end over real stdio), CI on
  Node 18/20/22.

### Fixed
- `.tsx` files now parse with the dedicated tsx grammar — the plain typescript
  grammar silently dropped JSX constructs (whole components were missing from
  results).
- Path-escape errors now name the sandbox root and how to fix the call; the
  schema no longer claims arbitrary absolute paths are accepted.
- Errors set `isError` on the MCP result and use one `{error, path, hint}`
  shape everywhere.
- Marker detection is case-sensitive: prose containing "note" or "fix" no
  longer false-positives as NOTE/FIX.
- Python docstrings are only reported as `doc` in real docstring position
  (first statement of module/class/function), not for any triple-quoted string.
- Passing a directory returns "Path is a directory" instead of
  "Unsupported file extension: ".
- Empty files report `totalLines: 0`.
- Decorated nested Python classes keep their decorator line in the reported
  range (matching top-level behavior).

### Changed
- Renamed `@ordo/code-lens-mcp` → `codelens-mcp`; MCP server name `code-lens`
  → `codelens`.
- Version is read from package.json (single source) and reported in the MCP
  handshake.
- License: AGPL-3.0.

## [0.1.0] - 2026-07-05

### Added
- Initial stdio MCP server with three read-only tree-sitter tools:
  `overview`, `comments`, `functions` for TypeScript, JavaScript, and Python
  (WASM grammars, no native build).
