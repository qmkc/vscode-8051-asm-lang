import * as vscode from 'vscode';
import {
  stripComment,
  type Analysis,
  type Runtime,
  type SymbolDef,
  type SymbolKind,
} from '@mcs-runtime/core';

import { dialectOfLanguage } from '../dialect';
import { lookupOpcodeEntry } from '../language/opcodeTable';
import {
  matchEncoding,
  renderDescriptionOnlyMarkdown,
  renderHoverMarkdown,
  renderSymbolHoverMarkdown,
  splitTopLevelOperands,
} from '../language/hoverLogic';
import { getCatalog, LocaleCatalog, resolveLocale } from '../language/locales';
import { findEndLineIndex } from '../language/parsing';
import { describeRegister } from '../language/registerDocs';
import { analyzeDocument, toRange, wordRangeAt } from './document';

/** The nearest label at or before `line` (0-indexed). */
function findEnclosingLabel(analysis: Analysis, line: number): string | undefined {
  let best: SymbolDef | undefined;
  for (const defs of analysis.symbols.values()) {
    for (const def of defs) {
      if (def.kind === 'label' && def.line <= line && (!best || def.line > best.line)) {
        best = def;
      }
    }
  }
  return best?.name;
}

export class CatalogHoverProvider implements vscode.HoverProvider {
  constructor(private readonly rt: Runtime) {}

  provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.ProviderResult<vscode.Hover> {
    const wordRange = wordRangeAt(document, position);
    if (!wordRange) {
      return undefined;
    }

    const lines: string[] = [];
    for (let line = 0; line < document.lineCount; line++) {
      lines.push(document.lineAt(line).text);
    }
    const endIdx = findEndLineIndex(lines);
    if (endIdx !== -1 && position.line > endIdx) {
      return undefined; // past a top-level END - assembly stops there.
    }

    const catalog = getCatalog(resolveLocale(vscode.env.language));
    const analysis = analyzeDocument(this.rt, document);

    return (
      this.tryMnemonicHover(document, position, wordRange, catalog, analysis) ??
      this.trySymbolHover(wordRange, document, catalog, analysis) ??
      this.tryRegisterHover(wordRange, document)
    );
  }

  /** Checked last, so a user symbol spelt like a register wins. */
  private tryRegisterHover(
    wordRange: vscode.Range,
    document: vscode.TextDocument,
  ): vscode.Hover | undefined {
    const word = document.getText(wordRange);
    const { registers } = this.rt.catalog(dialectOfLanguage(document.languageId));
    const description = describeRegister(registers, word);
    return description
      ? new vscode.Hover(new vscode.MarkdownString(description), wordRange)
      : undefined;
  }

  /** The opcode-table reference for a classic mnemonic; description
   * only for an MCS-251 one, which has no table entry. */
  private tryMnemonicHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    wordRange: vscode.Range,
    catalog: LocaleCatalog,
    analysis: Analysis,
  ): vscode.Hover | undefined {
    const at = analysis.mnemonicAt(position.line);
    if (!at) {
      return undefined;
    }
    const mnemonicRange = toRange(at);
    if (!wordRange.isEqual(mnemonicRange)) {
      return undefined;
    }

    const mnemonicUpper = at.token.toUpperCase();
    const lineText = stripComment(document.lineAt(position.line).text);
    const operandText = lineText.slice(at.character + at.length).trim();

    const label = findEnclosingLabel(analysis, position.line);

    const entry = lookupOpcodeEntry(mnemonicUpper);
    if (!entry) {
      const markdown = renderDescriptionOnlyMarkdown(catalog, mnemonicUpper, operandText, label);
      return markdown
        ? new vscode.Hover(new vscode.MarkdownString(markdown), mnemonicRange)
        : undefined;
    }

    const operandTexts = splitTopLevelOperands(operandText);
    const symbolKindOf = (name: string): SymbolKind | undefined =>
      analysis.symbols.get(name.toUpperCase())?.[0]?.kind;
    const match = matchEncoding(entry, operandTexts, symbolKindOf);

    const markdown = renderHoverMarkdown(catalog, mnemonicUpper, operandText, entry, match, label);
    return new vscode.Hover(new vscode.MarkdownString(markdown), mnemonicRange);
  }

  /** Hover for a bare reference to a label/EQU/SET/BIT/data/macro symbol. */
  private trySymbolHover(
    wordRange: vscode.Range,
    document: vscode.TextDocument,
    catalog: LocaleCatalog,
    analysis: Analysis,
  ): vscode.Hover | undefined {
    const word = document.getText(wordRange);
    const defs = analysis.symbols.get(word.toUpperCase());
    if (!defs) {
      return undefined;
    }

    const markdown = renderSymbolHoverMarkdown(catalog, defs[0]);
    return new vscode.Hover(new vscode.MarkdownString(markdown), wordRange);
  }
}
