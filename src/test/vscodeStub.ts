// Stands in for the `vscode` module when the tests run in plain Node
// (see scripts/test.js). Only what the tested code touches.

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  readonly start: Position;
  readonly end: Position;
  constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
    this.start = new Position(startLine, startCharacter);
    this.end = new Position(endLine, endCharacter);
  }
}

export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 };

export class Diagnostic {
  code: string | undefined;
  constructor(
    readonly range: Range,
    readonly message: string,
    public severity: number,
  ) {}
}

export const CodeActionKind = { QuickFix: 'quickfix' };
export const CodeActionTriggerKind = { Invoke: 1, Automatic: 2 };
export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 };

export class CodeAction {
  constructor(
    readonly title: string,
    readonly kind: string,
  ) {}
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly fsPath: string,
  ) {}
  static file(path: string): Uri {
    return new Uri('file', path);
  }
  static untitled(name: string): Uri {
    return new Uri('untitled', name);
  }
  toString(): string {
    return `${this.scheme}:${this.fsPath}`;
  }
}

export class WorkspaceEdit {
  private readonly edits = new Map<string, { range: Range; newText: string }[]>();
  replace(uri: Uri, range: Range, newText: string): void {
    const list = this.edits.get(uri.toString()) ?? [];
    list.push({ range, newText });
    this.edits.set(uri.toString(), list);
  }
  get(uri: Uri): { range: Range; newText: string }[] {
    return this.edits.get(uri.toString()) ?? [];
  }
}

export const l10n = {
  t: (message: string, ...args: unknown[]): string =>
    message.replace(/\{(\d+)\}/g, (_, index: string) => String(args[Number(index)])),
};

export const workspace = {
  workspaceFolders: undefined,
  textDocuments: [],
  getWorkspaceFolder: (): undefined => undefined,
  getConfiguration: () => ({
    get: <T>(_key: string, fallback?: T): T | undefined => fallback,
  }),
};
