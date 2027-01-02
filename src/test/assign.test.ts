import * as assert from 'assert';

import { assign, parseAssignment, show } from '../debug/assign';
import { evaluateNumber, parseValue } from '../debug/expression';
import { formatValue } from '../debug/liveModel';
import { rt } from './testRuntime';

function machine() {
  const sim = rt.createSimulator('classic');
  sim.load(rt.assemble('        SJMP $\n'));
  return sim;
}

suite('changing values from the debugger', () => {
  test("numbers are read in the assembler's and the debugger's notations", () => {
    assert.strictEqual(parseValue('0x1F'), 31);
    assert.strictEqual(parseValue('1fh'), 31);
    assert.strictEqual(parseValue('0b0001_1111'), 31);
    assert.strictEqual(parseValue('11111B'), 31);
    assert.strictEqual(parseValue(' 31 '), 31);
    assert.strictEqual(parseValue('FFH'), undefined);
    assert.strictEqual(parseValue('x'), undefined);
  });

  test('registers, RAM, SFRs and bits can be set', () => {
    const sim = machine();
    assert.strictEqual(assign(sim, [], 'A', '0x55'), '0x55');
    assert.strictEqual(sim.snapshot().acc, 0x55);
    assert.strictEqual(assign(sim, [], 'R3', '7'), '0x07');
    assert.strictEqual(sim.snapshot().idata[3], 7);
    assert.strictEqual(assign(sim, [], '30H', '0b1010'), '0x0a');
    assert.strictEqual(sim.snapshot().idata[0x30], 0x0a);
    assert.strictEqual(assign(sim, [], '30H.0', '1'), '1');
    assert.strictEqual(sim.snapshot().idata[0x30], 0x0b);
    assert.strictEqual(assign(sim, [], 'P1.7', '0'), '0');
    assert.strictEqual(assign(sim, [], 'P1', '0xF0'), '0xf0');
    assert.strictEqual(assign(sim, [], 'DPTR', '1234H'), '0x1234');
    assert.strictEqual(assign(sim, [], 'C', '1'), '1');
    assert.strictEqual(sim.snapshot().psw & 0x80, 0x80);
  });

  test('a register of another bank is written where that bank is', () => {
    const sim = machine();
    assign(sim, [], 'PSW', '0x08');
    assign(sim, [], 'R0', '0x99');
    assert.strictEqual(sim.snapshot().idata[8], 0x99);
  });

  test('a level applied to a port from outside shows on its pins', () => {
    const sim = machine();
    assert.strictEqual(assign(sim, [], 'P1.IN', '0xFE'), '0xfe');
    const snapshot = sim.snapshot();
    assert.strictEqual(snapshot.pins[1], 0xfe);
    assert.strictEqual(snapshot.sfr[0x90 - 0x80], 0xff, 'the latch is untouched');
  });

  test('what cannot be changed says so', () => {
    const sim = machine();
    assert.throws(() => assign(sim, [], 'A', '256'), /does not fit/);
    assert.throws(() => assign(sim, [], 'P1.0', '2'), /does not fit/);
    assert.throws(() => assign(sim, [], 'A', 'abc'), /Not a number or a name: abc/);
    assert.throws(() => assign(sim, [], 'P1.PIN', '0'), /Cannot change/);
    assert.throws(() => assign(sim, [], 'NOPE', '0'), /Cannot change NOPE/);
  });

  test('the new value may be an expression over the machine', () => {
    const sim = machine();
    const run = (line: string): string => {
      const { target, expression } = parseAssignment(line)!;
      return assign(sim, [], target, expression);
    };
    assert.strictEqual(run('R1 = 0x10'), '0x10');
    assert.strictEqual(run('R1 ^= 0b1'), '0x11');
    assert.strictEqual(run('R1 ^= 10'), '0x1b');
    assert.strictEqual(run('R1 |= 1'), '0x1b');
    assert.strictEqual(run('R1 |= 4'), '0x1f');
    assert.strictEqual(run('R1 &= 0x0F'), '0x0f');
    assert.strictEqual(run('R1 = ~R1'), '0xf0');
    assert.strictEqual(run('R1 >>= 4'), '0x0f');
    assert.strictEqual(run('R1 <<= 2'), '0x3c');
    assert.strictEqual(run('R1 += 1'), '0x3d');
    assert.strictEqual(run('R1 -= 0x3e'), '0xff');
    assert.strictEqual(run('A = R1 & 0x0F | 0x30'), '0x3f');
    assert.strictEqual(run('30H = (A + 1) * 2'), '0x80');
    assert.strictEqual(run('R2 = [30H] >> 7'), '0x01');
    assert.strictEqual(run('30H |= 0x0F'), '0x8f');
    assert.strictEqual(run('30H.7 ^= 1'), '0');
    assert.strictEqual(run('P1.0 = ~P1.0 & 1'), '0');
    assert.strictEqual(run('P1.IN &= ~(1 << 3)'), '0xf7');
    assert.throws(() => run('R1 = R1 + 0x100'), /does not fit/);
    assert.throws(() => run('R1 = 1 / 0'), /Division by zero/);
    assert.throws(() => run('R1 = (1'), /'\)' is missing/);
    assert.throws(() => run('R1 = NOPE + 1'), /Not a number or a name: NOPE/);
    assert.strictEqual(parseAssignment('R1'), undefined);
    assert.strictEqual(parseAssignment('= 1'), undefined);
  });

  test("the program's own symbols can be read and changed", () => {
    const sim = rt.createSimulator('classic');
    const program = rt.assemble(
      [
        'LIMIT   EQU 40H',
        'COUNT   DATA 30H',
        'HIGHRAM IDATA 90H',
        'BUF     XDATA 1000H',
        'FLAG    BIT 20H.1',
        '        DSEG AT 50H',
        'VAR:    DS 1',
        '        CSEG',
        'MAIN:   SJMP MAIN',
      ].join('\n'),
    );
    sim.load(program);
    const { labels } = program;
    const run = (line: string): string => {
      const { target, expression } = parseAssignment(line)!;
      return assign(sim, labels, target, expression);
    };
    assert.strictEqual(run('COUNT = 5'), '0x05');
    assert.strictEqual(sim.snapshot().idata[0x30], 5);
    assert.strictEqual(run('count += 1'), '0x06');
    assert.strictEqual(run('COUNT.7 = 1'), '1');
    assert.strictEqual(run('VAR = COUNT & 0x0F'), '0x06');
    assert.strictEqual(sim.snapshot().idata[0x50], 6);
    assert.strictEqual(run('HIGHRAM = 0x77'), '0x77');
    assert.strictEqual(sim.snapshot().idata[0x90], 0x77, 'internal RAM, not the SFR at 90H');
    assert.strictEqual(sim.snapshot().sfr[0x10], 0xff);
    assert.strictEqual(run('BUF = 0xAB'), '0xab');
    assert.strictEqual(sim.readXdata(0x1000, 1)[0], 0xab);
    assert.strictEqual(run('FLAG = 1'), '1');
    assert.strictEqual(sim.snapshot().idata[0x20], 0x02);
    assert.strictEqual(run('FLAG ^= 1'), '0');
    // An EQU is a number; its address is reached through brackets.
    assert.strictEqual(show(sim, labels, 'LIMIT'), '0x0040');
    assert.throws(() => run('LIMIT = 1'), /is a number \(EQU\).*\[LIMIT\]/);
    assert.strictEqual(run('[LIMIT] = 9'), '0x09');
    assert.strictEqual(sim.snapshot().idata[0x40], 9);
    assert.strictEqual(run('[LIMIT+1] = [LIMIT] + 1'), '0x0a');
    assert.strictEqual(sim.snapshot().idata[0x41], 10);
    // `[R0]` is where `@R0` points.
    run('R0 = 0x30');
    assert.strictEqual(show(sim, labels, '[R0]'), '0x86');
    assert.throws(() => run('MAIN = 1'), /Cannot change MAIN/);
  });

  test('operators bind as in C', () => {
    const none = () => undefined;
    assert.strictEqual(evaluateNumber('1 | 2 ^ 3 & 4', none), 3);
    assert.strictEqual(evaluateNumber('1 + 2 * 3 << 1', none), 14);
    assert.strictEqual(evaluateNumber('-(2 + 3) % 3', none), -2);
    assert.strictEqual(evaluateNumber('~0 & 0FFH', none), 255);
    assert.throws(() => evaluateNumber('1 +', none), /value is missing/);
    assert.throws(() => evaluateNumber('1 $ 2', none), /Unexpected/);
  });

  test('a value is shown in hex, binary or decimal', () => {
    assert.strictEqual(formatValue('0x1f', 'hex'), '0x1f');
    assert.strictEqual(formatValue('0x1f', 'binary'), '0b0001_1111');
    assert.strictEqual(formatValue('0x1f', 'decimal'), '31');
    assert.strictEqual(formatValue('0x1234', 'binary'), '0b0001_0010_0011_0100');
    assert.strictEqual(formatValue('0x80 (CY)', 'binary'), '0b1000_0000 (CY)');
    assert.strictEqual(formatValue('1', 'binary'), '1');
    assert.strictEqual(formatValue('?', 'decimal'), '?');
  });
  test('comparisons are for conditions, not assignments', () => {
    assert.strictEqual(parseAssignment('R0 == 5'), undefined);
    assert.strictEqual(parseAssignment('R0 != 5'), undefined);
    assert.strictEqual(parseAssignment('R0 <= 5'), undefined);
    assert.strictEqual(parseAssignment('R0 >= 5'), undefined);
    assert.deepStrictEqual(parseAssignment('R0 <<= 1'), { target: 'R0', expression: 'R0 << (1)' });
    assert.deepStrictEqual(parseAssignment('R0 >>= 1'), { target: 'R0', expression: 'R0 >> (1)' });
    const names: Record<string, number> = { A: 5, B: 0 };
    const value = (text: string) => evaluateNumber(text, (name) => names[name]);
    assert.strictEqual(value('A == 5'), 1);
    assert.strictEqual(value('A != 5 || !B'), 1);
    assert.strictEqual(value('A > 5 && A < 9'), 0);
    assert.strictEqual(value('A >= 5 && A <= 5'), 1);
    assert.strictEqual(value('A & 4 == 4'), 5 & 1, "C's precedence: == binds tighter than &");
    assert.strictEqual(value('1 << 2 < 5'), 1);
  });

  test('one pin of the level applied to a port can be set', () => {
    const sim = machine();
    assert.strictEqual(assign(sim, [], 'P1.IN.3', '0'), '0');
    assert.strictEqual(sim.snapshot().portInputs[1], 0xf7);
    assert.strictEqual(show(sim, [], 'P1.PIN.3'), '0');
    assert.strictEqual(show(sim, [], 'P1.PIN.2'), '1');
    assert.strictEqual(assign(sim, [], 'P1.IN.3', '1'), '1');
    assert.strictEqual(sim.snapshot().portInputs[1], 0xff);
    assert.throws(() => assign(sim, [], 'P1.IN.3', '2'), /does not fit/);
  });

  test('the program counter can be moved; MCS-251 registers only on that core', () => {
    const sim = machine();
    assert.strictEqual(assign(sim, [], 'PC', '0x10'), '0x0010');
    assert.strictEqual(sim.pc, 0x10);
    assert.throws(() => assign(sim, [], 'PC', '0x10000'), /does not fit/);
    assert.throws(() => assign(sim, [], 'WR4', '1'), /Cannot change/);
  });
});
