import * as vscode from 'vscode';
import { isIdentifier, type Runtime } from '@mcs-runtime/core';

import { analyzeDocument, wordRangeAt } from './document';
import { occurrenceRanges } from './referenceProvider';

/** Renames a symbol throughout one file. A `LOCAL` macro label is
 * refused: the rename is textual, and another macro may reuse the name. */
export class SymbolRenameProvider implements vscode.RenameProvider {
  constructor(private readonly rt: Runtime) {}

  prepareRename(document: vscode.TextDocument, position: vscode.Position): vscode.Range {
    return this.resolveSymbol(document, position).wordRange;
  }

  provideRenameEdits(
    document: vscode.TextDocument,
    position: vscode.Position,
    newName: string,
  ): vscode.WorkspaceEdit {
    if (!isIdentifier(newName)) {
      throw new Error(vscode.l10n.t("'{0}' is not a valid symbol name.", newName));
    }
    const { word } = this.resolveSymbol(document, position);
    const edit = new vscode.WorkspaceEdit();
    for (const range of occurrenceRanges(document, word)) {
      edit.replace(document.uri, range, newName);
    }
    return edit;
  }

  private resolveSymbol(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): { word: string; wordRange: vscode.Range } {
    const wordRange = wordRangeAt(document, position);
    if (!wordRange) {
      throw new Error(vscode.l10n.t('Nothing to rename here.'));
    }
    const word = document.getText(wordRange);
    const defs = analyzeDocument(this.rt, document).symbols.get(word.toUpperCase());
    if (!defs) {
      throw new Error(
        vscode.l10n.t(
          'Only a label, constant (EQU/SET/BIT/.../SEGMENT), or macro defined in this file can be renamed.',
        ),
      );
    }
    if (defs.some((def) => def.macroScope)) {
      throw new Error(
        vscode.l10n.t(
          "'{0}' is a LOCAL name scoped to one macro - renaming it here could also rewrite an unrelated same-named LOCAL inside a different macro.",
          word,
        ),
      );
    }
    return { word, wordRange };
  }
}
