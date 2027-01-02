import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { PanelState } from '../panel/view';

// Only inside a real VS Code (`pnpm run test:integration`): the stand-in
// for `vscode` that the plain Node run uses has no windows or debugger.
const realEditor = 'extensions' in vscode;

suite('machine panel in the editor', () => {
  let dir = '';

  teardown(async () => {
    if (!realEditor) {
      return;
    }
    await vscode.debug.stopDebugging();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('the panel opens in a tab and a debug session feeds it', async function () {
    if (!realEditor) {
      // Plain Node's `skip` returns, where mocha's throws.
      this.skip();
      return;
    }
    this.timeout(30_000);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsasm-panel-'));
    const file = path.join(dir, 'main.a51');
    fs.writeFileSync(file, '        MOV P1,#0A5H\n        MOV 30H,#7\nE:      SJMP E\n');
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));

    await vscode.commands.executeCommand('mcsAsm.machine.open');
    // The tab list follows the window a moment later.
    const machineTab = () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .some((tab) => tab.label === 'Machine' && tab.input instanceof vscode.TabInputWebview);
    for (let tries = 0; tries < 50 && !machineTab(); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(machineTab(), 'no Machine tab');

    const stopped = new Promise<void>((resolve) => {
      const tracker = vscode.debug.registerDebugAdapterTrackerFactory('mcsasm', {
        createDebugAdapterTracker: () => ({
          onDidSendMessage(message: { type: string; event?: string }) {
            if (message.type === 'event' && message.event === 'stopped') {
              tracker.dispose();
              resolve();
            }
          },
        }),
      });
    });
    assert.ok(
      await vscode.debug.startDebugging(undefined, {
        type: 'mcsasm',
        name: 'panel test',
        request: 'launch',
        program: file,
        stopOnEntry: true,
      }),
    );
    await stopped;
    const session = vscode.debug.activeDebugSession;
    assert.ok(session);
    await session.customRequest('setExpression', { expression: 'P1', value: '0xA5' });
    await session.customRequest('setExpression', { expression: 'P1.IN.0', value: '0' });
    await session.customRequest('mcsSetIdata', { address: 0x90, value: '0x5A' });
    const state = (await session.customRequest('mcsPanel')) as PanelState;
    assert.strictEqual(state.running, false);
    assert.strictEqual(state.pins[1], 0xa4);
    assert.strictEqual(state.idata[0x90], 0x5a);
  });
});
