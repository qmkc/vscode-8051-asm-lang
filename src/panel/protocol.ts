// What the Machine panel's webview and the extension say to each other.
import type { PanelState } from './view';

export type ToWebview =
  /** A reading, and the debug session it is of. */
  | { type: 'state'; state: PanelState; session: string }
  /** No program is being debugged. */
  | { type: 'idle' }
  | { type: 'error'; message: string };

export type FromWebview =
  | { type: 'ready' }
  /** Start debugging the file in the editor. */
  | { type: 'start' }
  /** Give a register, a flag, a pin or a named place a value. */
  | { type: 'set'; expression: string; value: string }
  /** Write one byte of internal RAM. */
  | { type: 'ram'; address: number; value: string }
  /** Send text to the program's serial port. */
  | { type: 'uart'; text: string };

/** The panel's sentences, in the editor's language. Section and
 * register names are not here: they are the same in every language. */
export interface PanelStrings {
  idleTitle: string;
  idleBody: string;
  start: string;
  running: string;
  paused: string;
  changedLegend: string;
  editHint: string;
  pinHint: string;
  pinHeld: string;
  flagHint: string;
  parityHint: string;
  uartPlaceholder: string;
  uartEmpty: string;
  uartTrimmed: string;
  send: string;
  stackEmpty: string;
  commonCathode: string;
  activeLow: string;
  numberFormat: string;
  onPort: string;
}
