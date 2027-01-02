// The program as the Disassembly view lists it: one row per
// instruction, found by disassembling each item of the source map.
import type { Simulator, SourceMap } from '@mcs-runtime/core';

export interface ListingRow {
  address: number;
  bytes: Uint8Array;
  text: string;
}

type Machine = Pick<Simulator, 'disassemble'>;

/** Instructions disassembled per call into the simulator. */
const BATCH = 32;

/**
 * Every instruction of the image, `[0, end)`. Each address the source
 * map has starts a row, so rows line up with the source even after
 * data; between them the bytes are decoded one instruction after
 * another. A row that would run into the next item is cut there.
 */
export function buildListing(machine: Machine, sourceMap: SourceMap, end: number): ListingRow[] {
  const starts = Array.from(sourceMap.itemAddresses() as ArrayLike<number>).filter(
    (address, i, all) => address < end && address !== all[i - 1],
  );
  if (starts[0] !== 0) {
    starts.unshift(0);
  }
  const rows: ListingRow[] = [];
  starts.forEach((start, i) => {
    const next = starts[i + 1] ?? end;
    let at = start;
    while (at < next) {
      const before = at;
      for (const row of machine.disassemble(at, Math.min(BATCH, next - at))) {
        if (row.address >= next) {
          break;
        }
        const length = Math.max(Math.min(row.bytes.length, next - row.address), 1);
        rows.push(
          length === row.bytes.length ? row : { ...row, bytes: row.bytes.slice(0, length) },
        );
        at = row.address + length;
      }
      if (at === before) {
        break;
      }
    }
  });
  return rows;
}

/** Index of the first row at or after `address`. */
function lowerBound(rows: readonly ListingRow[], address: number): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle]!.address < address) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/**
 * `count` rows, the first one `instructionOffset` instructions from the
 * one at `address`. Past the image, memory is read as it is (empty
 * memory is `NOP`s, one byte each); a row that would be before address
 * 0 or at or past `codeEnd` is `undefined`.
 */
export function listingWindow(
  machine: Machine,
  rows: readonly ListingRow[],
  end: number,
  codeEnd: number,
  address: number,
  instructionOffset: number,
  count: number,
): (ListingRow | undefined)[] {
  const first =
    (address < end ? lowerBound(rows, address) : rows.length + (address - end)) + instructionOffset;
  const out: (ListingRow | undefined)[] = [];
  for (let index = first; out.length < count; index++) {
    if (index < 0) {
      out.push(undefined);
    } else if (index < rows.length) {
      out.push(rows[index]);
    } else {
      const from = end + (index - rows.length);
      const wanted = count - out.length;
      if (from >= codeEnd) {
        out.push(undefined);
        continue;
      }
      const tail = machine.disassemble(from, Math.min(wanted, codeEnd - from));
      out.push(...tail.filter((row) => row.address < codeEnd));
      index += tail.length - 1;
      if (tail.length === 0) {
        out.push(undefined);
      }
    }
  }
  return out.slice(0, count);
}
