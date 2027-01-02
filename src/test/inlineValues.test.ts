import * as assert from 'assert';

import type { Label } from '@mcs-runtime/core';

import { inlineOperands } from '../debug/inlineValues';

const names = (line: string): string[] => inlineOperands(line).map((o) => o.expression);

suite('inline values', () => {
  test('registers, SFRs, direct addresses and bits are shown', () => {
    assert.deepStrictEqual(names('        MOV  A,R0'), ['A', 'R0']);
    assert.deepStrictEqual(names('LOOP:   MOV  30H,P1 ; copy'), ['30H', 'P1']);
    assert.deepStrictEqual(names('        SETB P1.0'), ['P1.0']);
    assert.deepStrictEqual(names('        ANL  C,/20H.3'), ['C', '20H.3']);
    assert.deepStrictEqual(names('        MOV  A,@R1'), ['A', 'R1']);
    assert.deepStrictEqual(names('        mov  wr0,wr2'), ['wr0', 'wr2']);
  });

  test('immediates, jump targets, names and expressions are not', () => {
    assert.deepStrictEqual(names('        MOV  A,#30H'), ['A']);
    assert.deepStrictEqual(names('        SJMP 30H'), []);
    assert.deepStrictEqual(names('        DJNZ R7,LOOP'), ['R7']);
    assert.deepStrictEqual(names('        CJNE A,#5,30H'), ['A']);
    assert.deepStrictEqual(names('        LCALL DELAY'), []);
    assert.deepStrictEqual(names('        MOV  A,COUNT+1'), ['A']);
    assert.deepStrictEqual(names('        MOVC A,@A+DPTR'), ['A']);
    assert.deepStrictEqual(names('COUNT   EQU  30H'), []);
    assert.deepStrictEqual(names('        ORG  30H'), []);
    assert.deepStrictEqual(names('        DB   1,2,3'), []);
    assert.deepStrictEqual(names('; MOV A,R0'), []);
    assert.deepStrictEqual(names(''), []);
  });

  test("the program's variables are shown; constants and code labels are not", () => {
    const symbols = new Map<string, Label>(
      (
        [
          { name: 'COUNT', address: 0x30, kind: 'data' },
          { name: 'FLAG', address: 0x01, kind: 'bit' },
          { name: 'BUF', address: 0x1000, kind: 'xdata' },
          { name: 'TEMP', address: 0x31, kind: 'number' },
          { name: 'BIG', address: 0x1234, kind: 'number' },
          { name: 'TABLE', address: 0x100, kind: 'code' },
        ] satisfies Label[]
      ).map((symbol) => [symbol.name, symbol]),
    );
    const of = (line: string): string[] => inlineOperands(line, symbols).map((o) => o.expression);
    assert.deepStrictEqual(of('        MOV  count,A'), ['count', 'A']);
    assert.deepStrictEqual(of('        SETB FLAG'), ['FLAG']);
    assert.deepStrictEqual(of('        MOV  A,COUNT.1'), ['A', 'COUNT.1']);
    // An EQU used as a direct address: the byte there.
    assert.deepStrictEqual(of('        INC  TEMP'), ['[TEMP]']);
    // In a bit instruction the same number would be a bit address.
    assert.deepStrictEqual(of('        SETB TEMP'), []);
    assert.deepStrictEqual(of('        MOV  C,TEMP'), ['C']);
    assert.deepStrictEqual(of('        DEC  TEMP'), ['[TEMP]']);
    assert.deepStrictEqual(of('        MOV  A,BIG'), ['A']);
    assert.deepStrictEqual(of('        MOV  A,#COUNT'), ['A']);
    assert.deepStrictEqual(of('        MOV  A,TABLE'), ['A']);
    assert.deepStrictEqual(of('        MOV  A,NOPE'), ['A']);
  });

  test('an operand named twice is shown once, at its own columns', () => {
    const [a] = inlineOperands('        ADD  A,A');
    assert.deepStrictEqual(inlineOperands('        ADD  A,A').length, 1);
    assert.deepStrictEqual([a!.start, a!.end], [13, 14]);
  });
});
