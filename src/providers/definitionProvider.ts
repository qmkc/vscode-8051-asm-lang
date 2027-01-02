import * as vscode from 'vscode';
import type { Runtime } from '@mcs-runtime/core';

import { analyzeDocument, toRange, wordRangeAt } from './document';

export class SymbolDefinitionProvider implements vscode.DefinitionProvider {
  constructor(private readonly rt: Runtime) {}

  provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Location[] | undefined {
    const range = wordRangeAt(document, position);
    if (!range) {
      return undefined;
    }
    const defs = analyzeDocument(this.rt, document).symbols.get(
      document.getText(range).toUpperCase(),
    );
    return defs?.map((def) => new vscode.Location(document.uri, toRange(def)));
  }
}
