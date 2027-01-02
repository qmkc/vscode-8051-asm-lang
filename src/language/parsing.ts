import { IDENTIFIER, stripComment } from '@mcs-runtime/core';

/** Core's identifier syntax without the `g` flag, for
 * `getWordRangeAtPosition`: a shared global regex carries `lastIndex`. */
export const WORD = new RegExp(IDENTIFIER.source);

const END = /^\s*END\b/i;
const MACRO_DEFINITION = new RegExp(`^\\s*${IDENTIFIER.source}\\s+MACRO\\b`, 'i');

/** Index of the first top-level `END` line, or -1. The assembler stops
 * there, so nothing after it is code. */
export function findEndLineIndex(lines: readonly string[]): number {
  return lines.findIndex((line) => END.test(stripComment(line)));
}

/** `source` cut off after its first top-level `END` line. Earlier line
 * numbers are unchanged. */
export function truncateAtEnd(source: string): string {
  const lines = source.split('\n');
  const end = findEndLineIndex(lines);
  return end === -1 ? source : lines.slice(0, end + 1).join('\n');
}

/** The keyword block matching looks at: `MACRO` for `NAME MACRO ...`,
 * otherwise the line's first word. */
export function leadingKeyword(code: string): string | undefined {
  if (MACRO_DEFINITION.test(code)) {
    return 'MACRO';
  }
  return /^\s*([A-Za-z]+)\b/.exec(code)?.[1]?.toUpperCase();
}
