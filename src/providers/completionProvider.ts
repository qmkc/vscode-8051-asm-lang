import * as vscode from 'vscode';
import type { Runtime, SymbolKind } from '@mcs-runtime/core';

import { dialectOfLanguage } from '../dialect';
import { getCatalog, resolveLocale } from '../language/locales';
import { analyzeDocument } from './document';

const KINDS: Record<SymbolKind, vscode.CompletionItemKind> = {
  label: vscode.CompletionItemKind.Reference,
  equ: vscode.CompletionItemKind.Constant,
  set: vscode.CompletionItemKind.Constant,
  bit: vscode.CompletionItemKind.Variable,
  data: vscode.CompletionItemKind.Variable,
  macro: vscode.CompletionItemKind.Function,
};

/** Offers the assembler's own mnemonics, directives and registers for
 * the document's dialect, plus the symbols the document defines. */
export class CatalogCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly rt: Runtime) {}

  provideCompletionItems(document: vscode.TextDocument): vscode.CompletionItem[] {
    const prose = getCatalog(resolveLocale(vscode.env.language));
    const words = this.rt.catalog(dialectOfLanguage(document.languageId));
    const items: vscode.CompletionItem[] = [];

    for (const mnemonic of words.mnemonics) {
      const item = new vscode.CompletionItem(mnemonic, vscode.CompletionItemKind.Keyword);
      item.documentation = prose.instructions[mnemonic]?.description;
      items.push(item);
    }
    for (const directive of words.directives) {
      items.push(new vscode.CompletionItem(directive, vscode.CompletionItemKind.Keyword));
    }
    for (const register of words.registers) {
      items.push(new vscode.CompletionItem(register, vscode.CompletionItemKind.Variable));
    }
    for (const [def] of analyzeDocument(this.rt, document).symbols.values()) {
      const item = new vscode.CompletionItem(def.name, KINDS[def.kind]);
      item.detail = vscode.l10n.t('{0} - defined at line {1}', def.kind, def.line + 1);
      items.push(item);
    }
    return items;
  }
}
