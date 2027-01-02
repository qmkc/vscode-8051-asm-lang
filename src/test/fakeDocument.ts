import * as vscode from 'vscode';

/** Enough of a TextDocument for the providers under test. */
export function fakeDocument(
  text: string,
  languageId: 'a51' | 'a251' = 'a51',
  uri: vscode.Uri = vscode.Uri.file('/nonexistent/test.a51'),
): vscode.TextDocument {
  const lines = text.split('\n');
  return {
    uri,
    languageId,
    lineCount: lines.length,
    lineAt: (line: number) => ({ text: lines[line] }) as vscode.TextLine,
    getText: () => text,
  } as unknown as vscode.TextDocument;
}
