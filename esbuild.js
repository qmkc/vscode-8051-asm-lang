// Bundles the extension to dist/extension.js and copies the wasm binary
// next to it, where src/runtime.ts reads it from.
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
  if (watch) {
    await ctx.watch();
  } else {
    const result = await ctx.rebuild();
    await ctx.dispose();
    if (result.errors.length > 0) {
      process.exit(1);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
