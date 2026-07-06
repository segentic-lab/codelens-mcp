import Parser from 'web-tree-sitter';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Types ---

export interface OverviewResult {
  path: string;
  language: string;
  totalLines: number;
  imports: string[];
  exports: string[];
  classes: { name: string; line: number; endLine: number; methods: string[] }[];
  functions: { name: string; line: number; endLine: number; exported: boolean }[];
}

export interface CommentEntry {
  line: number;
  endLine: number;
  text: string;
  kind: 'line' | 'block' | 'doc';
  marker: string | null;
}

export interface CommentsResult {
  path: string;
  comments: CommentEntry[];
}

export interface ParamInfo {
  name: string;
  type: string | null;
}

export interface FunctionEntry {
  name: string;
  signature: string;
  params: ParamInfo[];
  returnType: string | null;
  line: number;
  async: boolean;
  exported: boolean;
  kind: 'function' | 'method' | 'arrow';
}

export interface FunctionsResult {
  path: string;
  functions: FunctionEntry[];
}

export interface ErrorResult {
  error: string;
  path: string;
}

// --- Extension mapping ---

const EXT_TO_LANG: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.py': 'python',
};

const EXT_TO_GRAMMAR: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.py': 'python',
};

// --- Init ---

let parser: Parser;
const grammars = new Map<string, Parser.Language>();
let initPromise: Promise<void> | null = null;

function findInNodeModules(packageName: string, fileName: string): string {
  let dir = __dirname;
  for (let i = 0; i < 15; i++) {
    const candidate = path.join(dir, 'node_modules', packageName, fileName);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`Could not find ${packageName}/${fileName} in node_modules`);
}

async function init(): Promise<void> {
  await Parser.init({
    locateFile(scriptName: string) {
      return findInNodeModules('web-tree-sitter', scriptName);
    },
  });

  parser = new Parser();

  const grammarSpecs: Array<[string, string]> = [
    ['typescript', 'tree-sitter-typescript'],
    ['javascript', 'tree-sitter-javascript'],
    ['python', 'tree-sitter-python'],
  ];

  for (const [name, pkg] of grammarSpecs) {
    const wasmPath = findInNodeModules(pkg, `tree-sitter-${name}.wasm`);
    const lang = await Parser.Language.load(wasmPath);
    grammars.set(name, lang);
  }
}

export async function ensureInit(): Promise<void> {
  if (!initPromise) initPromise = init();
  return initPromise;
}

// --- Path validation ---

export function validatePath(rawPath: string, cwd: string = process.cwd()): string {
  const resolved = path.resolve(cwd, rawPath);
  const normalizedCwd = path.resolve(cwd);
  if (!resolved.startsWith(normalizedCwd + path.sep) && resolved !== normalizedCwd) {
    throw new Error(`Path escapes working directory: ${rawPath}`);
  }
  try {
    const real = fs.realpathSync(resolved);
    if (!real.startsWith(normalizedCwd + path.sep) && real !== normalizedCwd) {
      throw new Error(`Path escapes working directory (symlink): ${rawPath}`);
    }
    return real;
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return resolved;
    throw e;
  }
}

// --- Core parse ---

async function parseFile(filePath: string): Promise<{ tree: Parser.Tree; source: string; language: string }> {
  await ensureInit();

  const ext = path.extname(filePath);
  const language = EXT_TO_LANG[ext];
  if (!language) throw new Error(`Unsupported file extension: ${ext}`);

  const grammarName = EXT_TO_GRAMMAR[ext]!;
  const grammar = grammars.get(grammarName);
  if (!grammar) throw new Error(`Grammar not loaded: ${grammarName}`);

  parser.setLanguage(grammar);
  const source = fs.readFileSync(filePath, 'utf-8');
  const tree = parser.parse(source);
  return { tree, source, language };
}

// --- Marker parsing ---

const MARKERS = ['TODO', 'FIXME', 'FIX', 'BUG', 'HACK', 'NOTE', 'XXX'] as const;
const MARKER_RE = new RegExp(`\\b(${MARKERS.join('|')})\\b`, 'i');

function parseMarker(text: string): string | null {
  const m = MARKER_RE.exec(text);
  return m ? m[1].toUpperCase() : null;
}

// --- Tool: overview ---

export async function overview(rawPath: string, cwd?: string): Promise<OverviewResult | ErrorResult> {
  try {
    const filePath = validatePath(rawPath, cwd);
    if (!fs.existsSync(filePath)) return { error: `File not found: ${rawPath}`, path: rawPath };

    const { tree, source, language } = await parseFile(filePath);
    const root = tree.rootNode;
    const totalLines = source.endsWith('\n')
      ? source.split('\n').length - 1
      : source.split('\n').length;

    const imports: string[] = [];
    const exports: string[] = [];
    const classes: OverviewResult['classes'] = [];
    const functions: OverviewResult['functions'] = [];

    if (language === 'typescript' || language === 'javascript') {
      extractTSOverview(root, imports, exports, classes, functions);
    } else if (language === 'python') {
      extractPyOverview(root, imports, exports, classes, functions);
    }

    return { path: rawPath, language, totalLines, imports, exports, classes, functions };
  } catch (e: unknown) {
    return { error: (e as Error).message, path: rawPath };
  }
}

function extractTSOverview(
  root: Parser.SyntaxNode,
  imports: string[],
  exports: string[],
  classes: OverviewResult['classes'],
  functions: OverviewResult['functions'],
): void {
  // First pass: collect re-exported names from `export { ... }` clauses
  const reExportedNames = new Set<string>();
  for (const child of root.children) {
    if (child.type === 'export_statement') {
      const clause = child.children.find(c => c.type === 'export_clause');
      if (clause) {
        for (const spec of clause.children) {
          if (spec.type === 'export_specifier') {
            const name = spec.childForFieldName('name')?.text ?? spec.children[0]?.text;
            if (name) reExportedNames.add(name);
          }
        }
      }
    }
  }

  // Second pass: collect declarations
  for (const child of root.children) {
    if (child.type === 'import_statement') {
      imports.push(child.text.replace(/;$/, '').trim());
      continue;
    }

    if (child.type === 'export_statement') {
      handleTSExportStatement(child, exports, classes, functions, reExportedNames);
      continue;
    }

    if (child.type === 'function_declaration') {
      const name = child.childForFieldName('name')?.text ?? 'anonymous';
      functions.push({
        name,
        line: child.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
        exported: reExportedNames.has(name),
      });
      continue;
    }

    if (child.type === 'class_declaration') {
      pushClass(child, classes);
      continue;
    }

    if (child.type === 'lexical_declaration' || child.type === 'variable_declaration') {
      pushArrowsFromDecl(child, functions, reExportedNames, false);
    }
  }
}

function handleTSExportStatement(
  node: Parser.SyntaxNode,
  exports: string[],
  classes: OverviewResult['classes'],
  functions: OverviewResult['functions'],
  reExportedNames: Set<string>,
): void {
  for (const inner of node.children) {
    if (inner.type === 'function_declaration') {
      const name = inner.childForFieldName('name')?.text ?? 'anonymous';
      exports.push(name);
      functions.push({ name, line: inner.startPosition.row + 1, endLine: inner.endPosition.row + 1, exported: true });
    } else if (inner.type === 'class_declaration') {
      const name = inner.childForFieldName('name')?.text ?? 'anonymous';
      exports.push(name);
      pushClass(inner, classes);
    } else if (inner.type === 'lexical_declaration' || inner.type === 'variable_declaration') {
      pushArrowsFromDecl(inner, functions, reExportedNames, true);
      for (const vd of inner.children) {
        if (vd.type === 'variable_declarator') {
          const name = vd.childForFieldName('name')?.text;
          if (name) exports.push(name);
        }
      }
    } else if (inner.type === 'interface_declaration' || inner.type === 'type_alias_declaration' || inner.type === 'enum_declaration') {
      const name = inner.childForFieldName('name')?.text;
      if (name) exports.push(name);
    }
  }

  // export { a, b }
  const clause = node.children.find(c => c.type === 'export_clause');
  if (clause) {
    for (const spec of clause.children) {
      if (spec.type === 'export_specifier') {
        const name = spec.childForFieldName('name')?.text ?? spec.children[0]?.text;
        if (name && !exports.includes(name)) exports.push(name);
      }
    }
  }

  // export default <expr>  (not wrapping a named declaration)
  const hasDefault = node.children.some(c => c.type === 'default' || c.text === 'default');
  const hasNamedDecl = node.children.some(c =>
    ['function_declaration', 'class_declaration', 'lexical_declaration', 'variable_declaration'].includes(c.type),
  );
  if (hasDefault && !hasNamedDecl && !exports.includes('default')) {
    exports.push('default');
  }
}

function pushClass(node: Parser.SyntaxNode, classes: OverviewResult['classes']): void {
  const name = node.childForFieldName('name')?.text ?? 'anonymous';
  const body = node.childForFieldName('body');
  const methods: string[] = [];
  if (body) {
    for (const member of body.children) {
      if (member.type === 'method_definition') {
        const mName = member.childForFieldName('name')?.text;
        if (mName) methods.push(mName);
      }
    }
  }
  classes.push({ name, line: node.startPosition.row + 1, endLine: node.endPosition.row + 1, methods });
}

function pushArrowsFromDecl(
  declNode: Parser.SyntaxNode,
  functions: OverviewResult['functions'],
  reExportedNames: Set<string>,
  isExported: boolean,
): void {
  for (const vd of declNode.children) {
    if (vd.type === 'variable_declarator') {
      const name = vd.childForFieldName('name')?.text;
      const value = vd.childForFieldName('value');
      if (name && value && (value.type === 'arrow_function' || value.type === 'function_expression' || value.type === 'function')) {
        functions.push({
          name,
          line: declNode.startPosition.row + 1,
          endLine: declNode.endPosition.row + 1,
          exported: isExported || reExportedNames.has(name),
        });
      }
    }
  }
}

function extractPyOverview(
  root: Parser.SyntaxNode,
  imports: string[],
  _exports: string[],
  classes: OverviewResult['classes'],
  functions: OverviewResult['functions'],
): void {
  for (const child of root.children) {
    if (child.type === 'import_statement' || child.type === 'import_from_statement') {
      imports.push(child.text);
      continue;
    }

    const actual = child.type === 'decorated_definition'
      ? (child.children.find(c => c.type === 'function_definition' || c.type === 'class_definition') ?? child)
      : child;

    if (actual.type === 'function_definition') {
      const name = actual.childForFieldName('name')?.text ?? 'anonymous';
      functions.push({ name, line: child.startPosition.row + 1, endLine: child.endPosition.row + 1, exported: false });
    } else if (actual.type === 'class_definition') {
      pushPyClass(actual, classes, child);
    }
  }
}

function pushPyClass(
  node: Parser.SyntaxNode,
  classes: OverviewResult['classes'],
  wrapper?: Parser.SyntaxNode,
): void {
  const ref = wrapper ?? node;
  const name = node.childForFieldName('name')?.text ?? 'anonymous';
  const body = node.childForFieldName('body');
  const methods: string[] = [];
  if (body) {
    for (const member of body.children) {
      const funcDef = member.type === 'decorated_definition'
        ? member.children.find(c => c.type === 'function_definition')
        : (member.type === 'function_definition' ? member : null);
      if (funcDef) {
        const mName = funcDef.childForFieldName('name')?.text;
        if (mName) methods.push(mName);
      }
    }
  }
  classes.push({ name, line: ref.startPosition.row + 1, endLine: ref.endPosition.row + 1, methods });
}

// --- Tool: comments ---

export async function comments(rawPath: string, cwd?: string): Promise<CommentsResult | ErrorResult> {
  try {
    const filePath = validatePath(rawPath, cwd);
    if (!fs.existsSync(filePath)) return { error: `File not found: ${rawPath}`, path: rawPath };

    const { tree, source, language } = await parseFile(filePath);
    const result: CommentEntry[] = [];
    walkComments(tree.rootNode, language, result);
    return { path: rawPath, comments: result };
  } catch (e: unknown) {
    return { error: (e as Error).message, path: rawPath };
  }
}

function walkComments(node: Parser.SyntaxNode, language: string, out: CommentEntry[]): void {
  if (node.type === 'comment') {
    const text = node.text;
    let kind: CommentEntry['kind'];
    if (language === 'python') {
      kind = 'line';
    } else if (text.startsWith('/**')) {
      kind = 'doc';
    } else if (text.startsWith('/*')) {
      kind = 'block';
    } else {
      kind = 'line';
    }
    out.push({
      line: node.startPosition.row + 1,
      endLine: node.endPosition.row + 1,
      text: text.trim(),
      kind,
      marker: parseMarker(text),
    });
  }

  // Python docstrings: expression_statement > string starting with """ or '''
  if (language === 'python' && node.type === 'expression_statement') {
    const child = node.children[0];
    if (child?.type === 'string') {
      const text = child.text;
      if (text.startsWith('"""') || text.startsWith("'''")) {
        out.push({
          line: node.startPosition.row + 1,
          endLine: node.endPosition.row + 1,
          text: text.trim(),
          kind: 'doc',
          marker: parseMarker(text),
        });
      }
    }
  }

  for (const child of node.children) {
    walkComments(child, language, out);
  }
}

// --- Tool: functions ---

export async function functions(rawPath: string, cwd?: string): Promise<FunctionsResult | ErrorResult> {
  try {
    const filePath = validatePath(rawPath, cwd);
    if (!fs.existsSync(filePath)) return { error: `File not found: ${rawPath}`, path: rawPath };

    const { tree, source, language } = await parseFile(filePath);
    const root = tree.rootNode;
    const result: FunctionEntry[] = [];

    if (language === 'typescript' || language === 'javascript') {
      const exportedNames = collectTSExportedNames(root);
      collectTSFunctions(root, result, exportedNames, source);
    } else if (language === 'python') {
      collectPyFunctions(root, result, source, false);
    }

    return { path: rawPath, functions: result };
  } catch (e: unknown) {
    return { error: (e as Error).message, path: rawPath };
  }
}

function collectTSExportedNames(root: Parser.SyntaxNode): Set<string> {
  const names = new Set<string>();
  for (const child of root.children) {
    if (child.type !== 'export_statement') continue;
    // export clause: export { a, b }
    const clause = child.children.find(c => c.type === 'export_clause');
    if (clause) {
      for (const spec of clause.children) {
        if (spec.type === 'export_specifier') {
          const name = spec.childForFieldName('name')?.text ?? spec.children[0]?.text;
          if (name) names.add(name);
        }
      }
    }
    // inline declarations
    for (const inner of child.children) {
      if (inner.type === 'function_declaration' || inner.type === 'class_declaration') {
        const name = inner.childForFieldName('name')?.text;
        if (name) names.add(name);
      } else if (inner.type === 'lexical_declaration' || inner.type === 'variable_declaration') {
        for (const vd of inner.children) {
          if (vd.type === 'variable_declarator') {
            const name = vd.childForFieldName('name')?.text;
            if (name) names.add(name);
          }
        }
      }
    }
  }
  return names;
}

function collectTSFunctions(
  node: Parser.SyntaxNode,
  result: FunctionEntry[],
  exportedNames: Set<string>,
  source: string,
): void {
  for (const child of node.children) {
    if (child.type === 'function_declaration') {
      const entry = buildTSFunctionEntry(child, exportedNames, 'function');
      if (entry) result.push(entry);
    } else if (child.type === 'export_statement') {
      for (const inner of child.children) {
        if (inner.type === 'function_declaration') {
          const entry = buildTSFunctionEntry(inner, exportedNames, 'function');
          if (entry) { entry.exported = true; result.push(entry); }
        } else if (inner.type === 'class_declaration') {
          collectTSClassMethods(inner, result);
        } else if (inner.type === 'lexical_declaration' || inner.type === 'variable_declaration') {
          collectTSArrows(inner, result, exportedNames, true);
        }
      }
    } else if (child.type === 'class_declaration') {
      collectTSClassMethods(child, result);
    } else if (child.type === 'lexical_declaration' || child.type === 'variable_declaration') {
      collectTSArrows(child, result, exportedNames, false);
    }
  }
}

function collectTSClassMethods(classNode: Parser.SyntaxNode, result: FunctionEntry[]): void {
  const body = classNode.childForFieldName('body');
  if (!body) return;
  for (const member of body.children) {
    if (member.type === 'method_definition') {
      const name = member.childForFieldName('name')?.text ?? 'anonymous';
      const params = extractTSParams(member.childForFieldName('parameters'));
      const returnType = extractReturnType(member);
      const isAsync = member.children.some(c => c.type === 'async');
      result.push({
        name,
        signature: buildSignature(name, params, returnType),
        params,
        returnType,
        line: member.startPosition.row + 1,
        async: isAsync,
        exported: false,
        kind: 'method',
      });
    }
  }
}

function collectTSArrows(
  declNode: Parser.SyntaxNode,
  result: FunctionEntry[],
  exportedNames: Set<string>,
  isExported: boolean,
): void {
  for (const vd of declNode.children) {
    if (vd.type !== 'variable_declarator') continue;
    const name = vd.childForFieldName('name')?.text;
    const value = vd.childForFieldName('value');
    if (!name || !value) continue;
    if (value.type !== 'arrow_function' && value.type !== 'function_expression' && value.type !== 'function') continue;

    const params = extractTSParams(value.childForFieldName('parameters'));
    const returnType = extractReturnType(value);
    const isAsync = value.children.some(c => c.type === 'async');
    result.push({
      name,
      signature: buildSignature(name, params, returnType),
      params,
      returnType,
      line: declNode.startPosition.row + 1,
      async: isAsync,
      exported: isExported || exportedNames.has(name),
      kind: value.type === 'arrow_function' ? 'arrow' : 'function',
    });
  }
}

function buildTSFunctionEntry(
  node: Parser.SyntaxNode,
  exportedNames: Set<string>,
  kind: FunctionEntry['kind'],
): FunctionEntry | null {
  const name = node.childForFieldName('name')?.text ?? 'anonymous';
  const params = extractTSParams(node.childForFieldName('parameters'));
  const returnType = extractReturnType(node);
  const isAsync = node.children.some(c => c.type === 'async');
  return {
    name,
    signature: buildSignature(name, params, returnType),
    params,
    returnType,
    line: node.startPosition.row + 1,
    async: isAsync,
    exported: exportedNames.has(name),
    kind,
  };
}

function extractTSParams(paramsNode: Parser.SyntaxNode | null): ParamInfo[] {
  if (!paramsNode) return [];
  const params: ParamInfo[] = [];
  for (const child of paramsNode.children) {
    if (child.type === '(' || child.type === ')' || child.type === ',') continue;

    if (child.type === 'required_parameter' || child.type === 'optional_parameter') {
      const pattern = child.childForFieldName('pattern');
      const name = pattern?.text ?? child.children.find(c => c.type === 'identifier')?.text ?? 'unknown';
      const typeAnnotation = child.childForFieldName('type');
      const type = typeAnnotation ? typeAnnotation.text.replace(/^:\s*/, '') : null;
      params.push({ name, type });
    } else if (child.type === 'rest_parameter') {
      const ident = child.children.find(c => c.type === 'identifier');
      const name = ident ? `...${ident.text}` : child.text;
      const typeAnnotation = child.childForFieldName('type');
      const type = typeAnnotation ? typeAnnotation.text.replace(/^:\s*/, '') : null;
      params.push({ name, type });
    } else if (child.type === 'identifier') {
      params.push({ name: child.text, type: null });
    } else if (child.type === 'assignment_pattern') {
      const left = child.childForFieldName('left') ?? child.children[0];
      params.push({ name: left?.text ?? 'unknown', type: null });
    }
  }
  return params;
}

function extractReturnType(node: Parser.SyntaxNode): string | null {
  const rt = node.childForFieldName('return_type');
  if (!rt) return null;
  return rt.text.replace(/^:\s*/, '').replace(/^\s*->\s*/, '');
}

// --- Python functions ---

function collectPyFunctions(
  node: Parser.SyntaxNode,
  result: FunctionEntry[],
  source: string,
  inClass: boolean,
): void {
  for (const child of node.children) {
    if (child.type === 'function_definition') {
      result.push(buildPyFunctionEntry(child, source, inClass, child));
    } else if (child.type === 'class_definition') {
      const body = child.childForFieldName('body');
      if (body) collectPyFunctions(body, result, source, true);
    } else if (child.type === 'decorated_definition') {
      const inner = child.children.find(c => c.type === 'function_definition' || c.type === 'class_definition');
      if (inner?.type === 'function_definition') {
        result.push(buildPyFunctionEntry(inner, source, inClass, child));
      } else if (inner?.type === 'class_definition') {
        const body = inner.childForFieldName('body');
        if (body) collectPyFunctions(body, result, source, true);
      }
    }
  }
}

function buildPyFunctionEntry(
  node: Parser.SyntaxNode,
  source: string,
  inClass: boolean,
  outerNode: Parser.SyntaxNode,
): FunctionEntry {
  const name = node.childForFieldName('name')?.text ?? 'anonymous';
  const params = extractPyParams(node.childForFieldName('parameters'));
  const returnType = extractReturnType(node);
  const nodeText = source.slice(node.startIndex, Math.min(node.startIndex + 20, node.endIndex));
  const isAsync = nodeText.trimStart().startsWith('async');

  return {
    name,
    signature: buildSignature(name, params, returnType),
    params,
    returnType,
    line: outerNode.startPosition.row + 1,
    async: isAsync,
    exported: false,
    kind: inClass ? 'method' : 'function',
  };
}

function extractPyParams(paramsNode: Parser.SyntaxNode | null): ParamInfo[] {
  if (!paramsNode) return [];
  const params: ParamInfo[] = [];
  for (const child of paramsNode.children) {
    if (child.type === '(' || child.type === ')' || child.type === ',' || child.type === ':') continue;

    if (child.type === 'identifier') {
      params.push({ name: child.text, type: null });
    } else if (child.type === 'typed_parameter') {
      const ident = child.children.find(c => c.type === 'identifier');
      const typeNode = child.childForFieldName('type');
      params.push({ name: ident?.text ?? 'unknown', type: typeNode?.text ?? null });
    } else if (child.type === 'default_parameter') {
      const nameNode = child.childForFieldName('name') ?? child.children[0];
      params.push({ name: nameNode?.text ?? 'unknown', type: null });
    } else if (child.type === 'typed_default_parameter') {
      const nameNode = child.childForFieldName('name') ?? child.children[0];
      const typeNode = child.childForFieldName('type');
      params.push({ name: nameNode?.text ?? 'unknown', type: typeNode?.text ?? null });
    } else if (child.type === 'list_splat_pattern' || child.type === 'dictionary_splat_pattern') {
      params.push({ name: child.text, type: null });
    }
  }
  return params;
}

// --- Shared helpers ---

function buildSignature(name: string, params: ParamInfo[], returnType: string | null): string {
  const paramStr = params.map(p => p.type ? `${p.name}: ${p.type}` : p.name).join(', ');
  return returnType ? `${name}(${paramStr}): ${returnType}` : `${name}(${paramStr})`;
}
