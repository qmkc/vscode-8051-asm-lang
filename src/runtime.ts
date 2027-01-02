import * as fs from 'fs';
import * as path from 'path';
import { loadRuntimeSync, type Runtime } from '@mcs-runtime/core';

/** Loads the wasm binary the build copies next to the bundled
 * `extension.js`. */
export function loadBundledRuntime(): Runtime {
  return loadRuntimeSync(fs.readFileSync(path.join(__dirname, 'mcs_wasm_bg.wasm')));
}
