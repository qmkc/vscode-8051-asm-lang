// The arithmetic the debugger accepts where a value is wanted:
// `R1 ^ 0b1`, `~R1`, `(A + 1) << 2`, `[30H] & 0x0F`, and for a
// breakpoint's condition `R0 == 5 && P1.0`.

/** The number a name stands for, or `undefined` if it has none. */
export type Lookup = (name: string) => number | undefined;

/** A number as the assembler or the debugger writes it: `0x1F`, `1FH`,
 * `0b101`, `101B`, `31`. */
export function parseValue(text: string): number | undefined {
  const t = text.trim().toUpperCase().replace(/_/g, '');
  const value = /^0X[0-9A-F]+$/.test(t)
    ? parseInt(t.slice(2), 16)
    : /^0B[01]+$/.test(t)
      ? parseInt(t.slice(2), 2)
      : /^[0-9][0-9A-F]*H$/.test(t)
        ? parseInt(t.slice(0, -1), 16)
        : /^[01]+B$/.test(t)
          ? parseInt(t.slice(0, -1), 2)
          : /^[0-9]+D?$/.test(t)
            ? parseInt(t, 10)
            : NaN;
  return Number.isNaN(value) ? undefined : value;
}

const TOKEN =
  /\s*(<<|>>|==|!=|<=|>=|&&|\|\||[-+*/%&|^~()<>!]|\[[^\]]*\](?:\.[0-7])?|\d[0-9A-Za-z_]*|[A-Za-z_?][\w?$]*(?:\.[A-Za-z0-9]+)*)/y;

/** Binary operators, loosest first. */
const LEVELS: readonly (readonly string[])[] = [
  ['||'],
  ['&&'],
  ['|'],
  ['^'],
  ['&'],
  ['==', '!='],
  ['<', '<=', '>', '>='],
  ['<<', '>>'],
  ['+', '-'],
  ['*', '/', '%'],
];

/** `&`, `|` and `^` on whole numbers of any size, negative ones as
 * two's complement. JavaScript's own work on 32 bits and would make
 * `0x80000000` negative. */
function bitwise(operator: string, a: number, b: number): number {
  const [x, y] = [BigInt(a), BigInt(b)];
  return Number(operator === '&' ? x & y : operator === '|' ? x | y : x ^ y);
}

function shift(count: number): number {
  if (count < 0 || count > 32) {
    throw new Error(`Cannot shift by ${count}`);
  }
  return count;
}

function apply(operator: string, a: number, b: number): number {
  switch (operator) {
    case '||':
      return Number(a !== 0 || b !== 0);
    case '&&':
      return Number(a !== 0 && b !== 0);
    case '==':
      return Number(a === b);
    case '!=':
      return Number(a !== b);
    case '<':
      return Number(a < b);
    case '<=':
      return Number(a <= b);
    case '>':
      return Number(a > b);
    case '>=':
      return Number(a >= b);
    case '|':
    case '^':
    case '&':
      return bitwise(operator, a, b);
    case '<<':
      return a * 2 ** shift(b);
    case '>>':
      return Math.floor(a / 2 ** shift(b));
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    default:
      if (b === 0) {
        throw new Error('Division by zero');
      }
      return operator === '/' ? Math.trunc(a / b) : a % b;
  }
}

/**
 * The value of `text`: numbers, names (looked up with `lookup`), a
 * direct address in brackets (`[30H]`, looked up with its brackets),
 * `~ ! - +` in front, `* / % + - << >> & ^ |`, the comparisons
 * `== != < <= > >=` (1 when true, 0 when not) and `&& ||` between, and
 * parentheses, with C's precedence. Throws an `Error` that says what is wrong.
 */
export function evaluateNumber(text: string, lookup: Lookup): number {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (!match) {
      if (text.slice(at).trim() === '') {
        break;
      }
      throw new Error(`Unexpected '${text.slice(at).trim()[0]}' in ${text.trim()}`);
    }
    tokens.push(match[1]!);
  }
  let position = 0;

  const primary = (): number => {
    const token = tokens[position++];
    if (token === undefined) {
      throw new Error(`A value is missing in ${text.trim() || 'the expression'}`);
    }
    if (token === '(') {
      const value = binary(0);
      if (tokens[position++] !== ')') {
        throw new Error(`A ')' is missing in ${text.trim()}`);
      }
      return value;
    }
    if (token === '~') {
      return -primary() - 1;
    }
    if (token === '!') {
      return Number(primary() === 0);
    }
    if (token === '-') {
      return -primary();
    }
    if (token === '+') {
      return primary();
    }
    const value = /^\d/.test(token) ? parseValue(token) : lookup(token);
    if (value === undefined) {
      throw new Error(
        /^[\d[A-Za-z_?]/.test(token) ? `Not a number or a name: ${token}` : `Unexpected '${token}'`,
      );
    }
    return value;
  };

  const binary = (level: number): number => {
    const operators = LEVELS[level];
    if (!operators) {
      return primary();
    }
    let value = binary(level + 1);
    while (operators.includes(tokens[position] ?? '')) {
      const operator = tokens[position++]!;
      value = apply(operator, value, binary(level + 1));
    }
    return value;
  };

  const value = binary(0);
  if (position < tokens.length) {
    throw new Error(`Unexpected '${tokens[position]}' in ${text.trim()}`);
  }
  return value;
}
