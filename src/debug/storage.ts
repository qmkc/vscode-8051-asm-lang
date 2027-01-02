// Where a name the debugger is given lives in the machine: a byte of
// internal RAM, an SFR, a byte of external RAM, or one bit of these.
// Reading and changing a value both go through this.
import {
  SFR,
  readRegister,
  registerBank,
  type Label,
  type MachineSnapshot,
  type SfrName,
} from '@mcs-runtime/core';

import { evaluateNumber, parseValue } from './expression';

export type Storage =
  /** A direct address: internal RAM below 80H, an SFR from 80H. */
  | { space: 'direct'; address: number }
  /** Internal RAM, all 256 bytes of it. */
  | { space: 'idata'; address: number }
  | { space: 'xdata'; address: number }
  /** Bit `bit` of a byte in one of the spaces above. */
  | { space: 'bit'; of: Storage; bit: number };

/** Reads one byte of external RAM; the snapshot does not hold it. */
export type XdataReader = (address: number) => number;

const find = (labels: readonly Label[], name: string): Label | undefined =>
  labels.find((label) => label.name === name);

/** A bit address as the byte it is in and the bit's number there. */
function bitAddress(address: number): Storage {
  const byte = address < 0x80 ? 0x20 + (address >> 3) : address & 0xf8;
  return { space: 'bit', of: { space: 'direct', address: byte }, bit: address & 7 };
}

/**
 * The address written between brackets. There a name stands for the
 * address it was given (`[COUNT]`, `[BUF+2]`), and a register for what
 * it holds: `[R0]` is the byte of internal RAM `@R0` points to, also
 * from 80H up, where a written-out address is an SFR.
 */
function bracketAddress(
  snapshot: MachineSnapshot,
  labels: readonly Label[],
  text: string,
): Storage | undefined {
  try {
    let pointer = false;
    const address = evaluateNumber(text, (name) => {
      const upper = name.toUpperCase();
      const label = find(labels, upper);
      if (label) {
        return label.address;
      }
      pointer = true;
      return readRegister(snapshot, upper)?.value;
    });
    if (address < 0 || address > 0xff) {
      return undefined;
    }
    // Through a register the address is one of internal RAM, as `@R0`
    // is; written out it is a direct address, an SFR from 80H.
    return { space: pointer ? 'idata' : 'direct', address };
  } catch {
    return undefined;
  }
}

/**
 * Where `text` is stored, or `undefined` if it names no byte or bit of
 * memory. Understands a direct address (`30H`), a bracketed address
 * expression (`[COUNT+1]`), `A`, `B`, any SFR, `R0`-`R7`, a symbol the
 * program defined with a memory type (`DATA`, `IDATA`, `XDATA`, `BIT`,
 * or a label in such a segment) and bit `n` of a byte (`X.n`).
 */
export function storageOf(
  snapshot: MachineSnapshot,
  labels: readonly Label[],
  text: string,
): Storage | undefined {
  const name = text.trim().toUpperCase();
  const bit = /^(.+)\.([0-7])$/.exec(name);
  if (bit) {
    const of = storageOf(snapshot, labels, bit[1]!);
    return of && of.space !== 'bit' ? { space: 'bit', of, bit: Number(bit[2]) } : undefined;
  }
  const bracket = /^\[(.*)\]$/.exec(name);
  if (bracket) {
    return bracketAddress(snapshot, labels, bracket[1]!);
  }
  if (name === 'A') {
    return { space: 'direct', address: SFR.ACC };
  }
  if (name in SFR) {
    return { space: 'direct', address: SFR[name as SfrName] };
  }
  const bank = /^R([0-7])$/.exec(name);
  if (bank) {
    return { space: 'idata', address: registerBank(snapshot.psw) * 8 + Number(bank[1]) };
  }
  const number = parseValue(name);
  if (number !== undefined) {
    return number <= 0xff ? { space: 'direct', address: number } : undefined;
  }
  const label = find(labels, name);
  switch (label?.kind) {
    case 'data':
      return label.address <= 0xff ? { space: 'direct', address: label.address } : undefined;
    case 'idata':
      return label.address <= 0xff ? { space: 'idata', address: label.address } : undefined;
    case 'xdata':
    // A 16-bit direct address of the MCS-251 is external RAM here, as
    // it is for the simulator.
    case 'edata':
      return { space: 'xdata', address: label.address };
    case 'bit':
      return label.address <= 0xff ? bitAddress(label.address) : undefined;
    case 'ebit':
      // An extended bit is a bit of any directly addressed byte.
      return label.address <= 0x7ff
        ? {
            space: 'bit',
            of: { space: 'direct', address: label.address >> 3 },
            bit: label.address & 7,
          }
        : undefined;
    default:
      return undefined;
  }
}

/** What is stored there, or `undefined` for external RAM when there is
 * no reader for it. */
export function readStorage(
  snapshot: MachineSnapshot,
  storage: Storage,
  xdata?: XdataReader,
): number | undefined {
  switch (storage.space) {
    case 'direct':
      return (
        (storage.address < 0x80
          ? snapshot.idata[storage.address]
          : snapshot.sfr[storage.address - 0x80]) ?? 0
      );
    case 'idata':
      return snapshot.idata[storage.address] ?? 0;
    case 'xdata':
      return xdata?.(storage.address);
    case 'bit': {
      const byte = readStorage(snapshot, storage.of, xdata);
      return byte === undefined ? undefined : (byte >> storage.bit) & 1;
    }
  }
}

/** How many bits a value stored there has. */
export const storageBits = (storage: Storage): number => (storage.space === 'bit' ? 1 : 8);
