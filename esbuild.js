// Bundles the extension to dist/extension.js and copies the wasm binary
// next to it, where src/runtime.ts reads it from. The Machine panel's
// page goes to dist/panel.js and dist/panel.css.
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

// The start/finish lines are what the `$esbuild-watch` problem matcher
// in .vscode/tasks.json keys on.
const reportPlugin = {
  name: 'report',
  setup(build) {
    build.onStart(() => console.log('[watch] build started'));
    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      }
      console.log('[watch] build finished');
    });
  },
};

const copyWasmPlugin = {
  name: 'copy-wasm',
  setup(build) {
    build.onEnd(() => {
      const wasm = require.resolve('@mcs-runtime/wasm/mcs_wasm_bg.wasm', {
        paths: [path.dirname(require.resolve('@mcs-runtime/core/package.json'))],
      });
      fs.mkdirSync('dist', { recursive: true });
      fs.copyFileSync(wasm, path.join('dist', 'mcs_wasm_bg.wasm'));
    });
  },
};

async function main() {
  fs.rmSync('dist', { recursive: true, force: true });
  const ctx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    logLevel: 'silent',
    plugins: [reportPlugin, copyWasmPlugin],
  });
  // The Machine panel's page: its script and its stylesheet, for the
  // webview, which is a browser.
  const page = await esbuild.context({
    entryPoints: ['webview/panel.ts', 'webview/panel.css'],
    bundle: true,
    format: 'iife',
    minify: production,
    sourcemap: false,
    platform: 'browser',
    target: 'es2022',
    outdir: 'dist',
    logLevel: 'silent',
    plugins: [reportPlugin],
  });
  if (watch) {
    await Promise.all([ctx.watch(), page.watch()]);
  } else {
    const results = [await ctx.rebuild(), await page.rebuild()];
    await Promise.all([ctx.dispose(), page.dispose()]);
    if (results.some((result) => result.errors.length > 0)) {
      process.exit(1);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
