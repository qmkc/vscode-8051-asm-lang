// Include-aware assembling shared by diagnostics and the debug adapter.
// No `vscode` import, so it runs in plain Node tests.
import * as fs from 'fs';
import * as path from 'path';
import type { AssembleResult, Dialect, IncludeReader, Runtime } from '@mcs-runtime/core';

/** Largest `$INCLUDE` file that will be read. */
export const MAX_INCLUDE_BYTES = 4 * 1024 * 1024;

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function realPath(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

/**
 * Builds a `$INCLUDE` loader that resolves a path against the directory
 * of the file containing the directive and only reads files inside
 * `root` (symlinks resolved), no larger than {@link MAX_INCLUDE_BYTES}.
 * Files are named by their absolute path.
 *
 * @param openText text of an open editor buffer for an absolute path
 */
export function createIncludeReader(
  root: string,
  openText: (absolutePath: string) => string | undefined = () => undefined,
): IncludeReader {
  const realRoot = realPath(root) ?? path.resolve(root);
  return (written, from) => {
    if (!path.isAbsolute(from)) {
      return undefined; // The including buffer has no file on disk.
    }
    // Keil sources are usually written with Windows separators.
    const relative = path.sep === '/' ? written.replace(/\\/g, '/') : written;
    const name = path.resolve(path.dirname(from), relative);
    const real = realPath(name);
    if (!real || !isInside(realRoot, real)) {
      return undefined;
    }
    const open = openText(name);
    if (open !== undefined) {
      return { name, text: open };
    }
    try {
      const stat = fs.statSync(real);
      if (!stat.isFile() || stat.size > MAX_INCLUDE_BYTES) {
        return undefined;
      }
      return { name, text: fs.readFileSync(real, 'utf8') };
    } catch {
      return undefined;
    }
  };
}

export interface ProgramSource {
  /** Absolute path of the entry file, or `undefined` for a buffer with
   * no file on disk (its `$INCLUDE`s then cannot be resolved). */
  path: string | undefined;
  text: string;
  dialect: Dialect;
  /** Directory includes may not leave. Defaults to the entry file's
   * directory. */
  root?: string;
  openText?: (absolutePath: string) => string | undefined;
}

/** Assembles a program. Included files are reported under their absolute
 * path; the entry file as `null`. */
export function assembleProgram(rt: Runtime, source: ProgramSource): AssembleResult {
  const entry = source.path ? path.resolve(source.path) : '';
  return rt.assemble(source.text, {
    dialect: source.dialect,
    fileName: entry,
    readInclude: createIncludeReader(source.root ?? path.dirname(entry), source.openText),
  });
}
