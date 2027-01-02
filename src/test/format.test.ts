import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

import { rt } from './testRuntime';

// The algorithm is tested in crates/mcs-fmt. These check the wiring: the
// option names the settings use, and dialect selection.

function readFixture(name: string): string {
  return fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'test', 'fixtures', name), 'utf8');
}

suite('formatting through the runtime', () => {
  test('defaults align mnemonic, operands and comment', () => {
    const input = 'LOOP1:  SETB    LED\n        LCALL   DELAY   ;go\n';
    const expected = 'LOOP1:  SETB    LED\n        LCALL   DELAY                   ;go\n';
    assert.strictEqual(rt.format(input), expected);
  });

  test('caseStyle upper knows WR0 only in a251', () => {
    const input = 'mov wr0,#1\n';
    assert.strictEqual(
      rt.format(input, { dialect: 'a251', caseStyle: 'upper' }),
      '        MOV     WR0,#1\n',
    );
    assert.ok(rt.format(input, { dialect: 'a51', caseStyle: 'upper' }).includes('wr0'));
  });

  test('formatLines formats a bare line array', () => {
    assert.deepStrictEqual(rt.formatLines(['MOV R1 , R2']), ['        MOV     R1,R2']);
  });

  test('out-of-range settings are clamped, not obeyed', () => {
    const line = rt.formatLines(['NOP'], { mnemonicColumn: 100_000 })[0];
    assert.strictEqual(line, ' '.repeat(200) + 'NOP');
  });

  test('the format-stress fixture matches its golden output', () => {
    assert.strictEqual(
      rt.format(readFixture('format-stress.input.a51')),
      readFixture('format-stress.expected.a51'),
    );
  });
});
