# Ordo Code-Lens MCP

Deterministic structural code-overview MCP server powered by **tree-sitter** (WASM grammars, no native build). Tier 1 — stdio transport, three read-only tools.

## Supported Languages

| Extension | Language |
|-----------|----------|
| `.ts`, `.tsx` | TypeScript |
| `.js`, `.jsx`, `.mjs`, `.cjs` | JavaScript |
| `.py` | Python |

## Tools

### `overview(path)`

Top-level structure of a source file — imports, exports, classes (with method names), and functions. All line numbers are 1-based. No function bodies.

### `comments(path)`

Every comment in the file with line range, kind (`line` / `block` / `doc`), and an optional marker (`TODO`, `FIX`, `FIXME`, `BUG`, `HACK`, `NOTE`, `XXX`). Python docstrings (`"""..."""`) are reported as `doc` kind.

### `functions(path)`

All functions, methods, and arrow functions with reconstructed call signatures, typed parameters, return types, async flag, export flag, and kind (`function` / `method` / `arrow`). Bodies are stripped.

## Error Handling

- Nonexistent path: `{ error: "File not found: ...", path }`
- Unsupported extension: `{ error: "Unsupported file extension: ...", path }`
- Path traversal outside cwd: `{ error: "Path escapes working directory: ...", path }`
- Parse errors: clean JSON error, never an MCP crash.

## Build & Test

```bash
npm install
npm run build    # tsc → dist/
npm test         # vitest
```

## Ordo Integration

The parent `plugin.json` registers a stdio connector `code-lens` that Ordo's plugin system resolves per workspace. Agents with this connector get `mcp__code-lens__*` tools.
