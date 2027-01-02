import * as assert from 'assert';

import { handleMessage, type PanelSession } from '../panel/machinePanel';
import {
  Baseline,
  bankAddress,
  editText,
  elapsed,
  formatNumber,
  litSegments,
  ramInput,
  registerBank,
  stackTop,
  timers,
  type PanelState,
} from '../panel/view';

function state(change: Partial<PanelState> = {}, sfrs: Record<number, number> = {}): PanelState {
  const sfr = new Array<number>(128).fill(0);
  sfr[0x81 - 0x80] = 0x07;
  for (const [address, value] of Object.entries(sfrs)) {
    sfr[Number(address) - 0x80] = value;
  }
  return {
    running: false,
    stops: 1,
    core: 'classic',
    pc: 0,
    pcDigits: 4,
    cycles: 0,
    megahertz: 12,
    idata: new Array<number>(256).fill(0),
    sfr,
    pins: [0xff, 0xff, 0xff, 0xff],
    portInputs: [0xff, 0xff, 0xff, 0xff],
    extra: [],
    uart: '',
    uartTotal: 0,
    ...change,
  };
}

suite('machine panel view', () => {
  test('numbers are written in the chosen format and can be typed back', () => {
    assert.strictEqual(formatNumber(0x1f, 8, 'hex'), '1F');
    assert.strictEqual(formatNumber(0x1f, 8, 'dec'), '31');
    assert.strictEqual(formatNumber(0x1f, 8, 'bin'), '0001 1111');
    assert.strictEqual(formatNumber(0x123, 16, 'hex'), '0123');
    assert.strictEqual(formatNumber(0x123, 16, 'bin'), '0000 0001 0010 0011');
    assert.strictEqual(formatNumber(0x12345, 24, 'hex'), '012345');
    // A bit is a bit in every format.
    assert.strictEqual(formatNumber(1, 1, 'hex'), '1');
    assert.strictEqual(editText(0x1f, 8, 'hex'), '0x1F');
    assert.strictEqual(editText(0x1f, 8, 'dec'), '31');
    assert.strictEqual(editText(0x1f, 8, 'bin'), '0b00011111');
  });

  test('R0-R7 are where the bank in PSW puts them', () => {
    const banked = state({}, { 0xd0: 0x10 });
    assert.strictEqual(registerBank(banked), 2);
    assert.strictEqual(bankAddress(banked, 3), 0x13);
    assert.strictEqual(bankAddress(state(), 3), 3);
  });

  test('each timer shows its count, whether it runs and its mode', () => {
    const [t0, t1, t2] = timers(
      state({}, { 0x88: 0x50, 0x89: 0x25, 0x8c: 0x12, 0x8a: 0x34, 0x8d: 0xab, 0x8b: 0xcd }),
    );
    assert.deepStrictEqual(
      { ...t0, high: undefined, low: undefined },
      {
        name: 'T0',
        value: 0x1234,
        high: undefined,
        low: undefined,
        running: true,
        overflowed: false,
        mode: '16-bit, counter',
      },
    );
    assert.strictEqual(t1!.value, 0xabcd);
    assert.strictEqual(t1!.running, true);
    assert.strictEqual(t1!.mode, '8-bit auto-reload');
    assert.strictEqual(t2!.running, false);
  });

  test('a display lights on 1 with a common cathode and on 0 with a common anode', () => {
    // 0x06 is the digit 1: segments b and c.
    const cathode = litSegments(0x06, true);
    assert.deepStrictEqual(
      Object.keys(cathode).filter((segment) => cathode[segment as keyof typeof cathode]),
      ['b', 'c'],
    );
    const anode = litSegments(0xf9, false);
    assert.deepStrictEqual(anode, cathode);
  });

  test('the stack is listed from the top down and is empty after reset', () => {
    assert.deepStrictEqual(stackTop(state(), 8), []);
    const idata = new Array<number>(256).fill(0);
    idata[0x08] = 0x34;
    idata[0x09] = 0x12;
    assert.deepStrictEqual(stackTop(state({ idata }, { 0x81: 0x09 }), 8), [
      { address: 0x09, value: 0x12 },
      { address: 0x08, value: 0x34 },
    ]);
    assert.strictEqual(stackTop(state({ idata }, { 0x81: 0x40 }), 8).length, 8);
  });

  test('cycles become time at the crystal frequency', () => {
    assert.strictEqual(elapsed(1, 12), '1 µs');
    assert.strictEqual(elapsed(1, 11.0592), '1.085 µs');
    assert.strictEqual(elapsed(2500, 12), '2.5 ms');
    assert.strictEqual(elapsed(3_000_000, 12), '3 s');
  });

  test('changes are marked against the stop before, and stay while stopped', () => {
    const baseline = new Baseline();
    const entry = state({ stops: 1, pc: 0 });
    assert.strictEqual(baseline.next(entry), entry);
    // The same stop read again, and a value edited meanwhile.
    const edited = state({ stops: 1, pc: 0, cycles: 5 });
    assert.strictEqual(baseline.next(edited), entry);
    // A step: compared with what was there before it.
    const stepped = state({ stops: 2, pc: 2 });
    assert.strictEqual(baseline.next(stepped), edited);
    assert.strictEqual(baseline.next(state({ stops: 2, pc: 2 })), edited);
    // Running: each reading against the one before.
    const atStop = state({ stops: 2, pc: 2 });
    baseline.next(atStop);
    const first = state({ stops: 2, running: true, pc: 4 });
    const second = state({ stops: 2, running: true, pc: 6 });
    assert.strictEqual(baseline.next(first), atStop);
    assert.strictEqual(baseline.next(second), first);
    // The stop after a run is compared with where the run began, so
    // that everything the run did is marked.
    assert.strictEqual(baseline.next(state({ stops: 3, pc: 8 })), atStop);
  });

  test('another session starts without marks', () => {
    const baseline = new Baseline();
    baseline.next(state({ stops: 4, pc: 0x40 }), 'one');
    const fresh = state({ stops: 1, pc: 0 });
    assert.strictEqual(baseline.next(fresh, 'two'), fresh);
    // Also when the stop count happens to be the same.
    const again = state({ stops: 1, pc: 0 });
    assert.strictEqual(baseline.next(again, 'three'), again);
  });

  test('a byte typed into the RAM table is hexadecimal, as the table is', () => {
    assert.strictEqual(ramInput('FF'), '0xFF');
    assert.strictEqual(ramInput(' 10 '), '0x10');
    assert.strictEqual(ramInput('b'), '0xb');
    // Longer text is an expression, as in any other field.
    assert.strictEqual(ramInput('0x5A'), '0x5A');
    assert.strictEqual(ramInput('R0 + 1'), 'R0 + 1');
    assert.strictEqual(ramInput('255'), '255');
  });

  test('timer 1 is stopped in mode 3, where timer 0 is split', () => {
    const [t0, t1] = timers(state({}, { 0x89: 0x33 }));
    assert.strictEqual(t0!.mode, 'split');
    assert.strictEqual(t1!.mode, 'stopped');
  });
});

suite('machine panel messages', () => {
  function session(fail?: string) {
    const calls: [string, unknown][] = [];
    const s: PanelSession = {
      customRequest(command, args) {
        calls.push([command, args]);
        return fail ? Promise.reject(new Error(fail)) : Promise.resolve({});
      },
    };
    return { s, calls };
  }

  test('each message becomes the request that carries it out', async () => {
    const { s, calls } = session();
    let started = 0;
    const start = () => started++;
    await handleMessage({ type: 'set', expression: 'P1.IN.3', value: '0' }, s, start);
    await handleMessage({ type: 'ram', address: 0x90, value: '0x5A' }, s, start);
    await handleMessage({ type: 'uart', text: 'Hi' }, s, start);
    await handleMessage({ type: 'start' }, s, start);
    assert.deepStrictEqual(calls, [
      ['setExpression', { expression: 'P1.IN.3', value: '0' }],
      ['mcsSetIdata', { address: 0x90, value: '0x5A' }],
      ['mcsSendUart', { text: 'Hi' }],
    ]);
    assert.strictEqual(started, 1);
  });

  test('a refusal comes back as the message to show, and no session is not an error', async () => {
    const { s } = session('256 does not fit in 8 bits');
    assert.strictEqual(
      await handleMessage({ type: 'set', expression: 'A', value: '256' }, s, () => {}),
      '256 does not fit in 8 bits',
    );
    assert.strictEqual(
      await handleMessage({ type: 'set', expression: 'A', value: '1' }, undefined, () => {}),
      undefined,
    );
  });
});
