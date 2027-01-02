// What a breakpoint may carry besides its line: a condition, a hit
// count, and a message to log instead of stopping.

export interface BreakpointRule {
  /** Stop only when this expression is not zero. */
  condition?: string;
  /** Stop only on certain hits: `5` (from the fifth on), `==5`, `>5`,
   * `>=5`, `<5`, `<=5`, `%5` (every fifth). */
  hitCondition?: string;
  /** Print this instead of stopping; `{expression}` is replaced by the
   * expression's value. */
  logMessage?: string;
}

export interface RuleHost {
  /** The number an expression stands for; throws if it has none. */
  value(expression: string): number;
  /** An expression as the debugger shows it; throws if it cannot. */
  text(expression: string): string;
}

export interface Outcome {
  stop: boolean;
  /** A line for the Debug Console. */
  output?: string;
}

const HIT = /^(>=|<=|==|=|>|<|%)?\s*(\d+)$/;

/** Why a hit condition cannot be used, or `undefined` if it can. */
export function hitConditionProblem(text: string | undefined): string | undefined {
  if (text === undefined || text.trim() === '') {
    return undefined;
  }
  const match = HIT.exec(text.trim());
  if (!match) {
    return `Not a hit count: ${text.trim()}. Write a number, or >N, >=N, <N, <=N, ==N, %N.`;
  }
  return match[1] === '%' && Number(match[2]) === 0 ? 'Every 0th hit never happens.' : undefined;
}

function hitMatches(text: string, hits: number): boolean {
  const match = HIT.exec(text.trim());
  if (!match) {
    return true;
  }
  const n = Number(match[2]);
  switch (match[1]) {
    case '==':
    case '=':
      return hits === n;
    case '>':
      return hits > n;
    case '<':
      return hits < n;
    case '<=':
      return hits <= n;
    case '%':
      return n > 0 && hits % n === 0;
    default:
      return hits >= n;
  }
}

/** `{expression}` parts replaced by their values. One that cannot be
 * evaluated stays, with the reason. */
export function interpolate(message: string, host: RuleHost): string {
  return message.replace(/\{([^{}]*)\}/g, (_, expression: string) => {
    try {
      return host.text(expression);
    } catch (error) {
      return `{${expression}: ${error instanceof Error ? error.message : String(error)}}`;
    }
  });
}

/**
 * Execution reached a breakpoint with this rule; `hits` counts the
 * times its condition held, this one included, and is kept by the
 * caller through `counted`. A condition that cannot be evaluated stops
 * the program and says why, rather than being skipped silently.
 */
export function reach(rule: BreakpointRule, hits: { count: number }, host: RuleHost): Outcome {
  if (rule.condition?.trim()) {
    try {
      if (host.value(rule.condition) === 0) {
        return { stop: false };
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { stop: true, output: `Breakpoint condition "${rule.condition}": ${reason}` };
    }
  }
  hits.count++;
  if (rule.hitCondition?.trim() && !hitMatches(rule.hitCondition, hits.count)) {
    return { stop: false };
  }
  if (rule.logMessage !== undefined && rule.logMessage !== '') {
    return { stop: false, output: interpolate(rule.logMessage, host) };
  }
  return { stop: true };
}
