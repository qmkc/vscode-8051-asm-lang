import { SFR, stripComment, type Label } from '@mcs-runtime/core';
import * as vscode from 'vscode';

/** An operand whose value is worth showing next to its line. */
export interface InlineOperand {
  /** Columns of the operand in the line, end exclusive. */
  start: number;
  end: number;
  /** What the debugger is asked to evaluate. */
  expression: string;
}

const LABEL = /^\s*[A-Za-z_?][\w?$]*:/;
const MNEMONIC = /^\s*([A-Za-z]+)/;
const REGISTER = /^(?:A|ACC|B|C|DPTR|R\d{1,2}|WR\d{1,2}|DR\d{1,2})$/;
const NUMBER = /^(?:\d[0-9A-F]*H|0X[0-9A-F]+|\d+D?|[01]+B)$/;
/** Directives take numbers that are not addresses to read. */
const DIRECTIVE = /^(?:ORG|DB|DW|DS|DBIT|USING|END|IF|ELSEIF|REPT|WHILE|[CDBXIR]SEG)$/;
/** Their last operand is where to go, not something to read. */
const BRANCH = /^(?:J[A-Z]*|[ALE]?CALL|[ALSE]JMP|DJNZ|CJNE)$/;

const NAME = /^[A-Za-z_?][\w?$]*$/;
/** Their operand is a bit, so a plain number there is a bit address. */
const BIT_INSTRUCTION = /^(?:SETB|CLR|CPL|JB|JNB|JBC)$/;

/**
 * What to evaluate for an operand that is a symbol of the program, or
 * `undefined` if it is not stored anywhere: the symbol itself when it
 * was defined with a memory type, the byte at its address (`[NAME]`)
 * when it is an `EQU` used as a direct address.
 */
function symbolExpression(
  operand: string,
  bitOperand: boolean,
  symbols: ReadonlyMap<string, Label>,
): string | undefined {
  const bit = /^(.+)\.[0-7]$/.exec(operand);
  const name = bit ? bit[1]! : operand;
  const symbol = NAME.test(name) ? symbols.get(name.toUpperCase()) : undefined;
  switch (symbol?.kind) {
    case 'data':
    case 'idata':
    case 'xdata':
    case 'edata':
      return operand;
    case 'bit':
    case 'ebit':
      return bit ? undefined : operand;
    case 'number':
      if (symbol.address > 0xff || bitOperand) {
        return undefined;
      }
      return bit ? `[${name}].${operand.slice(-1)}` : `[${name}]`;
    default:
      return undefined;
  }
}

function isReadable(operand: string): boolean {
  const upper = operand.toUpperCase();
  const bit = /^(.+)\.[0-7]$/.exec(upper);
  const base = bit ? bit[1]! : upper;
  // `C` is a bit already, and a word register has no bit 0-7 form.
  if (bit && !(base in SFR) && !/^(?:A|ACC|B)$/.test(base) && !NUMBER.test(base)) {
    return false;
  }
  return REGISTER.test(base) || base in SFR || NUMBER.test(base);
}

/**
 * The registers, SFRs, direct addresses and bits a line's instruction
 * names. Immediates (`#5`), jump targets and expressions are left out:
 * they are values or places, not storage. With `symbols`, the program's
 * own variables are included.
 */
export function inlineOperands(
  line: string,
  symbols: ReadonlyMap<string, Label> = new Map(),
): InlineOperand[] {
  const code = stripComment(line);
  const label = LABEL.exec(code);
  let at = label ? label[0].length : 0;
  const mnemonic = MNEMONIC.exec(code.slice(at));
  if (!mnemonic || DIRECTIVE.test(mnemonic[1]!.toUpperCase())) {
    return [];
  }
  at += mnemonic[0].length;
  const pieces: { text: string; start: number }[] = [];
  for (const piece of code.slice(at).split(',')) {
    pieces.push({ text: piece, start: at });
    at += piece.length + 1;
  }
  const word = mnemonic[1]!.toUpperCase();
  if (BRANCH.test(word)) {
    pieces.pop();
  }
  // `MOV C,x`, `ANL C,x` and `ORL C,x` take a bit as well.
  const bitOperand =
    BIT_INSTRUCTION.test(word) || pieces.some((piece) => /^\s*C\s*$/i.test(piece.text));
  const seen = new Set<string>();
  const found: InlineOperand[] = [];
  for (const piece of pieces) {
    // `@R0` and `/P1.0` name the register and the bit they read.
    const lead = /^\s*[@/]?\s*/.exec(piece.text)![0].length;
    const operand = piece.text.slice(lead).trimEnd();
    const expression = isReadable(operand)
      ? operand
      : symbolExpression(operand, bitOperand, symbols);
    const key = expression?.toUpperCase();
    if (expression && key && !seen.has(key)) {
      seen.add(key);
      const start = piece.start + lead;
      found.push({ start, end: start + operand.length, expression });
    }
  }
  return found;
}

/**
 * Shows, while paused, the value of each register, SFR and direct
 * address next to the line that names it, for the visible lines up to
 * the one execution stopped on.
 */
export class OperandInlineValuesProvider implements vscode.InlineValuesProvider {
  constructor(private readonly debugType: string) {}

  /** The program's symbols, from the session that is stopped. */
  private async symbols(): Promise<Map<string, Label>> {
    const session = vscode.debug.activeDebugSession;
    if (session?.type !== this.debugType) {
      return new Map();
    }
    try {
      const body = (await session.customRequest('mcsSymbols')) as { symbols?: Label[] };
      return new Map((body.symbols ?? []).map((symbol) => [symbol.name, symbol]));
    } catch {
      return new Map();
    }
  }

  async provideInlineValues(
    document: vscode.TextDocument,
    viewPort: vscode.Range,
    context: vscode.InlineValueContext,
  ): Promise<vscode.InlineValue[]> {
    const symbols = await this.symbols();
    const last = Math.min(viewPort.end.line, context.stoppedLocation.end.line);
    const values: vscode.InlineValue[] = [];
    for (let line = viewPort.start.line; line <= last; line++) {
      for (const operand of inlineOperands(document.lineAt(line).text, symbols)) {
        values.push(
          new vscode.InlineValueEvaluatableExpression(
            new vscode.Range(line, operand.start, line, operand.end),
            operand.expression,
          ),
        );
      }
    }
    return values;
  }
}
