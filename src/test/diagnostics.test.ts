import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import { buildDiagnostics, DIAGNOSTIC_RULES } from '../providers/diagnostics';
import { fakeDocument } from './fakeDocument';
import { rt } from './testRuntime';

suite('diagnostics: real-assembler-backed ASM diagnostics', () => {
  test('an unknown mnemonic before END is flagged with the real error text', () => {
    const doc = fakeDocument(['        FOOBAR  A,#1', '        END'].join('\n'));
    const diagnostics = buildDiagnostics(rt, doc);
    assert.strictEqual(diagnostics.length, 1);
    assert.strictEqual(diagnostics[0].code, DIAGNOSTIC_RULES.Assembler);
    assert.ok(diagnostics[0].message.includes('FOOBAR'));
  });

  test('garbage text after a top-level END is never diagnosed', () => {
    const doc = fakeDocument(
      ['        MOV     A,#1', '        END', 'this is not assembly at all'].join('\n'),
    );
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });

  test('an unclosed IF/MACRO/REPT/WHILE block is reported by the real assembler', () => {
    const doc = fakeDocument(['IF COND', '  MOV A,#1'].join('\n'));
    const diagnostics = buildDiagnostics(rt, doc);
    assert.strictEqual(diagnostics.length, 1);
    assert.strictEqual(diagnostics[0].code, DIAGNOSTIC_RULES.Assembler);
    assert.ok(diagnostics[0].message.includes('IF'));
  });

  test('a listing control is accepted; $IF is still an error', () => {
    const ok = fakeDocument(['$NOMOD51', '        NOP', '        END'].join('\n'));
    assert.deepStrictEqual(buildDiagnostics(rt, ok), []);
    const bad = fakeDocument(['$IF (X)', '        NOP', '        END'].join('\n'));
    assert.deepStrictEqual(
      buildDiagnostics(rt, bad).map((d) => d.range.start.line),
      [0],
    );
  });

  test('an unresolvable $INCLUDE is reported on its line', () => {
    const doc = fakeDocument(['        NOP', '$INCLUDE (missing.inc)', '        END'].join('\n'));
    const diagnostics = buildDiagnostics(rt, doc);
    assert.strictEqual(diagnostics.length, 1);
    assert.strictEqual(diagnostics[0].range.start.line, 1);
    assert.ok(diagnostics[0].message.includes('missing.inc'));
  });

  test('an error inside an included file is reported on the $INCLUDE line', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcsasm-diag-'));
    try {
      fs.writeFileSync(path.join(dir, 'defs.inc'), 'LED EQU 90H\n        BOGUS\n');
      const doc = fakeDocument(
        ['        NOP', '$INCLUDE (defs.inc)', '        MOV A,LED', '        END'].join('\n'),
        'a51',
        vscode.Uri.file(path.join(dir, 'main.a51')),
      );
      const diagnostics = buildDiagnostics(rt, doc);
      assert.strictEqual(diagnostics.length, 1);
      assert.strictEqual(diagnostics[0].range.start.line, 1);
      assert.ok(diagnostics[0].message.startsWith('defs.inc:2: '));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an Area-III-exclusive mnemonic is legal in a251 but not a51', () => {
    const source = ['        EJMP    TARGET', 'TARGET: NOP', '        END'].join('\n');
    assert.deepStrictEqual(buildDiagnostics(rt, fakeDocument(source, 'a251')), []);
    const a51Diagnostics = buildDiagnostics(rt, fakeDocument(source, 'a51'));
    assert.strictEqual(a51Diagnostics.length, 1);
    assert.strictEqual(a51Diagnostics[0].code, DIAGNOSTIC_RULES.Assembler);
  });
});

suite('diagnostics: the DUP (duplicate-symbol) check', () => {
  test('a symbol defined twice before END is flagged on both definitions', () => {
    const doc = fakeDocument(['LOOP:   NOP', 'LOOP:   NOP', '        END'].join('\n'));
    const diagnostics = buildDiagnostics(rt, doc);
    assert.strictEqual(diagnostics.length, 2);
    assert.ok(diagnostics.every((d) => d.code === DIAGNOSTIC_RULES.DuplicateSymbol));
  });

  test('the same name in the branches of an IF is not a duplicate', () => {
    const doc = fakeDocument(
      [
        'DEBUG   EQU 1',
        '        IF DEBUG',
        'DELAY   EQU 10',
        '        ELSE',
        'DELAY   EQU 100',
        '        ENDIF',
        '        MOV A,#DELAY',
      ].join('\n'),
    );
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });

  test('a second definition of a symbol that only appears after END is not a duplicate', () => {
    const doc = fakeDocument(['LOOP:   NOP', '        END', 'LOOP:   NOP'].join('\n'));
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });

  test('a repeated label is reported once per line, and still reported with DUP off', () => {
    const doc = fakeDocument(['LOOP:   NOP', 'LOOP:   NOP', '        END'].join('\n'));
    const lines = buildDiagnostics(rt, doc).map((d) => d.range.start.line);
    assert.deepStrictEqual(lines.sort(), [0, 1]);
    const withoutDup = buildDiagnostics(rt, doc, { enabled: true, severity: { DUP: 'off' } });
    assert.deepStrictEqual(
      withoutDup.map((d) => [d.code, d.range.start.line]),
      [[DIAGNOSTIC_RULES.Assembler, 1]],
    );
  });

  test('the same LOCAL label in two macros is not a duplicate', () => {
    const doc = fakeDocument(
      ['M MACRO', 'LOCAL L', 'L: NOP', 'ENDM', 'K MACRO', 'LOCAL L', 'L: NOP', 'ENDM', ' END'].join(
        '\n',
      ),
    );
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });

  test('SET (reassignable) is never flagged, unlike EQU', () => {
    const doc = fakeDocument(['N       SET     1', 'N       SET     2', '        END'].join('\n'));
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });
});

suite('diagnostics: the mcsAsm.diagnostics.enable/severity options', () => {
  test('enabled: false suppresses every diagnostic', () => {
    const doc = fakeDocument('        FOOBAR  A,#1');
    const diagnostics = buildDiagnostics(rt, doc, { enabled: false, severity: {} });
    assert.deepStrictEqual(diagnostics, []);
  });

  test('a rule set to "off" is never reported', () => {
    const doc = fakeDocument('        FOOBAR  A,#1');
    const diagnostics = buildDiagnostics(rt, doc, {
      enabled: true,
      severity: { [DIAGNOSTIC_RULES.Assembler]: 'off' },
    });
    assert.deepStrictEqual(diagnostics, []);
  });

  test('a rule can have its severity overridden to error', () => {
    const doc = fakeDocument('        FOOBAR  A,#1');
    const diagnostics = buildDiagnostics(rt, doc, {
      enabled: true,
      severity: { [DIAGNOSTIC_RULES.Assembler]: 'error' },
    });
    assert.strictEqual(diagnostics.length, 1);
    assert.strictEqual(diagnostics[0].severity, vscode.DiagnosticSeverity.Error);
  });
});

suite('diagnostics: mcsasm-disable-line / mcsasm-disable-next-line comments', () => {
  test('mcsasm-disable-line suppresses every diagnostic on that line', () => {
    const doc = fakeDocument('        FOOBAR  A,#1 ; mcsasm-disable-line');
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });

  test('mcsasm-disable-next-line suppresses every diagnostic on the following line', () => {
    const doc = fakeDocument(
      ['        ; mcsasm-disable-next-line', '        FOOBAR  A,#1'].join('\n'),
    );
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });

  test('naming a rule code only suppresses that rule', () => {
    const doc = fakeDocument(
      `        FOOBAR  A,#1 ; mcsasm-disable-line ${DIAGNOSTIC_RULES.DuplicateSymbol}`,
    );
    const diagnostics = buildDiagnostics(rt, doc);
    assert.strictEqual(diagnostics.length, 1);
    assert.strictEqual(diagnostics[0].code, DIAGNOSTIC_RULES.Assembler);
  });

  test('rule codes in a disable comment are matched case-insensitively', () => {
    const doc = fakeDocument(
      `        FOOBAR  A,#1 ; mcsasm-disable-line ${DIAGNOSTIC_RULES.Assembler.toLowerCase()}`,
    );
    assert.deepStrictEqual(buildDiagnostics(rt, doc), []);
  });
});
