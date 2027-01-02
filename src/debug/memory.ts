// Memory as the editor's memory view sees it: a reference names one of
// the machine's memories and an address in it, `idata:30`.
import type { CoreKind, Simulator } from '@mcs-runtime/core';

import type { Storage } from './storage';

export type MemorySpace = 'idata' | 'sfr' | 'xdata' | 'code';

/** First address and the one past the last of each memory. Program
 * memory is the 64 KB of the classic core; see `codeEnd`. */
export const MEMORY_RANGE: Record<MemorySpace, readonly [number, number]> = {
  idata: [0, 0x100],
  sfr: [0x80, 0x100],
  xdata: [0, 0x1_0000],
  code: [0, 0x1_0000],
};

/** The address past the last one the program counter can hold. On the
 * MCS-251 that is 16 MB; the 64 KB of program memory repeat in it. */
export const codeEnd = (core: CoreKind): number => (core === 'mcs251' ? 0x100_0000 : 0x1_0000);

type Machine = Pick<
  Simulator,
  'core' | 'snapshot' | 'readXdata' | 'readCode' | 'writeIdata' | 'writeSfr' | 'writeXdata'
>;

export function memoryReference(space: MemorySpace, address: number): string {
  return `${space}:${address.toString(16)}`;
}

/** A reference made by `memoryReference`. A bare number (`0x0012`, as
 * the instruction pointer is given) is an address in code memory. */
export function parseMemoryReference(
  text: string,
): { space: MemorySpace; address: number } | undefined {
  const match = /^(?:(idata|sfr|xdata|code):|0x)?([0-9a-f]+)$/i.exec(text.trim());
  if (!match) {
    return undefined;
  }
  return {
    space: (match[1]?.toLowerCase() ?? 'code') as MemorySpace,
    address: parseInt(match[2]!, 16),
  };
}

/** The reference of the byte a value is stored in. */
export function referenceOfStorage(storage: Storage): string {
  switch (storage.space) {
    case 'direct':
      return memoryReference(storage.address < 0x80 ? 'idata' : 'sfr', storage.address);
    case 'idata':
    case 'xdata':
      return memoryReference(storage.space, storage.address);
    case 'bit':
      return referenceOfStorage(storage.of);
  }
}

export interface MemoryRead {
  /** Address of the first byte of `data`. */
  address: number;
  data: Uint8Array;
  /** How many of the bytes asked for are outside the memory. */
  unreadable: number;
}

/** Up to `count` bytes from `offset` bytes after the referenced address;
 * what falls outside the memory is left out. */
export function readMemory(
  machine: Machine,
  space: MemorySpace,
  start: number,
  count: number,
): MemoryRead {
  const low = MEMORY_RANGE[space][0];
  const high = space === 'code' ? codeEnd(machine.core) : MEMORY_RANGE[space][1];
  const from = Math.min(Math.max(start, low), high);
  const to = Math.min(Math.max(start + count, low), high);
  const length = Math.max(to - from, 0);
  let data: Uint8Array;
  switch (space) {
    case 'idata':
      data = machine.snapshot().idata.slice(from, to);
      break;
    case 'sfr':
      data = machine.snapshot().sfr.slice(from - 0x80, to - 0x80);
      break;
    case 'xdata':
      data = machine.readXdata(from, length);
      break;
    case 'code':
      data = machine.readCode(from, length);
  }
  return { address: from, data, unreadable: Math.max(count, 0) - length };
}

/** Writes `data` from `start` and returns how many bytes were written.
 * Throws for program memory, which the simulator does not let change
 * while a program is loaded. */
export function writeMemory(
  machine: Machine,
  space: MemorySpace,
  start: number,
  data: Uint8Array,
): number {
  if (space === 'code') {
    throw new Error('Program memory cannot be changed; edit the source and start again.');
  }
  const [low, high] = MEMORY_RANGE[space];
  let written = 0;
  data.forEach((value, i) => {
    const address = start + i;
    if (address < low || address >= high) {
      return;
    }
    if (space === 'idata') {
      machine.writeIdata(address, value);
    } else if (space === 'sfr') {
      machine.writeSfr(address, value);
    } else {
      machine.writeXdata(address, value);
    }
    written++;
  });
  return written;
}
