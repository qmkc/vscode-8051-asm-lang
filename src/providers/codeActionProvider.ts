import * as vscode from 'vscode';

import { stripComment, suggestSimilar, type Runtime } from '@mcs-runtime/core';

import { dialectOfLanguage } from '../dialect';
import { DIAGNOSTIC_RULES, RULE_SLUGS, SeverityOverride } from './diagnostics';
import { analyzeDocument, toRange } from './document';

const RULE_CODES: ReadonlySet<string> = new Set(Object.values(DIAGNOSTIC_RULES));

export const DISABLE_RULE_COMMAND = 'mcsAsm.disableDiagnosticRule';

/** Appends a `mcsasm-disable-line <code>` directive to `lineText`'s trailing comment, adding a `;` first if the line has no comment yet. */
function appendDisableLineDirective(lineText: string, code: string): string {
  if (stripComment(lineText).length === lineText.length) {
    return `${lineText.replace(/\s+$/, '')} ; mcsasm-disable-line ${code}`;
  }
  return `${lineText} mcsasm-disable-line ${code}`;
}

/** Keeps an all-lowercase token's replacement lowercase too; anything else gets the canonical upper-case spelling. */
function matchCase(original: string, replacement: string): string {
  return original === original.toLowerCase() ? replacement.toLowerCase() : replacement;
}

/** The line's mnemonic and the known words close to it, unless the
 * mnemonic is valid (the error is about something else on the line) or
 * calls a macro defined in the document. */
function unknownMnemonicSuggestions(
  rt: Runtime,
  document: vscode.TextDocument,
  line: number,
): { range: vscode.Range; suggestions: string[] } | undefined {
  const analysis = analyzeDocument(rt, document);
  const at = analysis.mnemonicAt(line);
  if (!at) {
    return undefined;
  }
  const { mnemonics, directives } = rt.catalog(dialectOfLanguage(document.languageId));
  const known = [...mnemonics, ...directives];
  const upper = at.token.toUpperCase();
  if (known.includes(upper) || analysis.symbols.get(upper)?.some((d) => d.kind === 'macro')) {
    return undefined;
  }
  return { range: toRange(at), suggestions: suggestSimilar(at.token, known) };
}

export class CatalogCodeActionProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  constructor(private readonly rt: Runtime) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    for (const diagnostic of context.diagnostics) {
      const code = diagnostic.code;
      if (typeof code !== 'string' || !RULE_CODES.has(code)) {
        continue;
      }

      if (code === DIAGNOSTIC_RULES.Assembler) {
        const found = unknownMnemonicSuggestions(this.rt, document, diagnostic.range.start.line);
        if (found) {
          actions.push(
            ...this.suggestionActions(document, diagnostic, found.range, found.suggestions),
          );
        }
      }

      actions.push(this.skipLineAction(document, diagnostic, code));
      actions.push(this.disableRuleAction(diagnostic, code, vscode.ConfigurationTarget.Global));
      if (vscode.workspace.workspaceFolders?.length) {
        actions.push(
          this.disableRuleAction(diagnostic, code, vscode.ConfigurationTarget.Workspace),
        );
      }
    }

    return actions;
  }

  private suggestionActions(
    document: vscode.TextDocument,
    diagnostic: vscode.Diagnostic,
    tokenRange: vscode.Range,
    suggestions: string[],
  ): vscode.CodeAction[] {
    const token = document.getText(tokenRange);
    return suggestions.map((suggestion, i) => {
      const replacement = matchCase(token, suggestion);
      const action = new vscode.CodeAction(
        vscode.l10n.t("Change to '{0}'", replacement),
        vscode.CodeActionKind.QuickFix,
      );
      action.diagnostics = [diagnostic];
      action.isPreferred = i === 0;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, tokenRange, replacement);
      action.edit = edit;
      return action;
    });
  }

  private skipLineAction(
    document: vscode.TextDocument,
    diagnostic: vscode.Diagnostic,
    code: string,
  ): vscode.CodeAction {
    const action = new vscode.CodeAction(
      vscode.l10n.t('Skip this line ({0})', this.label(code)),
      vscode.CodeActionKind.QuickFix,
    );
    action.diagnostics = [diagnostic];
    const line = diagnostic.range.start.line;
    const lineText = document.lineAt(line).text;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(line, 0, line, lineText.length),
      appendDisableLineDirective(lineText, code),
    );
    action.edit = edit;
    return action;
  }

  private disableRuleAction(
    diagnostic: vscode.Diagnostic,
    code: string,
    target: vscode.ConfigurationTarget.Global | vscode.ConfigurationTarget.Workspace,
  ): vscode.CodeAction {
    const title =
      target === vscode.ConfigurationTarget.Workspace
        ? vscode.l10n.t('Disable this rule for this workspace ({0})', this.label(code))
        : vscode.l10n.t('Disable this rule ({0})', this.label(code));
    const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
    action.diagnostics = [diagnostic];
    action.command = {
      command: DISABLE_RULE_COMMAND,
      title,
      arguments: [code, target],
    };
    return action;
  }

  private label(code: string): string {
    return `${RULE_SLUGS[code]} (${code})`;
  }
}

/** Sets `code` to `value` in a `severity` map, or returns the same object if it's already set that way. */
export function mergeSeverityOverride(
  current: Readonly<Record<string, SeverityOverride>>,
  code: string,
  value: SeverityOverride,
): Record<string, SeverityOverride> {
  return current[code] === value ? current : { ...current, [code]: value };
}

/** Sets `code` to `off` in `mcsAsm.diagnostics.severity` at `target`, merging with whatever is already set there (not clobbering the other scope's value). */
export async function disableDiagnosticRule(
  code: string,
  target: vscode.ConfigurationTarget,
): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('mcsAsm');
  const inspected = cfg.inspect<Record<string, SeverityOverride>>('diagnostics.severity');
  const current =
    (target === vscode.ConfigurationTarget.Workspace
      ? inspected?.workspaceValue
      : inspected?.globalValue) ?? {};
  const next = mergeSeverityOverride(current, code, 'off');
  if (next !== current) {
    await cfg.update('diagnostics.severity', next, target);
  }
}
