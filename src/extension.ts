import * as vscode from 'vscode';

import { activateDebug } from './debug/activateDebug';
import { LANGUAGE_IDS } from './dialect';
import { FormattingProvider } from './formatting/formatter';
import {
  CatalogCodeActionProvider,
  disableDiagnosticRule,
  DISABLE_RULE_COMMAND,
} from './providers/codeActionProvider';
import { CatalogCompletionProvider } from './providers/completionProvider';
import { SymbolDefinitionProvider } from './providers/definitionProvider';
import { registerDiagnostics } from './providers/diagnostics';
import { SymbolDocumentSymbolProvider } from './providers/documentSymbolProvider';
import { BlockFoldingRangeProvider } from './providers/foldingProvider';
import { CatalogHoverProvider } from './providers/hoverProvider';
import { SymbolReferenceProvider } from './providers/referenceProvider';
import { SymbolRenameProvider } from './providers/renameProvider';
import { loadBundledRuntime } from './runtime';

export function activate(context: vscode.ExtensionContext): void {
  const rt = loadBundledRuntime();
  const formatting = new FormattingProvider(rt);
  const { languages } = vscode;

  activateDebug(context, rt);
  context.subscriptions.push(
    registerDiagnostics(rt),
    languages.registerDefinitionProvider(LANGUAGE_IDS, new SymbolDefinitionProvider(rt)),
    languages.registerReferenceProvider(LANGUAGE_IDS, new SymbolReferenceProvider(rt)),
    languages.registerRenameProvider(LANGUAGE_IDS, new SymbolRenameProvider(rt)),
    languages.registerDocumentSymbolProvider(LANGUAGE_IDS, new SymbolDocumentSymbolProvider(rt)),
    languages.registerFoldingRangeProvider(LANGUAGE_IDS, new BlockFoldingRangeProvider()),
    languages.registerDocumentFormattingEditProvider(LANGUAGE_IDS, formatting),
    languages.registerDocumentRangeFormattingEditProvider(LANGUAGE_IDS, formatting),
    languages.registerCompletionItemProvider(LANGUAGE_IDS, new CatalogCompletionProvider(rt)),
    languages.registerHoverProvider(LANGUAGE_IDS, new CatalogHoverProvider(rt)),
    languages.registerCodeActionsProvider(LANGUAGE_IDS, new CatalogCodeActionProvider(rt), {
      providedCodeActionKinds: CatalogCodeActionProvider.providedCodeActionKinds,
    }),
    vscode.commands.registerCommand(DISABLE_RULE_COMMAND, disableDiagnosticRule),
  );
}

export function deactivate(): void {}
