// The Machine panel: a page that draws the simulated chip (registers,
// port pins, a display, timers, the serial port, RAM) and follows the
// program while it runs. It lives in the MCS Live side bar and can
// also be opened as an editor tab.
import * as crypto from 'crypto';
import * as vscode from 'vscode';

import type { FromWebview, PanelStrings, ToWebview } from './protocol';
import type { PanelState } from './view';

export const MACHINE_VIEW_ID = 'mcsAsm.machine';
export const OPEN_MACHINE_COMMAND = 'mcsAsm.machine.open';
/** How often the machine is read while a page is visible. */
const REFRESH_MS = 120;
/** How long a reading may take before another is asked for. */
const READING_TIMEOUT_MS = 2000;

export function panelStrings(): PanelStrings {
  const t = vscode.l10n.t;
  return {
    idleTitle: t('Nothing is running yet'),
    idleBody: t(
      'Start debugging an assembly file, and its registers, port pins, timers, serial port and memory appear here. They keep updating while the program runs, and most values can be changed by clicking them.',
    ),
    start: t('Debug Current File'),
    running: t('Running'),
    paused: t('Paused'),
    changedLegend: t('Changed since the program last stopped'),
    editHint: t('click to change'),
    pinHint: t(
      'Click a pin to hold it low from outside, as a pressed button would. Click it again to release it.',
    ),
    pinHeld: t('held low from outside'),
    flagHint: t('click to flip'),
    parityHint: t('follows the accumulator'),
    uartPlaceholder: t('Text to send to the program'),
    uartEmpty: t('The program has not sent anything yet.'),
    uartTrimmed: t('Only the newest output is shown. All of it is in the Debug Console.'),
    send: t('Send'),
    stackEmpty: t('Empty'),
    commonCathode: t('Common cathode (1 lights a segment)'),
    activeLow: t('Lit by 0 (active low)'),
    numberFormat: t('Number format'),
    onPort: t('on'),
  };
}

/** The page. Scripts and styles load only from the extension's own
 * `dist`, and only the one script carrying the nonce runs. */
export function panelHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const asset = (name: string) =>
    webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', name)).toString();
  const nonce = crypto.randomBytes(16).toString('base64');
  // `<` cannot end the script early this way.
  const data = JSON.stringify(panelStrings()).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="${vscode.env.language}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${asset('panel.css')}">
<title>Machine</title>
</head>
<body>
<script nonce="${nonce}">const MCS_PANEL_STRINGS = ${data};</script>
<script nonce="${nonce}" src="${asset('panel.js')}"></script>
</body>
</html>`;
}

/** What a page needs from a debug session. */
export interface PanelSession {
  customRequest(command: string, args?: unknown): Thenable<unknown>;
}

/**
 * Carries out what a page asked for. Returns the message to show if the
 * debugger refused it (a value that does not fit, a name it cannot
 * change), and `undefined` otherwise.
 */
export async function handleMessage(
  message: FromWebview,
  session: PanelSession | undefined,
  start: () => void,
): Promise<string | undefined> {
  try {
    switch (message.type) {
      case 'start':
        start();
        break;
      case 'set':
        await session?.customRequest('setExpression', {
          expression: message.expression,
          value: message.value,
        });
        break;
      case 'ram':
        await session?.customRequest('mcsSetIdata', {
          address: message.address,
          value: message.value,
        });
        break;
      case 'uart':
        await session?.customRequest('mcsSendUart', { text: message.text });
        break;
      case 'ready':
        break;
    }
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

interface Page {
  webview: vscode.Webview;
  visible(): boolean;
}

export function activateMachinePanel(
  context: vscode.ExtensionContext,
  debugType: string,
  debugCommand: string,
): void {
  const pages = new Set<Page>();
  let timer: ReturnType<typeof setInterval> | undefined;
  /** When the reading in progress was asked for; 0 if none is. */
  let readingSince = 0;

  /** The panel as an editor tab, while there is one. */
  let tab: vscode.WebviewPanel | undefined;

  const session = (): vscode.DebugSession | undefined => {
    const active = vscode.debug.activeDebugSession;
    return active?.type === debugType ? active : undefined;
  };
  const send = (message: ToWebview, to: Iterable<Page> = pages): void => {
    for (const page of to) {
      if (page.visible()) {
        void page.webview.postMessage(message);
      }
    }
  };

  /** Reads the machine once and shows it on every visible page. */
  const refresh = async (): Promise<void> => {
    const active = session();
    if (!active) {
      send({ type: 'idle' });
      return;
    }
    // A slow reading is not queued behind itself, but one that never
    // answers does not stop the panel for good either.
    const asked = Date.now();
    if (asked - readingSince < READING_TIMEOUT_MS) {
      return;
    }
    readingSince = asked;
    try {
      const state = (await active.customRequest('mcsPanel')) as PanelState;
      // An answer that comes after its session ended is not shown.
      send(session() === active ? { type: 'state', state, session: active.id } : { type: 'idle' });
    } catch {
      // The session ended, or has not loaded a program yet.
      send({ type: 'idle' });
    } finally {
      if (readingSince === asked) {
        readingSince = 0;
      }
    }
  };

  /** Reads regularly while there is both a session and a page to show
   * it on, and not otherwise. */
  const schedule = (): void => {
    const wanted = session() !== undefined && [...pages].some((page) => page.visible());
    if (wanted && !timer) {
      timer = setInterval(() => void refresh(), REFRESH_MS);
    } else if (!wanted && timer) {
      clearInterval(timer);
      timer = undefined;
    }
    void refresh();
  };

  const attach = (page: Page, onDispose: vscode.Event<void>): void => {
    page.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist')],
    };
    page.webview.html = panelHtml(page.webview, context.extensionUri);
    pages.add(page);
    page.webview.onDidReceiveMessage(async (message: FromWebview) => {
      const problem = await handleMessage(
        message,
        session(),
        () => void vscode.commands.executeCommand(debugCommand),
      );
      if (problem) {
        send({ type: 'error', message: problem }, [page]);
      }
      schedule();
    });
    onDispose(() => {
      pages.delete(page);
      schedule();
    });
  };

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      MACHINE_VIEW_ID,
      {
        resolveWebviewView(view) {
          attach({ webview: view.webview, visible: () => view.visible }, view.onDidDispose);
          view.onDidChangeVisibility(schedule);
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.commands.registerCommand(OPEN_MACHINE_COMMAND, () => {
      if (tab) {
        tab.reveal(undefined, true);
        return;
      }
      const panel = vscode.window.createWebviewPanel(
        MACHINE_VIEW_ID,
        'Machine',
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        { retainContextWhenHidden: true },
      );
      tab = panel;
      panel.onDidDispose(() => (tab = undefined));
      attach({ webview: panel.webview, visible: () => panel.visible }, panel.onDidDispose);
      panel.onDidChangeViewState(schedule);
    }),
    vscode.debug.onDidChangeActiveDebugSession(schedule),
    vscode.debug.onDidTerminateDebugSession(schedule),
    { dispose: () => timer && clearInterval(timer) },
  );
}
