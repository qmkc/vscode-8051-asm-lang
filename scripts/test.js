// Bundles src/test/*.test.ts into one CommonJS file and runs it.
//
//   node scripts/test.js                 plain Node, `vscode` replaced by
//                                        src/test/vscodeStub.ts
//   node scripts/test.js --integration   bundle only, real `vscode`; run
//                                        by `vscode-test` (.vscode-test.mjs)
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const testDir = path.join(root, 'src', 'test');
const integration = process.argv.includes('--integration');
const outfile = path.join(root, 'out', 'test', integration ? 'integration.test.cjs' : 'unit.cjs');

const imports = fs
  .readdirSync(testDir)
  .filter((file) => file.endsWith('.test.ts'))
  .map((file) => `import './${file}';`)
  .join('\n');

esbuild.buildSync({
  stdin: { contents: imports, resolveDir: testDir, loader: 'ts' },
  outfile,
  bundle: true,
  format: 'cjs',
  platform: 'node',
  sourcemap: 'inline',
  // Dependencies load from node_modules, so the wasm is found on disk.
  packages: 'external',
  logLevel: 'warning',
  ...(integration
    ? { external: ['vscode'] }
    : {
        alias: { vscode: path.join(testDir, 'vscodeStub.ts') },
        // The tests use mocha's `suite`/`test` globals.
        banner: {
          js: "const { describe: suite, test, afterEach: teardown } = require('node:test');",
        },
      }),
});

if (!integration) {
  const run = spawnSync(process.execPath, ['--enable-source-maps', '--test', outfile], {
    stdio: 'inherit',
  });
  process.exit(run.status ?? 1);
}
