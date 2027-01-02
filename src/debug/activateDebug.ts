import * as path from 'path';
import * as vscode from 'vscode';
import type { Runtime } from '@mcs-runtime/core';

import { LANGUAGE_IDS } from '../dialect';
import { McsDebugSession, type DebugHost } from './debugSession';
import { OperandInlineValuesProvider } from './inlineValues';
import { activateLiveView } from './liveView';
import { activateMachinePanel } from '../panel/machinePanel';

const DEBUG_TYPE = 'mcsasm';
const CONFIG_NAME = 'Debug A51/A251 File';
export const DEBUG_COMMAND = 'mcsAsm.debug';

function launchConfigFor(document: vscode.TextDocument): vscode.DebugConfiguration {
  return {
    type: DEBUG_TYPE,
    name: CONFIG_NAME,
    request: 'launch',
    program: document.uri.fsPath,
    stopOnEntry: true,
  };
}

/** The assembly file being edited. When the focus is somewhere that is
 * not a text editor (the Machine panel in a tab), one that is visible. */
function activeAssemblyDocument(): vscode.TextDocument | undefined {
  const editors = [vscode.window.activeTextEditor, ...vscode.window.visibleTextEditors];
  return editors.find((editor) => editor && LANGUAGE_IDS.includes(editor.document.languageId))
    ?.document;
}

class ConfigurationProvider implements vscode.DebugConfigurationProvider {
  resolveDebugConfiguration(
    _folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
  ): vscode.DebugConfiguration | undefined {
    // F5 with no launch.json: debug the active file.
    if (!config.type && !config.request) {
      const document = activeAssemblyDocument();
      if (!document) {
        return undefined;
      }
      Object.assign(config, launchConfigFor(document));
    }
    if (!config.program) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('No "program" is set in the launch configuration.'),
      );
      return undefined;
    }
    return config;
  }
}

const host: DebugHost = {
  openDocumentText(filePath) {
    const wanted = path.normalize(filePath);
    return vscode.workspace.textDocuments
      .find((d) => d.uri.scheme === 'file' && path.normalize(d.uri.fsPath) === wanted)
      ?.getText();
  },
  workspaceRootOf(filePath) {
    return vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath))?.uri.fsPath;
  },
  showError(message) {
    void vscode.window.showErrorMessage(message);
  },
};

export function activateDebug(context: vscode.ExtensionContext, rt: Runtime): void {
  activateLiveView(context, DEBUG_TYPE);
  activateMachinePanel(context, DEBUG_TYPE, DEBUG_COMMAND);
  context.subscriptions.push(
    vscode.commands.registerCommand(DEBUG_COMMAND, () => {
      const document = activeAssemblyDocument();
      if (document) {
        void vscode.debug.startDebugging(
          vscode.workspace.getWorkspaceFolder(document.uri),
          launchConfigFor(document),
        );
      }
    }),
    vscode.languages.registerInlineValuesProvider(
      LANGUAGE_IDS,
      new OperandInlineValuesProvider(DEBUG_TYPE),
    ),
    vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, new ConfigurationProvider()),
    vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
      // Inline: the simulator is wasm in this process, no child needed.
      createDebugAdapterDescriptor: () =>
        new vscode.DebugAdapterInlineImplementation(new McsDebugSession(rt, host)),
    }),
  );
}
