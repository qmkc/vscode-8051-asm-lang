import * as vscode from 'vscode';
import { findOccurrences, type Runtime } from '@mcs-runtime/core';

import { truncateAtEnd } from '../language/parsing';
import { analyzeDocument, toRange, wordRangeAt } from './document';

/** Every occurrence of `word` in the document's code, for Find All
 * References and Rename. */
export function occurrenceRanges(document: vscode.TextDocument, word: string): vscode.Range[] {
  return findOccurrences(truncateAtEnd(document.getText()), word).map(toRange);
}

export class SymbolReferenceProvider implements vscode.ReferenceProvider {
  constructor(private readonly rt: Runtime) {}

  provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
    context: vscode.ReferenceContext,
  ): vscode.Location[] | undefined {
    const wordRange = wordRangeAt(document, position);
    if (!wordRange) {
      return undefined;
    }
    const word = document.getText(wordRange);
    const defs = analyzeDocument(this.rt, document).symbols.get(word.toUpperCase());
    if (!defs) {
      return undefined;
    }
    const isDefinition = (range: vscode.Range) =>
      defs.some((d) => d.line === range.start.line && d.character === range.start.character);
    return occurrenceRanges(document, word)
      .filter((range) => context.includeDeclaration || !isDefinition(range))
      .map((range) => new vscode.Location(document.uri, range));
  }
}
