import * as fs from 'fs';
import * as path from 'path';

import { ZipArchive } from 'archiver';
import { build } from 'vite';

import { ECHO_WASM_PATH, ECHO_WORKLET_PATH } from '../src/protocol/audio-assets';

import { bundleMinify, resolveBundleBuildMode } from './build-mode';
import { assertSelfContainedBundles } from './bundle-integrity';
import { ECHO_DSP_BINARY } from './echo-dsp';
import { assertProviderSources, classicEntries, discoverDescriptors, isHostOnlySource, type ProviderDescriptor } from './provider-descriptors';

// Chat code that only the isolated world needs. The MAIN script must reach chat through
// `chat/events` and `chat/url`, not the `chat` barrel, or the Twitch theme palette (~22 KB) ships to every host.
const ISOLATED_ONLY_CHAT = /\/src\/chat\/(?:adapters\/|controller\.ts$|detect\.ts$)/;
/** Stateful runtime owners a provider entry must receive through its runtime's services, never bundle. */
const RUNTIME_OWNERS = /\/src\/(?:providers\/(?:registry|runtime-registration|service-element-token)|media-features\/probe|platform\/(?:harvest-ownership|page-fetch))\.ts$/;
// The Settings and popup message table (~13 KB). Content scripts translate through `ui/messages` and the shared fallbacks.
const EXTENSION_PAGE_I18N = /\/src\/i18n\.ts$/;

function copyFolderRecursiveSync(source: string, target: string) {
  let files: string[] = [];

  // Check if folder needs to be created
  const targetFolder = path.join(target, path.basename(source));
  if (!fs.existsSync(targetFolder)) {
    fs.mkdirSync(targetFolder, { recursive: true });
  }

  // Copy
  if (fs.lstatSync(source).isDirectory()) {
    files = fs.readdirSync(source);
    files.forEach((file) => {
      const curSource = path.join(source, file);
      if (fs.lstatSync(curSource).isDirectory()) {
        copyFolderRecursiveSync(curSource, targetFolder);
      } else {
        fs.copyFileSync(curSource, path.join(targetFolder, file));
      }
    });
  }
}

function copyDirContentSync(srcDir: string, destDir: string) {
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }
  const items = fs.readdirSync(srcDir);
  for (const item of items) {
    const srcPath = path.join(srcDir, item);
    const destPath = path.join(destDir, item);
    if (fs.lstatSync(srcPath).isDirectory()) {
      copyFolderRecursiveSync(srcPath, destDir);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function copyIfExistsSync(srcDir: string, destDir: string) {
  if (fs.existsSync(srcDir)) {
    copyFolderRecursiveSync(srcDir, destDir);
  }
}

function zipDirectory(sourceDir: string, outPath: string): Promise<void> {
  const archive = new ZipArchive({ zlib: { level: 9 } });
  const stream = fs.createWriteStream(outPath);

  return new Promise((resolve, reject) => {
    archive
      .directory(sourceDir, false)
      .on('error', (err) => reject(err))
      .pipe(stream);

    stream.on('close', () => resolve());
    archive.finalize();
  });
}

function assertBundleBoundary(entryName: string, normalized: string, id: string, descriptors: ProviderDescriptor[]): void {
  const isProviderBundle = entryName.startsWith('providers/');
  if (!isProviderBundle && descriptors.some(descriptor => isHostOnlySource(normalized, descriptor))) {
    throw new Error(`${entryName} includes extracted provider code: ${id}`);
  }
  if (EXTENSION_PAGE_I18N.test(normalized)) {
    throw new Error(`${entryName} includes the extension-page message table: ${id}`);
  }
  if (entryName === 'mainWorld' && ISOLATED_ONLY_CHAT.test(normalized)) {
    throw new Error(`${entryName} includes isolated-world chat code: ${id}`);
  }
  if (isProviderBundle && RUNTIME_OWNERS.test(normalized)) {
    throw new Error(`${entryName} duplicates runtime state: ${id}`);
  }
}

async function buildClassicScript(
  entryName: string,
  entryFile: string,
  mode: ReturnType<typeof resolveBundleBuildMode>
): Promise<void> {
  const root = path.resolve(__dirname, '..');
  await build({
    configFile: false,
    root,
    publicDir: false,
    plugins: [{ name: 'provider-boundaries', generateBundle(_options, bundle) {
      const descriptors = discoverDescriptors(root);
      const chunks = Object.values(bundle).filter(chunk => chunk.type === 'chunk');
      for (const chunk of chunks) {
        for (const [id, module] of Object.entries(chunk.modules)) {
          if (!module.renderedLength) continue;
          const normalized = id.replaceAll('\\', '/');
          assertBundleBoundary(entryName, normalized, id, descriptors);
        }
      }
    } }],
    build: {
      emptyOutDir: false,
      outDir: path.join(root, 'dist'),
      // esbuild shortens syntax, whitespace, and local names. Property names
      // stay intact. keepNames is off: preserving function names raised page
      // heap by about 2.6MB versus mangled output on a parent plus 12 frames.
      // These files must stay one classic script, so the 500kB split hint does not apply.
      chunkSizeWarningLimit: 1024,
      minify: bundleMinify(mode),
      cssCodeSplit: false,
      rollupOptions: {
        input: path.join(root, entryFile),
        output: {
          format: 'es',
          inlineDynamicImports: true,
          entryFileNames: `${entryName}.js`,
          assetFileNames: (assetInfo) => {
            if (entryName === 'content' && assetInfo.name && assetInfo.name.endsWith('.css')) {
              return 'content.css';
            }
            return 'assets/[name]-[hash][extname]';
          }
        }
      }
    }
  });
  scopeClassicScript(path.join(root, 'dist', `${entryName}.js`));
}

/**
 * The MAIN-world bundle shares its global scope with the host page, so every top-level name
 * (including esbuild helpers hoisted above Rollup's own IIFE) must live in one function scope.
 * Output is strict like the ES modules it came from. See assertScopedScript.
 */
function scopeClassicScript(file: string): void {
  fs.writeFileSync(file, `(function(){"use strict";${fs.readFileSync(file, 'utf8')}\n})();\n`);
}

async function run() {
  try {
    const descriptors = discoverDescriptors();
    assertProviderSources(process.cwd(), descriptors);
    const mode = resolveBundleBuildMode();
    console.log(`=== Starting TypeScript + Vite Bundle & Build (${mode}) ===`);
    
    // 1. Run Vite build
    console.log('Compiling TypeScript and HTML via Vite...');
    await build({ configFile: path.resolve(__dirname, '../config/vite.config.ts') });
    console.log('Bundling isolated MV3 classic scripts...');
    for (const entry of classicEntries(descriptors)) await buildClassicScript(entry.output, entry.source, mode);
    // The echo-reduction worklet and its committed DSP binary (see scripts/echo-dsp.ts).
    await buildClassicScript(ECHO_WORKLET_PATH.replace(/\.js$/, ''), 'src/platform/echo-reduction-worklet.ts', mode);

    const distDir = path.resolve(__dirname, '../dist');
    fs.copyFileSync(path.resolve(__dirname, '..', ECHO_DSP_BINARY), path.join(distDir, ECHO_WASM_PATH));
    assertSelfContainedBundles(distDir);
    const chromeStagingDir = path.resolve(__dirname, '../chrome-unpacked');
    const firefoxStagingDir = path.resolve(__dirname, '../firefox-unpacked');

    // Clean any prior temp directories
    fs.rmSync(chromeStagingDir, { recursive: true, force: true });
    fs.rmSync(firefoxStagingDir, { recursive: true, force: true });

    // 2. Copy Vite dist output to target packages
    console.log('Copying build assets to staging folders...');
    copyDirContentSync(distDir, chromeStagingDir);
    copyDirContentSync(distDir, firefoxStagingDir);

    // Clean dist folder itself temporarily so it only houses the final zip outputs and unpacked extensions
    fs.rmSync(distDir, { recursive: true, force: true });
    fs.mkdirSync(distDir, { recursive: true });

    // 3. Sync version from package.json to manifest.json and copy manifests
    console.log('Syncing version from package.json to manifest.json...');
    const pkgPath = path.resolve(__dirname, '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    
    let version = pkg.version;
    const isCI = process.env.CI === 'true';

    if (!isCI) {
      const now = new Date();
      const yy = String(now.getFullYear()).slice(-2);
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      const dd = String(now.getDate()).padStart(2, '0');
      const hh = String(now.getHours()).padStart(2, '0');
      const min = String(now.getMinutes()).padStart(2, '0');
      version = `0.${yy}.${mm}${dd}.${hh}${min}`;
      console.log(`Local build detected. Generating date-based version: ${version}`);
    } else {
      const envTag = process.env.RELEASE_TAG || process.env.GITHUB_REF_NAME || '';
      const tagVersion = envTag.replace(/^v/, '');
      if (/^\d+\.\d+\.\d+/.test(tagVersion)) {
        version = tagVersion;
        console.log(`CI build detected. Overriding version with tag-derived version: ${version}`);
      } else {
        console.log(`CI build detected. Using version from package.json: ${version}`);
      }
    }

    const manifestPath = path.resolve(__dirname, '../manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    
    if (isCI) {
      // Sync back to root manifest.json only in CI to keep local git status clean
      manifest.version = version;
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    } else {
      // Just modify the manifest object in memory for local packaging
      manifest.version = version;
    }

    // Write to staging dirs
    fs.writeFileSync(
      path.resolve(chromeStagingDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );
    fs.writeFileSync(
      path.resolve(firefoxStagingDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );

    copyFolderRecursiveSync(
      path.resolve(__dirname, '../icons'),
      chromeStagingDir
    );
    copyFolderRecursiveSync(
      path.resolve(__dirname, '../icons'),
      firefoxStagingDir
    );

    copyIfExistsSync(
      path.resolve(__dirname, '../_locales'),
      chromeStagingDir
    );
    copyIfExistsSync(
      path.resolve(__dirname, '../_locales'),
      firefoxStagingDir
    );

    // 4. Inject Gecko settings for Firefox manifest.json
    console.log('Injecting Firefox-specific manifest settings...');
    const firefoxManifestPath = path.resolve(firefoxStagingDir, 'manifest.json');
    const firefoxManifest = JSON.parse(fs.readFileSync(firefoxManifestPath, 'utf8'));
    // Chromium-only key; Firefox states its minimum in strict_min_version.
    delete firefoxManifest.minimum_chrome_version;
    firefoxManifest.browser_specific_settings = {
      gecko: {
        id: 'theater-everywhere@tomaszjanusz.dev',
        strict_min_version: '140.0',
        data_collection_permissions: {
          required: ['none'],
          optional: []
        }
      }
    };
    // AMO limits names to 50 characters, so Firefox keeps the name without the store slogan.
    firefoxManifest.name = '__MSG_extensionNameCompact__';
    // Replace service_worker with scripts[] for Firefox (service_worker is unsupported)
    if (firefoxManifest.background) {
      const sw = firefoxManifest.background.service_worker;
      // Vite shares ESM chunks with the options and popup entries.
      firefoxManifest.background = { scripts: [sw], type: manifest.background.type };
    }
    if (!firefoxManifest.permissions) {
      firefoxManifest.permissions = [];
    }
    if (!firefoxManifest.permissions.includes('theme')) {
      firefoxManifest.permissions.push('theme');
    }
    fs.writeFileSync(
      firefoxManifestPath,
      JSON.stringify(firefoxManifest, null, 2),
      'utf8'
    );

    // 5. Package into ZIP files
    console.log('Archiving extensions...');
    await zipDirectory(chromeStagingDir, path.resolve(distDir, 'theater-everywhere-chrome.zip'));
    console.log('  - Created dist/theater-everywhere-chrome.zip');

    await zipDirectory(firefoxStagingDir, path.resolve(distDir, 'theater-everywhere-firefox.zip'));
    console.log('  - Created dist/theater-everywhere-firefox.zip');

    // 6. Move staging folders to dist for development/unpacked testing
    console.log('Moving unpacked extensions to dist/ for easy browser loading...');
    fs.renameSync(chromeStagingDir, path.resolve(distDir, 'chrome-unpacked'));
    console.log('  - Created dist/chrome-unpacked/');
    
    fs.renameSync(firefoxStagingDir, path.resolve(distDir, 'firefox-unpacked'));
    console.log('  - Created dist/firefox-unpacked/');

    console.log('=== TypeScript + Vite Extension Build Successful! ===');
  } catch (error) {
    console.error('Build failed with error:', error);
    process.exit(1);
  }
}

run();
