// Changing a value from the debugger: a register, an SFR, a byte of
// memory, one bit of any of these, a symbol of the program, or the
// level applied to a port's pins from outside.
import { SFR, readRegister, type Label, type PortIndex, type Simulator } from '@mcs-runtime/core';

import { evaluateNumber, parseValue } from './expression';
import { evaluateExpression } from './registerVariables';
import { readStorage, storageOf, type Storage } from './storage';

type Machine = Pick<
  Simulator,
  | 'snapshot'
  | 'writeSfr'
  | 'writeIdata'
  | 'writeXdata'
  | 'readXdata'
  | 'setPortInput'
  | 'setPc'
  | 'writeRegister'
>;

const xdataOf = (machine: Machine) => (address: number) => machine.readXdata(address, 1)[0] ?? 0;

/** What `text` shows for this machine; see `evaluateExpression`. */
export function show(
  machine: Machine,
  labels: readonly Label[],
  text: string,
  context?: string,
): string | undefined {
  return evaluateExpression(machine.snapshot(), labels, text, context, xdataOf(machine));
}

/** The value of an expression over the machine's state. In it a bare
 * number is a number; `[30H]` reads the byte at that address. */
export function valueOf(machine: Machine, labels: readonly Label[], text: string): number {
  return evaluateNumber(text, (name) =>
    parseValue(name) === undefined
      ? parseValue(show(machine, labels, name, 'watch') ?? '')
      : undefined,
  );
}

/** Whether the `=` at `at` belongs to `==`, `!=`, `<=` or `>=` (and not
 * to `<<=` or `>>=`). */
function isComparison(text: string, at: number): boolean {
  const before = text[at - 1]!;
  if (text[at + 1] === '=' || before === '!') {
    return true;
  }
  return (before === '<' || before === '>') && text[at - 2] !== before;
}

const OPERATORS = ['<<', '>>', '+', '-', '*', '/', '%', '&', '|', '^'];

/**
 * A Debug Console assignment, `TARGET = EXPR` or `TARGET op= EXPR`,
 * as the target and the expression to give it; `undefined` for
 * anything else.
 */
export function parseAssignment(text: string): { target: string; expression: string } | undefined {
  const equals = text.indexOf('=');
  if (equals <= 0 || isComparison(text, equals)) {
    return undefined;
  }
  const left = text.slice(0, equals).trimEnd();
  const right = text.slice(equals + 1).trim();
  const operator = OPERATORS.find((op) => left.endsWith(op));
  const target = (operator ? left.slice(0, -operator.length) : left).trim();
  if (!target || !right) {
    return undefined;
  }
  // On the right a bare number is a number, so an address that is the
  // target (`30H ^= 1`) is read through brackets.
  const current = /^\d/.test(target) ? target.replace(/^([^.]*)/, '[$1]') : target;
  return { target, expression: operator ? `${current} ${operator} (${right})` : right };
}

/** `value` as `bits` bits. A negative value (`~R1`, `-1`) is its two's
 * complement; one that needs more bits is an error. */
function inRange(value: number, bits: number, target: string): number {
  if (value < 0 && value >= -(2 ** bits)) {
    return value + 2 ** bits;
  }
  if (value < 0 || value >= 2 ** bits) {
    throw new Error(`${value} does not fit in ${target} (${bits} bit${bits === 1 ? '' : 's'})`);
  }
  return value;
}

function write(machine: Machine, storage: Storage, value: number, target: string): void {
  switch (storage.space) {
    case 'direct':
      if (storage.address < 0x80) {
        machine.writeIdata(storage.address, inRange(value, 8, target));
      } else {
        machine.writeSfr(storage.address, inRange(value, 8, target));
      }
      break;
    case 'idata':
      machine.writeIdata(storage.address, inRange(value, 8, target));
      break;
    case 'xdata':
      machine.writeXdata(storage.address, inRange(value, 8, target));
      break;
    case 'bit': {
      const byte = readStorage(machine.snapshot(), storage.of, xdataOf(machine)) ?? 0;
      const mask = 1 << storage.bit;
      write(machine, storage.of, inRange(value, 1, target) ? byte | mask : byte & ~mask, target);
    }
  }
}

/** Where an MCS-251 register (`R8`-`R15`, `WRj`, `DRk`) is in the
 * register file; `undefined` for any other name or on the classic core. */
function registerFileLocation(
  machine: Machine,
  name: string,
): { location: number; bytes: number } | undefined {
  const match = /^(R|WR|DR)(\d{1,2})$/.exec(name);
  if (!match || (match[1] === 'R' && Number(match[2]) < 8)) {
    return undefined;
  }
  // The names this core has are the ones it can show.
  const known = readRegister(machine.snapshot(), name);
  return known && { location: Number(match[2]), bytes: known.bits / 8 };
}

/**
 * Sets `target` to the value of the expression `text` and returns what
 * it then shows. Throws an `Error` with a message for the user when the
 * target cannot be changed or the value does not fit.
 */
export function assign(
  machine: Machine,
  labels: readonly Label[],
  target: string,
  text: string,
): string {
  const shown = target.trim();
  const name = shown.toUpperCase();
  const value = valueOf(machine, labels, text);
  const input = /^P([0-3])\.IN(?:\.([0-7]))?$/.exec(name);
  const file = registerFileLocation(machine, name);
  if (input) {
    const port = Number(input[1]) as PortIndex;
    if (input[2] === undefined) {
      machine.setPortInput(port, inRange(value, 8, shown));
    } else {
      const levels = machine.snapshot().portInputs[port] ?? 0xff;
      const mask = 1 << Number(input[2]);
      machine.setPortInput(port, inRange(value, 1, shown) ? levels | mask : levels & ~mask);
    }
  } else if (name === 'PC') {
    machine.setPc(inRange(value, machine.snapshot().core === 'mcs251' ? 24 : 16, shown));
  } else if (file) {
    const whole = inRange(value, file.bytes * 8, shown);
    for (let i = 0; i < file.bytes; i++) {
      // Words and double words are stored high byte first.
      machine.writeRegister(file.location + i, (whole / 2 ** (8 * (file.bytes - 1 - i))) & 0xff);
    }
  } else if (name === 'C' || name === 'CY') {
    const psw = machine.snapshot().psw;
    machine.writeSfr(SFR.PSW, inRange(value, 1, shown) ? psw | 0x80 : psw & 0x7f);
  } else if (name === 'DPTR') {
    const word = inRange(value, 16, shown);
    machine.writeSfr(SFR.DPH, word >> 8);
    machine.writeSfr(SFR.DPL, word & 0xff);
  } else {
    const storage = storageOf(machine.snapshot(), labels, name);
    if (!storage) {
      const label = labels.find((l) => l.name === name);
      throw new Error(
        label?.kind === 'number'
          ? `${shown} is a number (EQU), not a place in memory; to change the byte at that address write [${shown}]`
          : `Cannot change ${shown}`,
      );
    }
    write(machine, storage, value, shown);
  }
  return show(machine, labels, target, 'watch') ?? '';
}
