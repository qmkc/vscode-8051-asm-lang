import { loadRuntimeFromDisk } from '@mcs-runtime/core/node';

/** The real wasm core, loaded from node_modules. */
export const rt = loadRuntimeFromDisk();
