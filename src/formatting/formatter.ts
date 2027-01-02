import * as vscode from 'vscode';
import type { FormatOptions, Runtime } from '@mcs-runtime/core';

import { dialectOfLanguage } from '../dialect';
import { findEndLineIndex } from '../language/parsing';

const OPTION_KEYS = [
  'mnemonicColumn',
  'operandColumn',
  'commentColumn',
  'indentStyle',
  'tabSize',
  'longLabelStyle',
  'caseStyle',
  'commaSpacing',
  'semicolonSpacing',
  'indentMacroBody',
  'maxBlankLines',
] as const satisfies readonly (keyof FormatOptions)[];

/** The `mcsAsm.format.*` settings. Defaults come from package.json and
 * the formatter itself; out-of-range numbers are clamped there. */
function readOptions(document: vscode.TextDocument): FormatOptions {
  const config = vscode.workspace.getConfiguration('mcsAsm.format', document.uri);
  return Object.fromEntries(OPTION_KEYS.map((key) => [key, config.get(key)]));
}

function eolOf(document: vscode.TextDocument): string {
  return document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
}

export class FormattingProvider
  implements vscode.DocumentFormattingEditProvider, vscode.DocumentRangeFormattingEditProvider
{
  constructor(private readonly rt: Runtime) {}

  provideDocumentFormattingEdits(document: vscode.TextDocument): vscode.TextEdit[] {
    const original = document.getText();
    const formatted = this.rt.format(original, {
      ...readOptions(document),
      dialect: dialectOfLanguage(document.languageId),
      eol: eolOf(document),
    });
    if (formatted === original) {
      return [];
    }
    const whole = new vscode.Range(document.positionAt(0), document.positionAt(original.length));
    return [vscode.TextEdit.replace(whole, formatted)];
  }

  provideDocumentRangeFormattingEdits(
    document: vscode.TextDocument,
    range: vscode.Range,
  ): vscode.TextEdit[] {
    const lines = Array.from({ length: document.lineCount }, (_, i) => document.lineAt(i).text);
    const end = findEndLineIndex(lines);
    const first = range.start.line;
    // A selection ending at column 0 does not include that line.
    let last =
      range.end.character === 0 && range.end.line > first ? range.end.line - 1 : range.end.line;
    if (end !== -1) {
      if (first > end) {
        return []; // Entirely after END: not code.
      }
      last = Math.min(last, end);
    }

    const selected = lines.slice(first, last + 1);
    const formatted = this.rt.formatLines(selected, {
      ...readOptions(document),
      dialect: dialectOfLanguage(document.languageId),
    });
    if (formatted.length === selected.length && formatted.every((l, i) => l === selected[i])) {
      return [];
    }
    const target = new vscode.Range(first, 0, last, lines[last].length);
    return [vscode.TextEdit.replace(target, formatted.join(eolOf(document)))];
  }
}
