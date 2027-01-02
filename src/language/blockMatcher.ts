import { stripComment } from '@mcs-runtime/core';

import { leadingKeyword } from './parsing';

export type BlockKind = 'IF' | 'MACRO' | 'REPT' | 'WHILE';

export interface MatchedBlock {
  kind: BlockKind;
  startLine: number;
  endLine: number;
}

export interface UnclosedBlock {
  kind: BlockKind;
  line: number;
}

export interface BlockMatchResult {
  matched: MatchedBlock[];
  unclosed: UnclosedBlock[];
}

/** Matches MACRO/IF/REPT/WHILE blocks against their ENDM/ENDIF/ENDW across
 * a flat list of lines, reporting well-formed pairs plus anything left
 * open. Dialect-agnostic - IF/MACRO/REPT/WHILE syntax is identical in A51
 * and A251 (both delegate to the same `mcs51-asm` preprocessing pass).
 * Powers folding; an unmatched closer or a block the real assembler
 * itself already reports as never-closed is just an ordinary `assemble()`
 * diagnostic now (see `providers/diagnostics.ts`), not this module's
 * concern. */
export function matchBlocks(lines: readonly string[]): BlockMatchResult {
  const stack: UnclosedBlock[] = [];
  const matched: MatchedBlock[] = [];

  for (let line = 0; line < lines.length; line++) {
    const keyword = leadingKeyword(stripComment(lines[line]));
    if (!keyword) {
      continue;
    }

    if (keyword === 'IF' || keyword === 'MACRO' || keyword === 'REPT' || keyword === 'WHILE') {
      stack.push({ kind: keyword, line });
      continue;
    }

    if (keyword === 'ENDIF') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'IF') {
        stack.pop();
        matched.push({ kind: 'IF', startLine: top.line, endLine: line });
      }
    } else if (keyword === 'ENDM') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'MACRO' || top?.kind === 'REPT') {
        stack.pop();
        matched.push({ kind: top.kind, startLine: top.line, endLine: line });
      }
    } else if (keyword === 'ENDW') {
      const top = stack[stack.length - 1];
      if (top?.kind === 'WHILE') {
        stack.pop();
        matched.push({ kind: 'WHILE', startLine: top.line, endLine: line });
      }
    }
  }

  return { matched, unclosed: stack };
}
