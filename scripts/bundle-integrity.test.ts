import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  assertBackgroundScriptLoading, assertScopedScript, assertScriptingInventory, assertSelfContainedScript, assertWebAccessible
} from './bundle-integrity';

const requireFromVite = createRequire(path.resolve(__dirname, '../node_modules/vite/package.json'));

function minifyWithViteEsbuild(source: string): string {
  const pkg = requireFromVite.resolve('esbuild/package.json');
  const bin = path.join(path.dirname(pkg), 'bin', 'esbuild');
  const dir = mkdtempSync(path.join(tmpdir(), 'te-esbuild-'));
  const input = path.join(dir, 'in.js');
  writeFileSync(input, source);
  try {
    return execFileSync(bin, [input, '--minify'], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withScript(source: string, run: (filePath: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), 'te-bundle-'));
  const filePath = path.join(dir, 'content.js');
  writeFileSync(filePath, source);
  try {
    run(filePath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('bundle integrity gate', () => {
  it('rejects top-level declarations that would leak into the page global scope', () => {
    for (const source of ['function va(t,e){return t}va(1,2);', 'const oo=1;(function(){})();', 'var a=1;', '(function(){})();function leak(){}', '(function(){})();var leak=1;']) {
      withScript(source, (filePath) => {
        assert.throws(() => assertScopedScript(filePath), /IIFE/);
      });
    }
  });

  it('accepts a wrapped bundle after banner comments and rejects unterminated ones without hanging', () => {
    withScript('/* a */ /* b */\n(function(){})();', (filePath) => assert.doesNotThrow(() => assertScopedScript(filePath)));
    withScript('/*' + '*//*'.repeat(50000), (filePath) => assert.throws(() => assertScopedScript(filePath), /IIFE/));
  });

  it('accepts a wrapped bundle followed by a sourcemap comment', () => {
    withScript('(function(){})();\n//# sourceMappingURL=x.map\n', (filePath) => assert.doesNotThrow(() => assertScopedScript(filePath)));
  });

  it('accepts a classic IIFE', () => {
    withScript('(function(){ var x = 1; })();', (filePath) => {
      assert.doesNotThrow(() => assertSelfContainedScript(filePath));
    });
  });

  it('rejects namespace, mixed, side-effect imports and exports', () => {
    const samples = [
      'import * as foo from "./x.js";',
      'import foo, { bar } from "./x.js";',
      'import "./x.js";',
      'export const x = 1;',
      'export default function x() {}',
      'export { foo } from "./x.js";',
      'export{foo};',
      'import"x.js";',
      'import{foo}from"x.js";',
      'const load = () => import("./x.js");'
    ];
    for (const source of samples) {
      withScript(source, (filePath) => {
        assert.throws(() => assertSelfContainedScript(filePath), /ESM/);
      });
    }
  });

  it('accepts minified classic output and rejects a minified re-export', () => {
    const classic = minifyWithViteEsbuild(
      '(function originalName(){ const value = 1; return value; })();'
    );
    withScript(classic, (filePath) => {
      assert.doesNotThrow(() => assertSelfContainedScript(filePath));
    });

    const reexport = minifyWithViteEsbuild('export { value } from "./x.js";');
    withScript(reexport, (filePath) => {
      assert.throws(() => assertSelfContainedScript(filePath), /ESM/);
    });
  });
});

it('requires module loading for packaged Firefox background imports', () => {
  withScript('import "./shared.js";', filePath => {
    const dir = path.dirname(filePath);
    const manifest = path.join(dir, 'manifest.json');
    writeFileSync(manifest, JSON.stringify({ background: { scripts: ['content.js'] } }));
    assert.throws(() => assertBackgroundScriptLoading(dir), /ESM/);
    writeFileSync(manifest, JSON.stringify({ background: { scripts: ['content.js'], type: 'module' } }));
    assert.doesNotThrow(() => assertBackgroundScriptLoading(dir));
  });
});

it('makes the echo-reduction worklet and its DSP the only web-accessible code, under dynamic URLs', () => {
  const css = { resources: ['content.css'] };
  const audio = { resources: ['audio/echo-reduction.js', 'audio/echo-reduction.wasm'], use_dynamic_url: true };
  assert.doesNotThrow(() => assertWebAccessible([css, audio]));
  for (const [rules, reason] of [
    [[css], /Only the echo-reduction worklet/],
    [[css, audio, { resources: ['providers/youtube/main.js'] }], /Only the echo-reduction worklet/],
    [[css, { ...audio, resources: ['audio/*'] }], /Only the echo-reduction worklet/],
    [[css, { ...audio, resources: [...audio.resources, 'content.css'] }], /list only the worklet/],
    [[css, { resources: audio.resources }], /dynamic URLs/],
    [[css, { resources: ['audio/echo-reduction.js'], use_dynamic_url: true }, { resources: ['audio/echo-reduction.wasm'], use_dynamic_url: true }], /list only the worklet/]
  ] as const) assert.throws(() => assertWebAccessible(rules), reason);
});

it('scripting only runs one function in the isolated world: an exact inventory of packaged code', () => {
  // The injected function, as minified: it reads only its parameters, its own names and the frame's globals.
  const func = 'function Gt(e,t){const n=[document],o={led:new WeakSet};for(const r of n)r.querySelectorAll("*");return{n,o,u:Date.now()>t.until,e}}';
  const call = (options: string) => `chrome.scripting.executeScript(${options}).then(r=>r)`;
  const injects = '{target:{tabId:t,allFrames:!0},func:Gt,args:zt(e),injectImmediately:!0}';
  const packaged = (background: string, others: Record<string, string> = {}) => new Map(Object.entries({
    'background.js': `import{a as q}from"./assets/chunk.js";const zt=e=>[e,{until:Date.now()}];${func};${background}`,
    'assets/chunk.js': 'export const a={files:["unrelated"]};',
    // The privacy notice in Settings names the permission in prose.
    'assets/options.js': 'const n="- **scripting:** only with Pause other tabs on";',
    'content.js': '(()=>{const o={files:1};o.files})();',
    ...others
  }));
  assert.doesNotThrow(() => assertScriptingInventory(packaged(call(injects))));
  assert.doesNotThrow(() => assertScriptingInventory(packaged(call(injects.replace('Gt', '(e,t)=>t.until')))));
  assert.doesNotThrow(() => assertScriptingInventory(packaged(`const Ht=function(e){return{e}};${call(injects.replace('Gt', 'Ht'))}`)));
  for (const [scripts, reason] of [
    // A loader in the page's world, a file loader, shorthand or computed, and an options object that is not literal.
    [packaged(call(injects.replace('}', '},world:"MAIN"'))), /only run a function in the isolated world/],
    [packaged(call('{target:{tabId:t},files:["providers/soop/isolated.js"]}')), /only run a function in the isolated world/],
    [packaged(`const target={tabId:t},files=["p.js"];${call('{target,files}')}`), /only run a function in the isolated world/],
    [packaged(call('{target:{tabId:t},["files"]:["p.js"]}')), /only run a function in the isolated world/],
    [packaged(call('o')), /only run a function in the isolated world/],
    // A function that imports a packaged file, in background.js or in a chunk it imports.
    [packaged(`const Gt=()=>import("./providers/soop/isolated.js");${call(injects)}`), /background.js imports code at run time/],
    [packaged(call(injects), { 'assets/chunk.js': 'export const a=()=>import("../providers/soop/isolated.js");' }), /assets\/chunk.js imports code at run time/],
    // Any other use: registering scripts, another name for the API, or another file.
    [packaged(`${call(injects)};chrome.scripting.registerContentScripts([])`), /Only background.js may use scripting, once/],
    [packaged(`const{scripting:s}=chrome;s.executeScript(${injects})`), /only as chrome.scripting.executeScript/],
    [packaged(`chrome["scripting"].executeScript(${injects})`), /only as chrome.scripting.executeScript/],
    [packaged(`browser.scripting.executeScript(${injects})`), /only as chrome.scripting.executeScript/],
    [packaged('', { 'content.js': call(injects) }), /Only background.js may use scripting, once/],
    // A function reading a name of background.js, imported, or under a shorthand property: executeScript sends its
    // source alone. An import or call is no function.
    [packaged(`const Kt=10;function Jt(e){return e>Kt}${call(injects.replace('Gt', 'Jt'))}`), /reads Kt, declared outside it/],
    [packaged(`function Jt(){return q.files}${call(injects.replace('Gt', 'Jt'))}`), /reads q, declared outside it/],
    [packaged(`const Kt=1;function Jt(){return{Kt}}${call(injects.replace('Gt', 'Jt'))}`), /reads Kt, declared outside it/],
    [packaged(`function Jt(){return Gt()}${call(injects.replace('Gt', 'Jt'))}`), /reads Gt, declared outside it/],
    [packaged(call(injects.replace('Gt', 'q'))), /must inject a function declared in background.js/],
    [packaged(call(injects.replace('Gt', 'zt(1)'))), /must inject a function declared in background.js/]
  ] as const) assert.throws(() => assertScriptingInventory(scripts), reason);
});
