/**
 * What the Live view shows: the debugger's scopes and the user's watch
 * expressions, read from a debug session whether or not it is paused.
 * VS Code's own Variables and Watch views only ask while it is paused.
 */

/** A debug session, as far as this needs one. */
export type Request = (command: string, args?: unknown) => Thenable<unknown>;

export type LiveNode =
  | { kind: 'watches' }
  | { kind: 'watch'; expression: string; value: string; failed: boolean }
  | { kind: 'scope'; name: string; reference: number }
  | { kind: 'variable'; scope: string; name: string; value: string }
  /** One pin of the level applied to a port from outside. */
  | { kind: 'pin'; name: string; high: boolean };

/** `Pn.IN`: the rows that open into their eight pins. */
const PORT_INPUT = /^P[0-3]\.IN$/;

export const hasPins = (node: LiveNode): boolean =>
  node.kind === 'variable' && PORT_INPUT.test(node.name);

interface NamedValue {
  name: string;
  value: string;
}

/** The top level: the watch group, then one node per scope. */
export async function liveRoots(request: Request): Promise<LiveNode[]> {
  const body = (await request('scopes', { frameId: 0 })) as {
    scopes?: { name: string; variablesReference: number }[];
  };
  return [
    { kind: 'watches' },
    ...(body.scopes ?? []).map((scope): LiveNode => ({
      kind: 'scope',
      name: scope.name,
      reference: scope.variablesReference,
    })),
  ];
}

export async function liveChildren(
  request: Request,
  node: LiveNode,
  watches: readonly string[],
): Promise<LiveNode[]> {
  if (node.kind === 'watches') {
    return Promise.all(watches.map((expression) => evaluateWatch(request, expression)));
  }
  if (node.kind === 'scope') {
    const body = (await request('variables', { variablesReference: node.reference })) as {
      variables?: NamedValue[];
    };
    return (body.variables ?? []).map((variable): LiveNode => ({
      kind: 'variable',
      scope: node.name,
      name: variable.name,
      value: variable.value,
    }));
  }
  if (hasPins(node) && node.kind === 'variable') {
    const levels = parseInt(node.value, 16);
    return [7, 6, 5, 4, 3, 2, 1, 0].map((bit): LiveNode => ({
      kind: 'pin',
      name: `${node.name}.${bit}`,
      high: ((levels >> bit) & 1) === 1,
    }));
  }
  return [];
}

async function evaluateWatch(request: Request, expression: string): Promise<LiveNode> {
  try {
    const body = (await request('evaluate', { expression, context: 'watch' })) as {
      result: string;
    };
    return { kind: 'watch', expression, value: body.result, failed: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: 'watch', expression, value: message, failed: true };
  }
}

/** How the Live view writes numbers. */
export type NumberFormat = 'hex' | 'binary' | 'decimal';
export const NUMBER_FORMATS: readonly NumberFormat[] = ['hex', 'binary', 'decimal'];

/**
 * A value as the debugger gives it (`0x1f`, possibly followed by a note
 * such as ` (CY AC)`) in another number format. The width comes from
 * the number of hex digits; anything that is not such a value is
 * returned as it is.
 */
export function formatValue(value: string, format: NumberFormat): string {
  const match = /^0x([0-9a-f]+)(.*)$/is.exec(value);
  if (!match || format === 'hex') {
    return value;
  }
  const digits = match[1]!;
  const number = parseInt(digits, 16);
  if (format === 'decimal') {
    return `${number}${match[2]}`;
  }
  const bits = number.toString(2).padStart(digits.length * 4, '0');
  // Groups of four, so that a port's pins can be counted.
  return `0b${bits.replace(/(?=(?:.{4})+$)(?!^)/g, '_')}${match[2]}`;
}
