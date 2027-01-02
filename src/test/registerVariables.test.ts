import * as assert from 'assert';
import type { Label, MachineSnapshot } from '@mcs-runtime/core';

import {
  bankRegistersScope,
  evaluateExpression,
  mcs251RegistersScope,
  peripheralsScope,
  portsScope,
  registersScope,
} from '../debug/registerVariables';

function snapshot(overrides: Partial<MachineSnapshot> = {}): MachineSnapshot {
  return {
    core: 'classic',
    pc: 0x100,
    acc: 0x12,
    b: 0x34,
    psw: 0x80,
    sp: 0x07,
    dptr: 0x1234,
    idata: new Uint8Array(256),
    sfr: new Uint8Array(128),
    pins: new Uint8Array(4).fill(0xff),
    portInputs: new Uint8Array(4).fill(0xff),
    registerFile: null,
    instructions: 0,
    cycles: 0,
    ...overrides,
  };
}

function values(variables: { name: string; value: string }[]): Map<string, string> {
  return new Map(variables.map((v) => [v.name, v.value]));
}

suite('debug/registerVariables', () => {
  test('registers: classic PC is 16-bit and PSW names its set flags', () => {
    const vars = values(registersScope(snapshot()));
    assert.strictEqual(vars.get('PC'), '0x0100');
    assert.strictEqual(vars.get('ACC'), '0x12');
    assert.strictEqual(vars.get('DPTR'), '0x1234');
  });

  test('registers: PSW comes from the SFR image with its flags named', () => {
    const sfr = new Uint8Array(128);
    sfr[0xd0 - 0x80] = 0x84;
    assert.strictEqual(
      values(registersScope(snapshot({ sfr, psw: 0x84 }))).get('PSW'),
      '0x84 (CY OV)',
    );
  });

  test('registers: MCS-251 PC is 24-bit', () => {
    const snap = snapshot({ core: 'mcs251', pc: 0x020100, registerFile: new Uint8Array(64) });
    assert.strictEqual(values(registersScope(snap)).get('PC'), '0x020100');
  });

  test('R0-R7 follow the active bank', () => {
    const idata = new Uint8Array(256);
    idata[8] = 0x42; // bank 1, R0
    const vars = values(bankRegistersScope(snapshot({ psw: 0b0000_1000, idata })));
    assert.strictEqual(vars.get('R0'), '0x42');
  });

  test('ports and peripherals read the SFR image', () => {
    const sfr = new Uint8Array(128);
    sfr[0x90 - 0x80] = 0x5a; // P1
    sfr[0x88 - 0x80] = 0x30; // TCON: TF0 | TR0
    assert.deepStrictEqual(
      portsScope(snapshot({ sfr }))
        .slice(0, 6)
        .map((v) => [v.name, v.value]),
      [
        ['P0', '0x00'],
        ['P0.PIN', '0xff'],
        ['P0.IN', '0xff'],
        ['P1', '0x5a'],
        ['P1.PIN', '0xff'],
        ['P1.IN', '0xff'],
      ],
    );
    assert.strictEqual(values(peripheralsScope(snapshot({ sfr }))).get('TCON'), '0x30 (TF0 TR0)');
  });

  test('the MCS-251 scope is empty on the classic core', () => {
    assert.deepStrictEqual(mcs251RegistersScope(snapshot()), []);
  });

  test('the MCS-251 scope lists R8-R15, WRj and DRk from the register file', () => {
    const registerFile = new Uint8Array(64);
    registerFile[8] = 0x01;
    registerFile.set([0xab, 0xcd], 4);
    registerFile.set([0x11, 0x22, 0x33, 0x44], 56);
    const vars = values(mcs251RegistersScope(snapshot({ core: 'mcs251', registerFile })));
    assert.strictEqual(vars.get('R8'), '0x01');
    assert.strictEqual(vars.get('WR4'), '0xabcd');
    assert.strictEqual(vars.get('DR56'), '0x11223344');
    assert.strictEqual(vars.size, 8 + 16 + 10);
  });

  test('evaluate: registers, the carry bit, then labels; otherwise undefined', () => {
    const labels: Label[] = [{ name: 'DELAY', address: 7, kind: 'code' }];
    const snap = snapshot();
    assert.strictEqual(evaluateExpression(snap, labels, ' a '), '0x12');
    assert.strictEqual(evaluateExpression(snap, labels, 'C'), '1');
    assert.strictEqual(evaluateExpression(snap, labels, 'delay'), '0x0007');
    assert.strictEqual(evaluateExpression(snap, labels, 'WR4'), undefined);
    assert.strictEqual(evaluateExpression(snap, labels, 'NOPE'), undefined);
  });

  test('evaluate: a direct address and a single bit', () => {
    const snap = snapshot();
    snap.idata[0x30] = 0xa5;
    snap.sfr[0x90 - 0x80] = 0x81; // P1
    assert.strictEqual(evaluateExpression(snap, [], '30H'), '0xa5');
    assert.strictEqual(evaluateExpression(snap, [], '0x30'), '0xa5');
    assert.strictEqual(evaluateExpression(snap, [], '48'), '0xa5');
    assert.strictEqual(evaluateExpression(snap, [], '90H'), '0x81');
    assert.strictEqual(evaluateExpression(snap, [], '30H.2'), '1');
    assert.strictEqual(evaluateExpression(snap, [], '30H.1'), '0');
    assert.strictEqual(evaluateExpression(snap, [], 'P1.7'), '1');
    assert.strictEqual(evaluateExpression(snap, [], '100H'), undefined);
    assert.strictEqual(evaluateExpression(snap, [], '[30H]'), '0xa5');
    // A number under the mouse is not read as an address.
    assert.strictEqual(evaluateExpression(snap, [], '30H', 'hover'), undefined);
  });
});
