import * as path from 'path';
import * as vscode from 'vscode';
import { stripComment, type AssembleError, type Runtime } from '@mcs-runtime/core';

import { assembleProgram } from '../assembleProgram';
import { dialectOfLanguage, LANGUAGE_IDS } from '../dialect';
import { analyzeDocument, toRange } from './document';

const BLOCK_WORD = /^\s*(?:[A-Za-z_?][\w?$]*:)?\s*(IF|ENDIF)\b/i;

/** The lines that lie inside an `IF` ... `ENDIF` block. */
function conditionalLines(doc: vscode.TextDocument): Set<number> {
  const inside = new Set<number>();
  let depth = 0;
  for (let line = 0; line < doc.lineCount; line++) {
    const word = BLOCK_WORD.exec(stripComment(doc.lineAt(line).text))?.[1]?.toUpperCase();
    if (word === 'ENDIF') {
      depth = Math.max(0, depth - 1);
    }
    if (depth > 0) {
      inside.add(line);
    }
    if (word === 'IF') {
      depth++;
    }
  }
  return inside;
}

const UNIQUE_KINDS = new Set(['label', 'equ', 'bit', 'data', 'macro']);
const DEBOUNCE_MS = 250;

/**
 * Rule codes, used by `mcsAsm.diagnostics.severity` and by
 * `mcsasm-disable-line` / `mcsasm-disable-next-line` comments.
 *
 * - ASM: anything the assembler reports.
 * - DUP: a label/EQU/BIT/.../MACRO name defined more than once, which
 *   the assembler accepts silently (the last definition wins).
 */
export const DIAGNOSTIC_RULES = {
  Assembler: 'ASM',
  DuplicateSymbol: 'DUP',
} as const;

export type DiagnosticRuleId = (typeof DIAGNOSTIC_RULES)[keyof typeof DIAGNOSTIC_RULES];

const RULE_ID_SET: Set<string> = new Set(Object.values(DIAGNOSTIC_RULES));

/** Human-readable slug for each rule code, e.g. for use in code action titles. */
export const RULE_SLUGS: Readonly<Record<string, string>> = {
  [DIAGNOSTIC_RULES.Assembler]: 'assembler-error',
  [DIAGNOSTIC_RULES.DuplicateSymbol]: 'duplicate-symbol',
};

/** `off` drops the diagnostic entirely; `error`/`warning` override its built-in default severity. */
export type SeverityOverride = 'error' | 'warning' | 'off';

const SEVERITY_VALUES: Readonly<
  Record<Exclude<SeverityOverride, 'off'>, vscode.DiagnosticSeverity>
> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
};

export interface DiagnosticsOptions {
  enabled: boolean;
  severity: Readonly<Record<string, SeverityOverride>>;
}

function isSeverityOverride(value: unknown): value is SeverityOverride {
  return value === 'error' || value === 'warning' || value === 'off';
}

/** Reads the raw `diagnostics.severity` setting, keeping only entries whose key is a known rule code (normalized to upper case) and whose value is a valid override. */
function normalizeSeverityMap(
  raw: Record<string, unknown> | undefined,
): Record<string, SeverityOverride> {
  const result: Record<string, SeverityOverride> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    const code = key.toUpperCase();
    if (RULE_ID_SET.has(code) && isSeverityOverride(value)) {
      result[code] = value;
    }
  }
  return result;
}

function resolveOptions(doc: vscode.TextDocument): DiagnosticsOptions {
  const cfg = vscode.workspace.getConfiguration('mcsAsm', doc.uri);
  return {
    enabled: cfg.get<boolean>('diagnostics.enable', true),
    severity: normalizeSeverityMap(cfg.get<Record<string, unknown>>('diagnostics.severity', {})),
  };
}

/** Line-level suppression state collected from `mcsasm-disable-line`/`mcsasm-disable-next-line` comments: 'all' suppresses every rule on that line, a Set suppresses only the named rules. */
type SuppressionMap = Map<number, 'all' | Set<string>>;

const SUPPRESS_RE = /mcsasm-disable-(line|next-line)\b/gi;

function ruleTokensFrom(rest: string): 'all' | Set<string> {
  const tokens = rest
    .split(/[\s,]+/)
    .map((t) => t.toUpperCase())
    .filter((t) => RULE_ID_SET.has(t));
  return tokens.length === 0 ? 'all' : new Set(tokens);
}

function mergeSuppression(map: SuppressionMap, line: number, value: 'all' | Set<string>): void {
  const existing = map.get(line);
  if (existing === 'all' || value === 'all') {
    map.set(line, 'all');
    return;
  }
  if (!existing) {
    map.set(line, new Set(value));
    return;
  }
  for (const rule of value) {
    existing.add(rule);
  }
}

function collectSuppressions(lines: string[]): SuppressionMap {
  const map: SuppressionMap = new Map();
  for (let i = 0; i < lines.length; i++) {
    const comment = lines[i].slice(stripComment(lines[i]).length);
    if (comment.length === 0) {
      continue;
    }
    const matches = [...comment.matchAll(SUPPRESS_RE)];
    for (let m = 0; m < matches.length; m++) {
      const match = matches[m];
      const restStart = (match.index ?? 0) + match[0].length;
      const restEnd = matches[m + 1]?.index ?? comment.length;
      const targetLine = match[1].toLowerCase() === 'next-line' ? i + 1 : i;
      if (targetLine < lines.length) {
        mergeSuppression(map, targetLine, ruleTokensFrom(comment.slice(restStart, restEnd)));
      }
    }
  }
  return map;
}

function isSuppressed(diagnostic: vscode.Diagnostic, suppressions: SuppressionMap): boolean {
  const entry = suppressions.get(diagnostic.range.start.line);
  if (!entry) {
    return false;
  }
  return entry === 'all' || (typeof diagnostic.code === 'string' && entry.has(diagnostic.code));
}

function wholeLineRange(doc: vscode.TextDocument, line: number): vscode.Range {
  const clamped = Math.min(Math.max(line, 0), doc.lineCount - 1);
  return new vscode.Range(clamped, 0, clamped, doc.lineAt(clamped).text.length);
}

function openTextOf(filePath: string): string | undefined {
  const wanted = path.normalize(filePath);
  return vscode.workspace.textDocuments
    .find((d) => d.uri.scheme === 'file' && path.normalize(d.uri.fsPath) === wanted)
    ?.getText();
}

/** The 0-indexed line to report `error` on. An error inside an included
 * file (named by its absolute path) goes on the `$INCLUDE` line that
 * names it, or the first `$INCLUDE` when it is included indirectly. */
function lineOf(doc: vscode.TextDocument, error: AssembleError): number {
  if (error.file === null) {
    return error.line - 1;
  }
  const baseName = path.basename(error.file);
  let firstInclude = -1;
  for (let line = 0; line < doc.lineCount; line++) {
    const code = stripComment(doc.lineAt(line).text);
    if (/^\s*\$INCLUDE\b/i.test(code)) {
      if (code.includes(baseName)) {
        return line;
      }
      if (firstInclude === -1) {
        firstInclude = line;
      }
    }
  }
  return Math.max(firstInclude, 0);
}

export function buildDiagnostics(
  rt: Runtime,
  doc: vscode.TextDocument,
  options: DiagnosticsOptions = resolveOptions(doc),
): vscode.Diagnostic[] {
  if (!options.enabled) {
    return [];
  }

  const diagnostics: vscode.Diagnostic[] = [];
  const seen = new Set<string>();
  const add = (range: vscode.Range, message: string, code: DiagnosticRuleId) => {
    const key = `${range.start.line}:${range.start.character}:${code}:${message}`;
    if (seen.has(key)) {
      return undefined;
    }
    seen.add(key);
    const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Error);
    diagnostic.code = code;
    diagnostics.push(diagnostic);
    return diagnostic;
  };
  // The symbol pass below reports duplicates with better ranges.
  const assemblerDuplicates = new Set<vscode.Diagnostic>();

  const onDisk = doc.uri.scheme === 'file';
  const { errors } = assembleProgram(rt, {
    path: onDisk ? doc.uri.fsPath : undefined,
    text: doc.getText(),
    dialect: dialectOfLanguage(doc.languageId),
    root: onDisk ? vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath : undefined,
    openText: openTextOf,
  });
  for (const error of errors) {
    const message =
      error.file === null
        ? error.message
        : `${path.relative(path.dirname(doc.uri.fsPath), error.file)}:${error.line}: ${error.message}`;
    const line = lineOf(doc, error);
    // Columns only mean something on a line of this document.
    const range =
      error.file === null && error.end > error.start
        ? new vscode.Range(line, error.start, line, error.end)
        : wholeLineRange(doc, line);
    const added = add(range, message, DIAGNOSTIC_RULES.Assembler);
    if (added && error.code === 'duplicate-symbol') {
      assemblerDuplicates.add(added);
    }
  }

  // Inside IF ... ENDIF only one branch is assembled, so the same name
  // in two branches is not a duplicate. The assembler, which knows which
  // branch that is, reports the real ones.
  const conditional = conditionalLines(doc);
  for (const defs of analyzeDocument(rt, doc).symbols.values()) {
    const unique = defs.filter((d) => UNIQUE_KINDS.has(d.kind) && !conditional.has(d.line));
    for (const def of unique) {
      // Two macros may each declare the same LOCAL label.
      if (unique.some((other) => other !== def && other.macroScope === def.macroScope)) {
        add(
          toRange(def),
          vscode.l10n.t("Symbol '{0}' is defined more than once.", def.name),
          DIAGNOSTIC_RULES.DuplicateSymbol,
        );
      }
    }
  }

  const lines = Array.from({ length: doc.lineCount }, (_, i) => doc.lineAt(i).text);
  const suppressions = collectSuppressions(lines);
  const kept = diagnostics.filter((d) => {
    if (isSuppressed(d, suppressions)) {
      return false;
    }
    const override = typeof d.code === 'string' ? options.severity[d.code] : undefined;
    if (override === 'off') {
      return false;
    }
    if (override) {
      d.severity = SEVERITY_VALUES[override];
    }
    return true;
  });

  // The assembler reports a repeated label itself; where DUP already
  // marks that line, one diagnostic is enough.
  const dupLines = new Set(
    kept.filter((d) => d.code === DIAGNOSTIC_RULES.DuplicateSymbol).map((d) => d.range.start.line),
  );
  return kept.filter((d) => !assemblerDuplicates.has(d) || !dupLines.has(d.range.start.line));
}

/** Keeps one diagnostic collection up to date for every open a51/a251
 * document. Edits are debounced per document. */
export function registerDiagnostics(rt: Runtime): vscode.Disposable {
  const collection = vscode.languages.createDiagnosticCollection('mcsAsm');
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const cancel = (doc: vscode.TextDocument) => {
    const key = doc.uri.toString();
    clearTimeout(timers.get(key));
    timers.delete(key);
  };
  const refresh = (doc: vscode.TextDocument) => {
    cancel(doc);
    if (LANGUAGE_IDS.includes(doc.languageId) && !doc.isClosed) {
      collection.set(doc.uri, buildDiagnostics(rt, doc));
    }
  };
  const schedule = (doc: vscode.TextDocument) => {
    if (!LANGUAGE_IDS.includes(doc.languageId)) {
      return;
    }
    cancel(doc);
    timers.set(
      doc.uri.toString(),
      setTimeout(() => refresh(doc), DEBOUNCE_MS),
    );
  };
  const refreshAll = () => vscode.workspace.textDocuments.forEach(refresh);

  refreshAll();
  const subscriptions = [
    collection,
    vscode.workspace.onDidOpenTextDocument(refresh),
    vscode.workspace.onDidChangeTextDocument((e) => schedule(e.document)),
    // A saved file may be one another open document includes.
    vscode.workspace.onDidSaveTextDocument(refreshAll),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      cancel(doc);
      collection.delete(doc.uri);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('mcsAsm.diagnostics')) {
        refreshAll();
      }
    }),
  ];
  return new vscode.Disposable(() => {
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();
    subscriptions.forEach((s) => s.dispose());
  });
}
