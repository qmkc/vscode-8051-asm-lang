// What the Machine panel shows, worked out from the state the debug
// session reports. No DOM and no `vscode`: the webview and the tests
// both use it.

/** One reading of the machine, as the `mcsPanel` request returns it. */
export interface PanelState {
  running: boolean;
  /** How many times the program has stopped; changes at every stop. */
  stops: number;
  core: 'classic' | 'mcs251';
  pc: number;
  /** Hex digits of a code address. */
  pcDigits: number;
  cycles: number;
  megahertz: number;
  /** Internal RAM, 256 bytes. */
  idata: number[];
  /** The SFR bytes at 80H-FFH. */
  sfr: number[];
  /** The level on the pins of P0-P3. */
  pins: number[];
  /** The level applied to P0-P3 from outside; a 0 bit holds a pin low. */
  portInputs: number[];
  /** Registers only MCS-251 has; empty on the classic core. */
  extra: { name: string; value: number; bits: number }[];
  /** What the program sent on its serial port, the newest part of it. */
  uart: string;
  /** Characters sent since the session began, including ones no longer
   * in `uart`. */
  uartTotal: number;
}

export const SFR_ADDRESS = {
  P0: 0x80,
  SP: 0x81,
  DPL: 0x82,
  DPH: 0x83,
  TCON: 0x88,
  TMOD: 0x89,
  TL0: 0x8a,
  TL1: 0x8b,
  TH0: 0x8c,
  TH1: 0x8d,
  SCON: 0x98,
  SBUF: 0x99,
  IE: 0xa8,
  IP: 0xb8,
  T2CON: 0xc8,
  TL2: 0xcc,
  TH2: 0xcd,
  PSW: 0xd0,
  ACC: 0xe0,
  B: 0xf0,
} as const;

export const sfr = (state: PanelState, address: number): number => state.sfr[address - 0x80] ?? 0;

export type NumberFormat = 'hex' | 'dec' | 'bin';
export const NUMBER_FORMATS: readonly NumberFormat[] = ['hex', 'dec', 'bin'];

/** A value of `bits` bits as the panel writes it. Binary comes in
 * groups of four so that bits can be counted. */
export function formatNumber(value: number, bits: number, format: NumberFormat): string {
  if (bits === 1) {
    return String(value & 1);
  }
  if (format === 'dec') {
    return String(value);
  }
  if (format === 'bin') {
    return value
      .toString(2)
      .padStart(bits, '0')
      .replace(/(?=(?:.{4})+$)(?!^)/g, ' ');
  }
  return value
    .toString(16)
    .toUpperCase()
    .padStart(Math.ceil(bits / 4), '0');
}

/** The same value as something the debugger accepts back when typed. */
export function editText(value: number, bits: number, format: NumberFormat): string {
  if (format === 'dec' || bits === 1) {
    return String(value);
  }
  if (format === 'bin') {
    return `0b${value.toString(2).padStart(bits, '0')}`;
  }
  return `0x${formatNumber(value, bits, 'hex')}`;
}

/** The bits of PSW, highest first. `P` follows the accumulator, so it
 * cannot be set. */
export const PSW_BITS = [
  { name: 'CY', bit: 7, settable: true },
  { name: 'AC', bit: 6, settable: true },
  { name: 'F0', bit: 5, settable: true },
  { name: 'RS1', bit: 4, settable: true },
  { name: 'RS0', bit: 3, settable: true },
  { name: 'OV', bit: 2, settable: true },
  { name: 'F1', bit: 1, settable: true },
  { name: 'P', bit: 0, settable: false },
] as const;

/** The register bank PSW selects, 0-3. */
export const registerBank = (state: PanelState): number => (sfr(state, SFR_ADDRESS.PSW) >> 3) & 3;

/** Where the active bank keeps `Rn` in internal RAM. */
export const bankAddress = (state: PanelState, n: number): number => registerBank(state) * 8 + n;

export interface TimerView {
  name: string;
  value: number;
  /** The SFRs holding the high and the low byte. */
  high: number;
  low: number;
  running: boolean;
  overflowed: boolean;
  /** What the mode bits select, in a few words. */
  mode: string;
}

const TIMER_MODES = ['13-bit', '16-bit', '8-bit auto-reload', 'split'];

export function timers(state: PanelState): TimerView[] {
  const tcon = sfr(state, SFR_ADDRESS.TCON);
  const tmod = sfr(state, SFR_ADDRESS.TMOD);
  const t2con = sfr(state, SFR_ADDRESS.T2CON);
  const classic = (index: 0 | 1): TimerView => {
    const field = (tmod >> (index * 4)) & 0x0f;
    const high = index === 0 ? SFR_ADDRESS.TH0 : SFR_ADDRESS.TH1;
    const low = index === 0 ? SFR_ADDRESS.TL0 : SFR_ADDRESS.TL1;
    return {
      name: `T${index}`,
      value: (sfr(state, high) << 8) | sfr(state, low),
      high,
      low,
      running: (tcon & (index === 0 ? 0x10 : 0x40)) !== 0,
      overflowed: (tcon & (index === 0 ? 0x20 : 0x80)) !== 0,
      // Mode 3 splits timer 0 into two 8-bit ones and stops timer 1.
      mode:
        index === 1 && (field & 3) === 3
          ? 'stopped'
          : `${TIMER_MODES[field & 3]}${field & 4 ? ', counter' : ''}`,
    };
  };
  return [
    classic(0),
    classic(1),
    {
      name: 'T2',
      value: (sfr(state, SFR_ADDRESS.TH2) << 8) | sfr(state, SFR_ADDRESS.TL2),
      high: SFR_ADDRESS.TH2,
      low: SFR_ADDRESS.TL2,
      running: (t2con & 0x04) !== 0,
      overflowed: (t2con & 0x80) !== 0,
      mode: t2con & 0x01 ? 'capture' : '16-bit auto-reload',
    },
  ];
}

export const SEGMENTS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'] as const;
export type Segment = (typeof SEGMENTS)[number];

/** Which segments of a display on one port are lit, with `a`-`g` and
 * `dp` on bits 0-7. Common cathode: a high pin lights its segment. */
export function litSegments(level: number, commonCathode: boolean): Record<Segment, boolean> {
  const lit = {} as Record<Segment, boolean>;
  SEGMENTS.forEach((segment, bit) => {
    lit[segment] = (((level >> bit) & 1) === 1) === commonCathode;
  });
  return lit;
}

/** The bytes on the stack from the top down, at most `count`. The
 * stack grows upward from 08H after reset, so nothing below that is
 * shown unless the program moved SP itself. */
export function stackTop(state: PanelState, count: number): { address: number; value: number }[] {
  const sp = sfr(state, SFR_ADDRESS.SP);
  const rows = [];
  for (let address = sp; address > 0x07 && rows.length < count; address--) {
    rows.push({ address, value: state.idata[address] ?? 0 });
  }
  return rows;
}

/** Machine cycles as time with a crystal of `megahertz` MHz, at 12
 * clocks a cycle. */
export function elapsed(cycles: number, megahertz: number): string {
  const microseconds = (cycles * 12) / megahertz;
  if (microseconds < 1000) {
    return `${Number(microseconds.toFixed(3))} µs`;
  }
  if (microseconds < 1_000_000) {
    return `${Number((microseconds / 1000).toFixed(3))} ms`;
  }
  return `${Number((microseconds / 1_000_000).toFixed(3))} s`;
}

/**
 * The state to compare against when marking what changed. While the
 * program is stopped that is the state it was last stopped in before
 * this stop, so a step marks what it did, a run marks all it did, and
 * the marks stay until the next stop. While the program runs it is the
 * reading before this one. A reading of another session starts afresh.
 */
export class Baseline {
  private session: string | undefined;
  private baseline: PanelState | undefined;
  private last: PanelState | undefined;
  /** The newest reading taken while stopped. */
  private stopped: PanelState | undefined;

  /** Takes the next reading and returns what to compare it with. */
  next(state: PanelState, session = ''): PanelState {
    if (session !== this.session) {
      this.reset();
      this.session = session;
    }
    if (state.running) {
      this.baseline = this.last ?? state;
    } else {
      if (!this.stopped) {
        this.baseline = state;
      } else if (state.stops !== this.stopped.stops) {
        this.baseline = this.stopped;
      }
      this.stopped = state;
    }
    this.last = state;
    return this.baseline!;
  }

  reset(): void {
    this.session = undefined;
    this.baseline = undefined;
    this.last = undefined;
    this.stopped = undefined;
  }
}

/** What was typed over a byte of the RAM table, as the debugger reads
 * it. The table is hexadecimal, so one or two hex digits are a
 * hexadecimal byte; anything else is an expression as everywhere. */
export function ramInput(text: string): string {
  const typed = text.trim();
  return /^[0-9a-f]{1,2}$/i.test(typed) ? `0x${typed}` : typed;
}

/** Printable ASCII, or a dot. */
export const asciiOf = (byte: number): string =>
  byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '·';
