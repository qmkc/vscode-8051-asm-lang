import * as vscode from 'vscode';
import type { Runtime, SymbolKind } from '@mcs-runtime/core';

import { analyzeDocument, toRange } from './document';

const KINDS: Record<SymbolKind, vscode.SymbolKind> = {
  label: vscode.SymbolKind.Function,
  equ: vscode.SymbolKind.Constant,
  set: vscode.SymbolKind.Constant,
  bit: vscode.SymbolKind.Variable,
  data: vscode.SymbolKind.Variable,
  macro: vscode.SymbolKind.Module,
};

export class SymbolDocumentSymbolProvider implements vscode.DocumentSymbolProvider {
  constructor(private readonly rt: Runtime) {}

  provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    const symbols: vscode.DocumentSymbol[] = [];
    for (const defs of analyzeDocument(this.rt, document).symbols.values()) {
      for (const def of defs) {
        const range = toRange(def);
        symbols.push(new vscode.DocumentSymbol(def.name, def.kind, KINDS[def.kind], range, range));
      }
    }
    return symbols.sort((a, b) => a.range.start.line - b.range.start.line);
  }
}
