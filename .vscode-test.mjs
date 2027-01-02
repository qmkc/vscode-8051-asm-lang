import { defineConfig } from '@vscode/test-cli';

// Built by `node scripts/test.js --integration`.
export default defineConfig({
  files: 'out/test/integration.test.cjs',
  version: '1.90.0',
});
