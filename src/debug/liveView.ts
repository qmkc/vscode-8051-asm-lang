import * as vscode from 'vscode';

import {
  formatValue,
  hasPins,
  liveChildren,
  liveRoots,
  NUMBER_FORMATS,
  type LiveNode,
  type NumberFormat,
  type Request,
} from './liveModel';

const VIEW_ID = 'mcsAsm.live';
const WATCHES_KEY = 'mcsAsm.live.watches';
export const ADD_WATCH_COMMAND = 'mcsAsm.live.addWatch';
export const REMOVE_WATCH_COMMAND = 'mcsAsm.live.removeWatch';
export const EDIT_COMMAND = 'mcsAsm.live.edit';
export const FORMAT_COMMAND = 'mcsAsm.live.setFormat';
export const SEND_UART_COMMAND = 'mcsAsm.live.sendUart';
export const TOGGLE_PIN_COMMAND = 'mcsAsm.live.togglePin';
const FORMAT_KEY = 'mcsAsm.live.format';
/** How often the view is read again while a session exists. */
const REFRESH_MS = 250;

class LiveProvider implements vscode.TreeDataProvider<LiveNode> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;

  constructor(
    private readonly debugType: string,
    private readonly state: vscode.Memento,
  ) {}

  get watches(): string[] {
    return this.state.get<string[]>(WATCHES_KEY, []);
  }

  get format(): NumberFormat {
    return this.state.get<NumberFormat>(FORMAT_KEY, 'hex');
  }

  async setFormat(format: NumberFormat): Promise<void> {
    await this.state.update(FORMAT_KEY, format);
    this.refresh();
  }

  async setWatches(watches: string[]): Promise<void> {
    await this.state.update(WATCHES_KEY, watches);
    this.refresh();
  }

  refresh(): void {
    this.changed.fire();
  }

  session(): vscode.DebugSession | undefined {
    const session = vscode.debug.activeDebugSession;
    return session?.type === this.debugType ? session : undefined;
  }

  async getChildren(node?: LiveNode): Promise<LiveNode[]> {
    const session = this.session();
    if (!session) {
      return [];
    }
    const request: Request = (command, args) => session.customRequest(command, args);
    try {
      return node ? await liveChildren(request, node, this.watches) : await liveRoots(request);
    } catch {
      // The session ended between the check and the request.
      return [];
    }
  }

  getTreeItem(node: LiveNode): vscode.TreeItem {
    const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState;
    switch (node.kind) {
      case 'watches': {
        const item = new vscode.TreeItem('Watch', Expanded);
        item.id = 'watches';
        item.contextValue = 'mcsLiveWatches';
        return item;
      }
      case 'scope': {
        const item = new vscode.TreeItem(node.name, node.reference === 1 ? Expanded : Collapsed);
        item.id = `scope:${node.name}`;
        return item;
      }
      case 'watch': {
        const item = new vscode.TreeItem(node.expression, None);
        item.id = `watch:${node.expression}`;
        item.description = node.failed ? node.value : formatValue(node.value, this.format);
        item.contextValue = 'mcsLiveWatch';
        if (node.failed) {
          item.iconPath = new vscode.ThemeIcon('warning');
        }
        return item;
      }
      case 'variable': {
        const item = new vscode.TreeItem(node.name, hasPins(node) ? Collapsed : None);
        item.id = `variable:${node.scope}:${node.name}`;
        item.description = formatValue(node.value, this.format);
        item.contextValue = 'mcsLiveVariable';
        return item;
      }
      case 'pin': {
        const item = new vscode.TreeItem(node.name, None);
        item.id = `pin:${node.name}`;
        item.description = node.high ? '1' : '0  (pulled low)';
        item.iconPath = new vscode.ThemeIcon(
          node.high ? 'circle-large-outline' : 'circle-large-filled',
        );
        item.tooltip = vscode.l10n.t('Click to pull this pin low or release it');
        item.command = { command: TOGGLE_PIN_COMMAND, title: 'Toggle Pin', arguments: [node] };
        return item;
      }
    }
  }
}

/**
 * The Live view, with its own activity bar icon: registers, ports and
 * watch expressions that keep updating while the program runs.
 */
export function activateLiveView(context: vscode.ExtensionContext, debugType: string): void {
  const provider = new LiveProvider(debugType, context.workspaceState);
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: provider });

  let timer: ReturnType<typeof setInterval> | undefined;
  const poll = () => {
    const wanted = view.visible && provider.session() !== undefined;
    if (wanted && !timer) {
      timer = setInterval(() => provider.refresh(), REFRESH_MS);
    } else if (!wanted && timer) {
      clearInterval(timer);
      timer = undefined;
    }
    provider.refresh();
  };

  context.subscriptions.push(
    view,
    view.onDidChangeVisibility(poll),
    vscode.debug.onDidChangeActiveDebugSession(poll),
    vscode.debug.onDidTerminateDebugSession(poll),
    { dispose: () => timer && clearInterval(timer) },
    vscode.commands.registerCommand(ADD_WATCH_COMMAND, async () => {
      const expression = await vscode.window.showInputBox({
        prompt: vscode.l10n.t('A register, SFR, label or memory address to watch'),
        placeHolder: 'ACC, P1, 30H, LOOP',
      });
      const text = expression?.trim();
      if (text && !provider.watches.includes(text)) {
        await provider.setWatches([...provider.watches, text]);
      }
    }),
    vscode.commands.registerCommand(EDIT_COMMAND, async (node?: LiveNode) => {
      const session = provider.session();
      if (!session || (node?.kind !== 'watch' && node?.kind !== 'variable')) {
        return;
      }
      const target = node.kind === 'watch' ? node.expression : node.name;
      const value = await vscode.window.showInputBox({
        prompt: vscode.l10n.t(
          'New value of {0}: a number (0x1F, 1FH, 0b1010, 31) or an expression (~R1, A | 0x80)',
          target,
        ),
        // Without the note a value such as PSW's carries.
        value: formatValue(node.value, provider.format).split(' ')[0],
      });
      if (value === undefined || value.trim() === '') {
        return;
      }
      try {
        await session.customRequest('setExpression', { expression: target, value });
      } catch (error) {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      }
      provider.refresh();
    }),
    vscode.commands.registerCommand(FORMAT_COMMAND, async () => {
      const labels: Record<NumberFormat, string> = {
        hex: 'Hexadecimal (0x1f)',
        binary: 'Binary (0b0001_1111)',
        decimal: 'Decimal (31)',
      };
      const picked = await vscode.window.showQuickPick(
        NUMBER_FORMATS.map((format) => ({ label: labels[format], format })),
        { placeHolder: vscode.l10n.t('Number format of the MCS Live view') },
      );
      if (picked) {
        await provider.setFormat(picked.format);
      }
    }),
    vscode.commands.registerCommand(SEND_UART_COMMAND, async () => {
      const session = provider.session();
      if (!session) {
        return;
      }
      const text = await vscode.window.showInputBox({
        prompt: vscode.l10n.t("Text to send to the program's serial port"),
      });
      if (text) {
        await session.customRequest('mcsSendUart', { text });
      }
    }),
    vscode.commands.registerCommand(TOGGLE_PIN_COMMAND, async (node?: LiveNode) => {
      const session = provider.session();
      if (!session || node?.kind !== 'pin') {
        return;
      }
      try {
        await session.customRequest('setExpression', {
          expression: node.name,
          value: node.high ? '0' : '1',
        });
      } catch (error) {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      }
      provider.refresh();
    }),
    vscode.commands.registerCommand(REMOVE_WATCH_COMMAND, async (node?: LiveNode) => {
      if (node?.kind === 'watch') {
        await provider.setWatches(provider.watches.filter((w) => w !== node.expression));
      }
    }),
  );
}
