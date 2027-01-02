// The Debug view's Variables tree and expression evaluation, from a
// `MachineSnapshot`. Pure, so it is tested without a simulator.
import type { DebugProtocol } from '@vscode/debugprotocol';
import {
  DRK_LOCATIONS,
  flagsFromPsw,
  readRegister,
  type Label,
  type MachineSnapshot,
} from '@mcs-runtime/core';

import { MEMORY_RANGE, memoryReference, referenceOfStorage, type MemorySpace } from './memory';
import { readStorage, storageBits, storageOf, type XdataReader } from './storage';

type Variable = DebugProtocol.Variable;

const hex = (value: number, bits: number): string =>
  bits === 1 ? String(value) : `0x${value.toString(16).padStart(Math.ceil(bits / 4), '0')}`;

function variable(name: string, value: string): Variable {
  return { name, value, variablesReference: 0 };
}

function register(snapshot: MachineSnapshot, name: string, suffix = ''): Variable {
  const reg = readRegister(snapshot, name);
  return variable(name, reg ? hex(reg.value, reg.bits) + suffix : '?');
}

function setBits(names: Record<string, boolean>): string {
  const set = Object.keys(names).filter((name) => names[name]);
  return set.length > 0 ? ` (${set.join(' ')})` : '';
}

export function registersScope(snapshot: MachineSnapshot): Variable[] {
  const flags = flagsFromPsw(snapshot.psw);
  return [
    register(snapshot, 'PC'),
    register(snapshot, 'ACC'),
    register(snapshot, 'B'),
    register(snapshot, 'SP'),
    register(snapshot, 'DPTR'),
    register(snapshot, 'PSW', setBits({ CY: flags.cy, AC: flags.ac, OV: flags.ov, P: flags.p })),
  ];
}

/** `R0`-`R7` through the active bank. */
export function bankRegistersScope(snapshot: MachineSnapshot): Variable[] {
  return Array.from({ length: 8 }, (_, i) => {
    const row = register(snapshot, `R${i}`);
    const address = readRegister(snapshot, `R${i}`)?.address;
    return address === undefined
      ? row
      : { ...row, memoryReference: memoryReference('idata', address) };
  });
}

/** Whether a symbol names a byte or a bit of memory. */
/** Where a stored symbol is, as it would be written in source. */
function placeOf(label: Label): string {
  switch (label.kind) {
    case 'ebit':
      return `${hex(label.address >> 3, 8)}.${label.address & 7}`;
    case 'xdata':
    case 'edata':
      return hex(label.address, 16);
    default:
      return hex(label.address, 8);
  }
}

export const isStored = (label: Label): boolean => label.kind !== 'code' && label.kind !== 'number';

/** The program's own variables: every symbol that has a memory type,
 * with what is stored there. */
export function symbolsScope(
  snapshot: MachineSnapshot,
  labels: readonly Label[],
  xdata?: XdataReader,
): Variable[] {
  return labels
    .filter(isStored)
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((label) => {
      const storage = storageOf(snapshot, labels, label.name);
      const value = storage && readStorage(snapshot, storage, xdata);
      if (!storage || value === undefined) {
        return [];
      }
      const reference = referenceOfStorage(storage);
      return [
        {
          ...variable(label.name, hex(value, storageBits(storage))),
          type: `${label.kind} ${placeOf(label)}`,
          ...(reference ? { memoryReference: reference } : {}),
        },
      ];
    });
}

/** Machine cycles since reset and the time they took with a crystal of
 * `megahertz` MHz, at 12 clocks a cycle. */
export function timingVariables(snapshot: MachineSnapshot, megahertz: number): Variable[] {
  const microseconds = (snapshot.cycles * 12) / megahertz;
  const time =
    microseconds < 1000
      ? `${Number(microseconds.toFixed(3))} us`
      : microseconds < 1_000_000
        ? `${Number((microseconds / 1000).toFixed(3))} ms`
        : `${Number((microseconds / 1_000_000).toFixed(6))} s`;
  return [variable('cycles', String(snapshot.cycles)), variable('time', time)];
}

/** Whole memories, to open in the editor's memory view. */
export function memoryScope(): Variable[] {
  const row = (name: string, space: MemorySpace, note: string): Variable => ({
    ...variable(name, note),
    memoryReference: memoryReference(space, MEMORY_RANGE[space][0]),
  });
  return [
    row('IDATA', 'idata', 'internal RAM, 256 bytes'),
    row('SFR', 'sfr', 'special function registers, 80H-FFH'),
    row('XDATA', 'xdata', 'external RAM, 64 KB'),
    row('CODE', 'code', 'program memory, 64 KB'),
  ];
}

/**
 * Each port three ways: `Pn` is the latch the program wrote, `Pn.PIN`
 * the level on the pins (what the program reads), `Pn.IN` the level
 * applied from outside, where a 0 bit pulls that pin low.
 */
export function portsScope(snapshot: MachineSnapshot): Variable[] {
  return [0, 1, 2, 3].flatMap((port) => [
    register(snapshot, `P${port}`),
    variable(`P${port}.PIN`, hex(snapshot.pins[port] ?? 0, 8)),
    variable(`P${port}.IN`, hex(snapshot.portInputs[port] ?? 0, 8)),
  ]);
}

const PERIPHERALS = ['TMOD', 'TL0', 'TH0', 'TL1', 'TH1', 'T2CON', 'TL2', 'TH2', 'SCON', 'IE', 'IP'];

export function peripheralsScope(snapshot: MachineSnapshot): Variable[] {
  const tcon = readRegister(snapshot, 'TCON')?.value ?? 0;
  return [
    register(
      snapshot,
      'TCON',
      setBits({
        TF1: (tcon & 0x80) !== 0,
        TR1: (tcon & 0x40) !== 0,
        TF0: (tcon & 0x20) !== 0,
        TR0: (tcon & 0x10) !== 0,
      }),
    ),
    ...PERIPHERALS.map((name) => register(snapshot, name)),
  ];
}

/** The names of `R8`-`R15`, `WRj` and `DRk`. Empty on the classic core. */
export function mcs251RegisterNames(snapshot: MachineSnapshot): string[] {
  if (!snapshot.registerFile) {
    return [];
  }
  return [
    ...Array.from({ length: 8 }, (_, i) => `R${i + 8}`),
    ...Array.from({ length: 16 }, (_, i) => `WR${i * 2}`),
    ...DRK_LOCATIONS.map((k) => `DR${k}`),
  ];
}

/** `R8`-`R15`, `WRj` and `DRk`. Empty on the classic core. */
export function mcs251RegistersScope(snapshot: MachineSnapshot): Variable[] {
  return mcs251RegisterNames(snapshot).map((name) => register(snapshot, name));
}

/**
 * The value of what was typed in the Debug Console or a Watch, or
 * hovered in the source, as text:
 *
 * - a register or SFR name;
 * - `Pn.PIN` and `Pn.IN`, a port's pins and the level applied to them,
 *   and one pin of either (`P1.IN.3`);
 * - a symbol of the program: the byte or bit stored there if it was
 *   defined with a memory type (`DATA`, `IDATA`, `XDATA`, `BIT`, a label
 *   in such a segment), its value if it is a code label or an `EQU`;
 * - a direct address (`30H`), a bracketed address (`[COUNT]`, `[R0]`),
 *   and one bit of a byte (`P1.0`, `20H.3`, `FLAGS.2`).
 *
 * `undefined` if it is none of these. A hovered number is not read as
 * an address: in the source it is as often an immediate value.
 */
export function evaluateExpression(
  snapshot: MachineSnapshot,
  labels: readonly Label[],
  expression: string,
  context?: string,
  xdata?: XdataReader,
): string | undefined {
  const typed = expression.trim();
  // `CY` is the carry's name in `PSW`; instructions call it `C`.
  const name = typed.toUpperCase() === 'CY' ? 'C' : typed;
  const reg = readRegister(snapshot, name);
  if (reg) {
    return hex(reg.value, reg.bits);
  }
  const port = /^P([0-3])\.(PIN|IN)(?:\.([0-7]))?$/i.exec(name);
  if (port) {
    const levels = port[2]!.toUpperCase() === 'PIN' ? snapshot.pins : snapshot.portInputs;
    const byte = levels[Number(port[1])] ?? 0;
    return port[3] === undefined ? hex(byte, 8) : String((byte >> Number(port[3])) & 1);
  }
  if (context === 'hover' && /^\d/.test(name)) {
    return undefined;
  }
  const storage = storageOf(snapshot, labels, name);
  if (storage) {
    const value = readStorage(snapshot, storage, xdata);
    return value === undefined ? undefined : hex(value, storageBits(storage));
  }
  const upper = name.toUpperCase();
  const label = labels.find((l) => l.name === upper);
  return label ? hex(label.address, 16) : undefined;
}
