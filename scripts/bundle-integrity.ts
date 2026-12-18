import * as fs from 'fs';
import assert from 'node:assert/strict';
import * as path from 'path';

import ts from 'typescript';

import { ECHO_WASM_PATH, ECHO_WORKLET_PATH } from '../src/protocol/audio-assets';

import { ECHO_DSP_BINARY, sha256 } from './echo-dsp';
import { classicEntries, contentScripts, discoverDescriptors } from './provider-descriptors';

// `\s*` covers minified forms such as `export{` and `import"x"` that a
// whitespace-requiring pattern would miss. Dynamic imports are rejected separately:
// every manifest entry must execute without asynchronous chunk loading.
const ESM_IMPORT_RE = /(?:^|[\n;])\s*(?:import\s*(?:['"`]|\*|\{|\w)|export\s*(?:\{|\*|default\b|async\b|function\b|class\b|const\b|let\b|var\b))/m;

export function assertSelfContainedScript(filePath: string): void {
  const source = fs.readFileSync(filePath, 'utf8');
  if (ESM_IMPORT_RE.test(source) || /\bimport\s*\(/.test(source)) {
    throw new Error(`${path.basename(filePath)} contains ESM imports; classic extension scripts must stay self-contained.`);
  }
}

const IIFE_START_RE = /^(?:\(\s*function\b|\(\s*\(\s*\)\s*=>|!\s*function\b)/;

/** Skips whitespace and leading block comments in linear time; an unterminated comment leaves nothing. */
function skipLeadingTrivia(source: string): string {
  let rest = source.trimStart();
  while (rest.startsWith('/*')) {
    const end = rest.indexOf('*/', 2);
    if (end === -1) return '';
    rest = rest.slice(end + 2).trimStart();
  }
  return rest;
}

/** Drops trailing whitespace and line comments (e.g. a sourceMappingURL), in linear time. */
function trimTrailingTrivia(source: string): string {
  let rest = source.trimEnd();
  for (let start = rest.lastIndexOf('\n'); rest.slice(start + 1).startsWith('//'); start = rest.lastIndexOf('\n')) {
    rest = rest.slice(0, Math.max(start, 0)).trimEnd();
  }
  return rest;
}

const IIFE_END_RE = /(?:\}\)\(\)|\}\(\)\)|\)\(\))\s*;?$/;

/**
 * The MAIN-world bundle shares its global scope with the host page. Top-level minified names
 * (`function va`, `const oo`) would become page globals: they shadow the page's own (a site
 * analytics `window.va` was replaced by our function and threw into its callers) and a page
 * `let`/`const` of the same name fails to parse. Everything must live inside one function scope.
 */
export function assertScopedScript(filePath: string): void {
  const source = fs.readFileSync(filePath, 'utf8');
  // Start and end together rule out a declaration before or after the wrapper call.
  if (!IIFE_START_RE.test(skipLeadingTrivia(source)) || !IIFE_END_RE.test(trimTrailingTrivia(source))) {
    throw new Error(`${path.basename(filePath)} is not wrapped in an IIFE; its top-level names would leak into the page's global scope.`);
  }
}

/** The only script and binary a page may load: the echo-reduction worklet and its DSP. */
const AUDIO_WORKLET_RESOURCES = [ECHO_WORKLET_PATH, ECHO_WASM_PATH].sort();
const CODE_RESOURCE_RE = /\.(?:c?js|mjs|wasm)$|\*/;

type WebAccessibleRule = { resources: readonly string[]; use_dynamic_url?: boolean };

/**
 * Provider and runtime code stays private. The audio worklet must load from an extension URL in the
 * page's MAIN world, so its two files are the exact exception: no wildcards, one entry of their own,
 * served only under Chromium's per-session dynamic URL (Firefox's moz-extension UUID is per profile).
 */
export function assertWebAccessible(rules: readonly WebAccessibleRule[]): void {
  const code = rules.flatMap(rule => rule.resources.filter(file => CODE_RESOURCE_RE.test(file)));
  assert.deepEqual(code.toSorted(), AUDIO_WORKLET_RESOURCES, 'Only the echo-reduction worklet and its DSP may be web accessible');
  for (const rule of rules) {
    if (!rule.resources.some(file => AUDIO_WORKLET_RESOURCES.includes(file))) continue;
    assert.deepEqual(rule.resources.toSorted(), AUDIO_WORKLET_RESOURCES, 'The audio worklet entry must list only the worklet and its DSP');
    assert.equal(rule.use_dynamic_url, true, 'The audio worklet entry must use dynamic URLs');
  }
}

/** The worklet holds no extension API or imports, and the DSP is byte for byte the committed, reproducible build. */
export function assertAudioWorklet(dir: string): void {
  const worklet = path.join(dir, ECHO_WORKLET_PATH);
  assertSelfContainedScript(worklet);
  assertScopedScript(worklet);
  assert.ok(!/\b(?:chrome|browser)\s*\./.test(fs.readFileSync(worklet, 'utf8')), `${ECHO_WORKLET_PATH} must not use extension APIs`);
  const committed = sha256(fs.readFileSync(path.resolve(__dirname, '..', ECHO_DSP_BINARY)));
  assert.equal(sha256(fs.readFileSync(path.join(dir, ECHO_WASM_PATH))), committed, `${ECHO_WASM_PATH} differs from ${ECHO_DSP_BINARY}`);
}

/** The options of the one `chrome.scripting.executeScript` call: a function, its arguments, its tab and frames. */
const EXECUTE_SCRIPT_OPTIONS = ['args', 'func', 'injectImmediately', 'target'];

const parse = (name: string, source: string) => ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

/** Visits every node under `root` without recursion: minified code nests deeply. */
function nodesOf(root: ts.Node): ts.Node[] {
  const nodes: ts.Node[] = [];
  const stack = [root];
  for (let node = stack.pop(); node; node = stack.pop()) {
    nodes.push(node);
    ts.forEachChild(node, child => { stack.push(child); });
  }
  return nodes;
}

/** Binds a packaged script on its own, with neither the standard library nor its imports: only its own names resolve. */
function checkerOf(file: ts.SourceFile): ts.TypeChecker {
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = requested => path.basename(requested) === path.basename(file.fileName) ? file : undefined;
  return ts.createProgram({ rootNames: [file.fileName], options, host }).getTypeChecker();
}

/**
 * `executeScript` sends only the source of `func`, so it may read nothing but its own names and the frame's globals.
 * A bundler that moves a constant or helper it uses to module scope, or imports one, breaks it in every page without
 * a build error: each name it reads must be declared inside it.
 */
function assertFuncSelfContained(file: ts.SourceFile, options: ts.ObjectLiteralExpression): void {
  const checker = checkerOf(file);
  const property = options.properties.find(option => propertyKey(option) === 'func');
  const value = property && ts.isPropertyAssignment(property) ? property.initializer : undefined;
  const declaration = value && ts.isIdentifier(value) ? checker.getSymbolAtLocation(value)?.valueDeclaration : value;
  const func = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration;
  assert.ok(func && (ts.isFunctionDeclaration(func) || ts.isFunctionExpression(func) || ts.isArrowFunction(func)),
    `chrome.scripting.executeScript must inject a function declared in background.js: ${property?.getText()}`);
  const inside = (node: ts.Node) => node.pos >= func.pos && node.end <= func.end;
  for (const node of nodesOf(func).filter(ts.isIdentifier)) {
    const symbols = [checker.getSymbolAtLocation(node)];
    if (ts.isShorthandPropertyAssignment(node.parent)) symbols.push(checker.getShorthandAssignmentValueSymbol(node.parent));
    const outside = symbols.flatMap(symbol => symbol?.declarations ?? []).find(found => !inside(found));
    assert.ok(!outside, `The function background.js injects reads ${node.text}, declared outside it: ${outside?.getText().slice(0, 120)}`);
  }
}

const propertyKey = (property: ts.ObjectLiteralElementLike) =>
  (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && ts.isIdentifier(property.name)
    ? property.name.text
    : property.getText();

/** `name`'s static imports, as packaged paths, and whether it imports anything at run time. */
function importsOf(name: string, nodes: readonly ts.Node[]): { files: string[]; dynamic: boolean } {
  const files = nodes.filter(node => ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    .flatMap(node => node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? [node.moduleSpecifier.text] : [])
    .map(specifier => path.posix.join(path.posix.dirname(name), specifier));
  const dynamic = nodes.some(node => ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword);
  return { files, dynamic };
}

/**
 * Providers load from the manifest's static content scripts, never through a loader, and the `scripting` permission
 * serves only Pause other tabs (`src/platform/pause-other-tabs.ts`). Like the web-accessible check, an exact inventory
 * over every packaged script (path → source): `scripting` names code once, as background.js's
 * `chrome.scripting.executeScript` with exactly these options, which run one function in the isolated world: no
 * `files`, no `world`. Prose, such as the privacy notice in Settings, is text inside strings and does not count. The
 * function reads only its own names, and cannot load a packaged file either: neither background.js nor a chunk it
 * imports imports code at run time.
 */
export function assertScriptingInventory(scripts: ReadonlyMap<string, string>): void {
  const uses = [...scripts].filter(([, source]) => source.includes('scripting')).flatMap(([name, source]) => nodesOf(parse(name, source))
    .filter(node => (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === 'scripting')
    .map(node => ({ name, node, code: `${name}: ${node.parent.getText().slice(0, 120)}` })));
  assert.ok(uses.length === 1 && uses[0].name === 'background.js',
    `Only background.js may use scripting, once: ${JSON.stringify(uses.map(use => use.code))}`);
  const [{ node, code }] = uses;
  const [access, method, call] = [node.parent, node.parent.parent, node.parent.parent.parent];
  assert.ok(ts.isPropertyAccessExpression(access) && access.name === node && access.expression.getText() === 'chrome'
    && ts.isPropertyAccessExpression(method) && method.name.text === 'executeScript'
    && ts.isCallExpression(call) && call.expression === method && call.arguments.length === 1,
  `background.js may use scripting only as chrome.scripting.executeScript(options): ${code}`);
  const [options] = call.arguments;
  assert.ok(ts.isObjectLiteralExpression(options), 'chrome.scripting.executeScript may only run a function in the isolated world');
  assert.deepEqual(options.properties.map(propertyKey).toSorted(),
    EXECUTE_SCRIPT_OPTIONS, 'chrome.scripting.executeScript may only run a function in the isolated world');
  assertFuncSelfContained(node.getSourceFile(), options);

  const graph = ['background.js'];
  for (const name of graph) {
    const source = scripts.get(name);
    assert.ok(source !== undefined, `background.js imports ${name}, which is not packaged`);
    const imports = importsOf(name, nodesOf(parse(name, source)));
    assert.ok(!imports.dynamic, `${name} imports code at run time; the background and the function it injects load nothing`);
    graph.push(...imports.files.filter(file => !graph.includes(file)));
  }
}

export function assertSelfContainedBundles(dir: string): void {
  const descriptors = discoverDescriptors();
  const expected = classicEntries(descriptors).map(entry => `${entry.output}.js`);
  const manifestPath = path.join(dir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.deepEqual(manifest.content_scripts, contentScripts(descriptors), 'Packaged provider manifest drift');
    const scripts = [...new Set<string>(manifest.content_scripts.flatMap((entry: { js: string[] }) => entry.js))].sort();
    assert.deepEqual(scripts, expected.toSorted(), 'Provider output inventory disagrees with manifest');
    assertWebAccessible(manifest.web_accessible_resources ?? []);
  }
  const scripts = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(file => /\.[cm]?js$/.test(file))
    .map(file => [file.split(path.sep).join('/'), fs.readFileSync(path.join(dir, file), 'utf8')] as const);
  assertScriptingInventory(new Map(scripts));
  assertAudioWorklet(dir);
  for (const name of expected) {
    assertSelfContainedScript(path.join(dir, name));
    assertScopedScript(path.join(dir, name));
  }
}

/** Packaged background imports require module loading in either browser. */
export function assertBackgroundScriptLoading(dir: string): void {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const background = manifest.background;
  if (background.type === 'module') return;
  const scripts: string[] = background.scripts ?? [background.service_worker];
  for (const script of scripts) assertSelfContainedScript(path.join(dir, script));
}
