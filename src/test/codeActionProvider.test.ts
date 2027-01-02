import * as assert from 'assert';
import * as vscode from 'vscode';

import {
  CatalogCodeActionProvider,
  DISABLE_RULE_COMMAND,
  mergeSeverityOverride,
} from '../providers/codeActionProvider';
import { DIAGNOSTIC_RULES } from '../providers/diagnostics';
import { fakeDocument } from './fakeDocument';
import { rt } from './testRuntime';

/** An `ASM` diagnostic covers its whole line. */
function fakeAsmDiagnostic(line: number, lineLength: number): vscode.Diagnostic {
  const diagnostic = new vscode.Diagnostic(
    new vscode.Range(line, 0, line, lineLength),
    'message',
    vscode.DiagnosticSeverity.Error,
  );
  diagnostic.code = DIAGNOSTIC_RULES.Assembler;
  return diagnostic;
}

function fakeContext(diagnostics: vscode.Diagnostic[]): vscode.CodeActionContext {
  return { diagnostics, only: undefined, triggerKind: vscode.CodeActionTriggerKind.Invoke };
}

suite('CatalogCodeActionProvider', () => {
  test('offers no actions for a diagnostic without a known rule code', () => {
    const doc = fakeDocument('        FOOBAR  A,#1');
    const diagnostic = fakeAsmDiagnostic(0, 21);
    diagnostic.code = 'not-a-rule';
    const actions = new CatalogCodeActionProvider(rt).provideCodeActions(
      doc,
      diagnostic.range,
      fakeContext([diagnostic]),
    );
    assert.deepStrictEqual(actions, []);
  });

  test('the skip-this-line action adds a new trailing comment on a bare line', () => {
    const doc = fakeDocument('        FOOBAR  A,#1');
    const diagnostic = fakeAsmDiagnostic(0, 21);
    const actions = new CatalogCodeActionProvider(rt).provideCodeActions(
      doc,
      diagnostic.range,
      fakeContext([diagnostic]),
    );
    const skip = actions.find((a) => a.title.startsWith('Skip this line'));
    assert.ok(skip?.edit);
    const [edit] = skip.edit.get(doc.uri);
    assert.strictEqual(
      edit.newText,
      `        FOOBAR  A,#1 ; mcsasm-disable-line ${DIAGNOSTIC_RULES.Assembler}`,
    );
  });

  test('the skip-this-line action appends to an existing trailing comment', () => {
    const doc = fakeDocument('        FOOBAR  A,#1 ; keep this');
    const diagnostic = fakeAsmDiagnostic(0, 34);
    const [skip] = new CatalogCodeActionProvider(rt)
      .provideCodeActions(doc, diagnostic.range, fakeContext([diagnostic]))
      .filter((a) => a.title.startsWith('Skip this line'));
    const [edit] = skip.edit!.get(doc.uri);
    assert.strictEqual(
      edit.newText,
      `        FOOBAR  A,#1 ; keep this mcsasm-disable-line ${DIAGNOSTIC_RULES.Assembler}`,
    );
  });

  test('always offers a "disable for user" action targeting the shared command', () => {
    const doc = fakeDocument('        FOOBAR  A,#1');
    const diagnostic = fakeAsmDiagnostic(0, 21);
    const actions = new CatalogCodeActionProvider(rt).provideCodeActions(
      doc,
      diagnostic.range,
      fakeContext([diagnostic]),
    );
    const userAction = actions.find(
      (a) => a.command?.arguments?.[1] === vscode.ConfigurationTarget.Global,
    );
    assert.ok(userAction);
    assert.strictEqual(userAction.command!.command, DISABLE_RULE_COMMAND);
    assert.strictEqual(userAction.command!.arguments![0], DIAGNOSTIC_RULES.Assembler);
  });
});

suite('CatalogCodeActionProvider: did-you-mean suggestions', () => {
  test('offers close mnemonic names for a typo, closest first and preferred', () => {
    const doc = fakeDocument('        ALCALL  DELAY');
    const diagnostic = fakeAsmDiagnostic(0, 22);
    const actions = new CatalogCodeActionProvider(rt).provideCodeActions(
      doc,
      diagnostic.range,
      fakeContext([diagnostic]),
    );
    const suggestions = actions.filter((a) => a.title.startsWith("Change to '"));
    assert.deepStrictEqual(
      suggestions.map((a) => a.title),
      ["Change to 'ACALL'", "Change to 'LCALL'", "Change to 'CALL'"],
    );
    assert.strictEqual(suggestions[0].isPreferred, true);
    const [edit] = suggestions[0].edit!.get(doc.uri);
    assert.strictEqual(edit.newText, 'ACALL');
  });

  test('a lower-case typo gets a lower-case suggestion', () => {
    const doc = fakeDocument('        alcall  delay');
    const diagnostic = fakeAsmDiagnostic(0, 22);
    const [suggestion] = new CatalogCodeActionProvider(rt)
      .provideCodeActions(doc, diagnostic.range, fakeContext([diagnostic]))
      .filter((a) => a.title.startsWith("Change to '"));
    const [edit] = suggestion.edit!.get(doc.uri);
    assert.strictEqual(edit.newText, 'acall');
  });

  test('offers no suggestions when nothing known is close enough', () => {
    const doc = fakeDocument('        FOOBAR  A,#1');
    const diagnostic = fakeAsmDiagnostic(0, 21);
    const actions = new CatalogCodeActionProvider(rt).provideCodeActions(
      doc,
      diagnostic.range,
      fakeContext([diagnostic]),
    );
    assert.deepStrictEqual(
      actions.filter((a) => a.title.startsWith("Change to '")),
      [],
    );
  });

  test('a call to a user-defined macro is never offered a suggestion', () => {
    const doc = fakeDocument(['FOO MACRO', 'ENDM', '        FOO   1,2'].join('\n'));
    // Not a realistic ASM diagnostic (a macro call never actually fails
    // this way), but exercises the "is this a macro call" guard in
    // isolation - the guard must short-circuit before suggesting anything.
    const diagnostic = fakeAsmDiagnostic(2, 18);
    const actions = new CatalogCodeActionProvider(rt).provideCodeActions(
      doc,
      diagnostic.range,
      fakeContext([diagnostic]),
    );
    assert.deepStrictEqual(
      actions.filter((a) => a.title.startsWith("Change to '")),
      [],
    );
  });
});

suite('mergeSeverityOverride', () => {
  test('sets a code that is not already set', () => {
    assert.deepStrictEqual(mergeSeverityOverride({ DUP: 'off' }, 'ASM', 'off'), {
      DUP: 'off',
      ASM: 'off',
    });
  });

  test('is a no-op (same object reference) if already set to that value', () => {
    const current = { ASM: 'off' } as const;
    assert.strictEqual(mergeSeverityOverride(current, 'ASM', 'off'), current);
  });
});
