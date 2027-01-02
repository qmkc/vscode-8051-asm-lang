import * as vscode from 'vscode';
import type { Analysis, Runtime, TextRange } from '@mcs-runtime/core';

import { dialectOfLanguage } from '../dialect';
import { truncateAtEnd, WORD } from '../language/parsing';

/** The document's symbols, up to its `END`. `Runtime.analyze` caches by
 * text, so every provider asking about the same version shares one parse. */
export function analyzeDocument(rt: Runtime, document: vscode.TextDocument): Analysis {
  return rt.analyze(truncateAtEnd(document.getText()), dialectOfLanguage(document.languageId));
}

export function toRange(range: TextRange): vscode.Range {
  return new vscode.Range(range.line, range.character, range.line, range.character + range.length);
}

export function wordRangeAt(
  document: vscode.TextDocument,
  position: vscode.Position,
): vscode.Range | undefined {
  return document.getWordRangeAtPosition(position, WORD);
}
