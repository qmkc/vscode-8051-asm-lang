import * as assert from 'assert';

import { describeRegister as describe } from '../language/registerDocs';
import { rt } from './testRuntime';

const describeRegister = (dialect: 'a51' | 'a251', token: string) =>
  describe(rt.catalog(dialect).registers, token);

suite('registerDocs: describeRegister', () => {
  test('classic fixed registers are recognized in both dialects', () => {
    assert.ok(describeRegister('a51', 'A'));
    assert.ok(describeRegister('a251', 'DPTR'));
  });

  test('R0-R7 are recognized in both dialects', () => {
    assert.ok(describeRegister('a51', 'R3'));
    assert.ok(describeRegister('a251', 'r3'));
  });

  test('R8-R15 are only recognized in a251', () => {
    assert.strictEqual(describeRegister('a51', 'R12'), undefined);
    assert.ok(describeRegister('a251', 'R12'));
  });

  test('R10/R11 are explicitly documented as aliases of B/ACC, not separate storage', () => {
    assert.ok(describeRegister('a251', 'R10')?.includes('`B`'));
    assert.ok(describeRegister('a251', 'R11')?.includes('`ACC`'));
  });

  test('WRj is only recognized in a251, and only even j <= 30', () => {
    assert.strictEqual(describeRegister('a51', 'WR4'), undefined);
    assert.ok(describeRegister('a251', 'WR4'));
    assert.strictEqual(describeRegister('a251', 'WR1'), undefined, 'odd j is not a legal WRj');
    assert.strictEqual(describeRegister('a251', 'WR32'), undefined, 'out of range');
  });

  test('DRk recognizes only the real register-file locations', () => {
    assert.ok(describeRegister('a251', 'DR0'));
    assert.strictEqual(describeRegister('a251', 'DR2'), undefined, 'not a multiple of 4');
    assert.strictEqual(describeRegister('a251', 'DR32'), undefined, 'locations 32-55 do not exist');
  });

  test('DR56/DR60 get their DPX/SPX-specific description', () => {
    assert.ok(describeRegister('a251', 'DR56')?.includes('DPX'));
    assert.ok(describeRegister('a251', 'DR60')?.includes('SPX'));
  });

  test('an unrelated word is not a register', () => {
    assert.strictEqual(describeRegister('a51', 'FOOBAR'), undefined);
  });
});
