// The `mcsasm` debug adapter: assembles one program (with its
// `$INCLUDE`s) and runs it in the simulator. One thread, one stack
// frame; line, instruction and data breakpoints. No `vscode` import: the editor is reached through
// `DebugHost`, so the session runs in plain Node tests.
import * as fs from 'fs';
import * as path from 'path';
import {
  BreakpointEvent,
  DebugSession,
  InitializedEvent,
  InvalidatedEvent,
  OutputEvent,
  Scope,
  Source,
  StackFrame,
  StoppedEvent,
  TerminatedEvent,
  Thread,
} from '@vscode/debugadapter';
import type { DebugProtocol } from '@vscode/debugprotocol';
import {
  readRegister,
  type AssembleResult,
  type MemoryWatch,
  type Runtime,
  type Simulator,
} from '@mcs-runtime/core';

import { assembleProgram } from '../assembleProgram';
import { assign, parseAssignment, show, valueOf } from './assign';
import { dialectOfPath } from '../dialect';
import { hitConditionProblem, reach, type BreakpointRule, type RuleHost } from './breakpointRules';
import { buildListing, listingWindow, type ListingRow } from './disassembly';
import { codeEnd, parseMemoryReference, readMemory, writeMemory } from './memory';
import {
  bankRegistersScope,
  isStored,
  mcs251RegisterNames,
  mcs251RegistersScope,
  memoryScope,
  peripheralsScope,
  portsScope,
  registersScope,
  symbolsScope,
  timingVariables,
} from './registerVariables';
import { readStorage, storageOf, type Storage } from './storage';
import type { PanelState } from '../panel/view';

/** What the session needs from the editor. */
export interface DebugHost {
  /** Text of the open editor buffer for a file, if there is one. */
  openDocumentText(filePath: string): string | undefined;
  /** The workspace folder containing a file, if any. */
  workspaceRootOf(filePath: string): string | undefined;
  showError(message: string): void;
}

export interface SessionLimits {
  /** Instructions `continue` runs between yields to the event loop. */
  continueSlice: number;
  /** Instructions Step Over / Step Out run between yields. */
  stepSlice: number;
  /** Instructions Step Over / Step Out run before giving up. */
  maxStepInstructions: number;
}

const DEFAULT_LIMITS: SessionLimits = {
  continueSlice: 50_000,
  stepSlice: 5_000,
  maxStepInstructions: 1_000_000,
};

const THREAD_ID = 1;
const DEFAULT_OSCILLATOR_MHZ = 12;
const CALL = /^(ACALL|LCALL|ECALL)\b/;
// Opcodes: RET, RETI, and ERET behind the MCS-251 escape byte.
const RET = 0x22;
const RETI = 0x32;
const ESCAPE = 0xa5;
const ERET = 0xaa;

interface LaunchArguments extends DebugProtocol.LaunchRequestArguments {
  program: string;
  stopOnEntry?: boolean;
  /** The CPU to run on; by default the one the file's dialect is for. */
  core?: 'classic' | 'mcs251';
  /** Crystal frequency, for the elapsed time shown beside the cycles. */
  oscillatorMHz?: number;
  /** MCS-251 configuration bit `INTR`: four-byte interrupt frames. */
  wideInterruptFrame?: boolean;
}

interface RequestedBreakpoint extends BreakpointRule {
  id: number;
  line: number;
  /** Times execution reached it with its condition true. */
  hits: { count: number };
  /** Why its hit condition cannot be used. */
  problem?: string;
}

interface DataBreakpoint {
  id: number;
  /** What the user chose to watch, as it was named. */
  name: string;
  storage: Storage;
  /** Its value when the program last resumed or stopped. */
  last: number | undefined;
}

interface ScopeDefinition {
  name: string;
  build: (sim: Simulator) => DebugProtocol.Variable[];
}

/** The byte of memory a storage is (in). */
function watchOf(storage: Storage): MemoryWatch {
  switch (storage.space) {
    case 'direct':
      return { space: storage.address < 0x80 ? 'idata' : 'sfr', address: storage.address };
    case 'idata':
    case 'xdata':
      return { space: storage.space, address: storage.address };
    case 'bit':
      return watchOf(storage.of);
  }
}

const address = (value: number, digits: number): string =>
  `0x${value.toString(16).padStart(digits, '0')}`;

function samePath(a: string, b: string): boolean {
  const [x, y] = [path.resolve(a), path.resolve(b)];
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function stopped(reason: string, text?: string): DebugProtocol.StoppedEvent {
  const event: DebugProtocol.StoppedEvent = new StoppedEvent(reason, THREAD_ID);
  if (text) {
    event.body.description = text;
    event.body.text = text;
  }
  return event;
}

/** How much serial output is kept for the Machine panel. */
const UART_LOG_LENGTH = 4000;

export class McsDebugSession extends DebugSession {
  private readonly limits: SessionLimits;
  private programPath = '';
  private program: AssembleResult | undefined;
  private sim: Simulator | undefined;
  private stopOnEntry = true;
  /** Requested breakpoints by source path, kept so ones set before the
   * program is assembled can be resolved afterwards. */
  private readonly breakpoints = new Map<string, RequestedBreakpoint[]>();
  /** The line breakpoints at each code address. */
  private breakpointsAt = new Map<number, RequestedBreakpoint[]>();
  private instructionBreakpoints = new Set<number>();
  private dataBreakpoints: DataBreakpoint[] = [];
  private scopes: ScopeDefinition[] = [];
  private oscillatorMHz = DEFAULT_OSCILLATOR_MHZ;
  private listing: ListingRow[] | undefined;
  private itemStarts: Set<number> | undefined;
  private nextBreakpointId = 1;
  private running = false;
  private pauseRequested = false;
  /** A stop found while the program was between two run slices. */
  private pendingStop: DebugProtocol.StoppedEvent | undefined;
  /** How many times the program has stopped. */
  private stops = 0;
  /** The newest part of what the program sent on its serial port. */
  private uartLog = '';
  private uartTotal = 0;

  constructor(
    private readonly rt: Runtime,
    private readonly host: DebugHost,
    limits: Partial<SessionLimits> = {},
  ) {
    super();
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.setDebuggerLinesStartAt1(true);
    this.setDebuggerColumnsStartAt1(true);
  }

  override dispose(): void {
    this.release();
    super.dispose();
  }

  override sendEvent(event: DebugProtocol.Event): void {
    if (event.event === 'stopped') {
      this.stops++;
    }
    super.sendEvent(event);
  }

  // ---- requests ----

  protected override initializeRequest(response: DebugProtocol.InitializeResponse): void {
    response.body = {
      supportsConfigurationDoneRequest: true,
      supportsEvaluateForHovers: true,
      supportsSetVariable: true,
      supportsSetExpression: true,
      supportsConditionalBreakpoints: true,
      supportsHitConditionalBreakpoints: true,
      supportsLogPoints: true,
      supportsDataBreakpoints: true,
      supportsInstructionBreakpoints: true,
      supportsReadMemoryRequest: true,
      supportsWriteMemoryRequest: true,
      supportsDisassembleRequest: true,
      supportsSteppingGranularity: true,
      supportsGotoTargetsRequest: true,
    };
    this.sendResponse(response);
  }

  protected override launchRequest(
    response: DebugProtocol.LaunchResponse,
    args: LaunchArguments,
  ): void {
    this.programPath = path.resolve(args.program);
    this.stopOnEntry = args.stopOnEntry ?? true;

    let text: string;
    try {
      text =
        this.host.openDocumentText(this.programPath) ?? fs.readFileSync(this.programPath, 'utf8');
    } catch (error) {
      this.sendErrorResponse(
        response,
        3002,
        `Could not read ${this.programPath}: ${String(error)}`,
      );
      return;
    }

    const dialect = dialectOfPath(this.programPath);
    const program = assembleProgram(this.rt, {
      path: this.programPath,
      text,
      dialect,
      root: this.host.workspaceRootOf(this.programPath),
      openText: (p) => this.host.openDocumentText(p),
    });
    if (!program.ok) {
      const name = path.basename(this.programPath);
      const directory = path.dirname(this.programPath);
      for (const error of program.errors) {
        const file = error.file === null ? name : path.relative(directory, error.file);
        this.sendEvent(new OutputEvent(`${file}:${error.line}: ${error.message}\n`, 'stderr'));
      }
      this.sendErrorResponse(
        response,
        3003,
        'Assembly failed. See the Debug Console for the errors.',
      );
      return;
    }

    this.release();
    this.program = program;
    const core = args.core ?? (dialect === 'a251' ? 'mcs251' : 'classic');
    if (dialect === 'a251' && core !== 'mcs251') {
      this.sendErrorResponse(
        response,
        3009,
        'An .a251 program has MCS-251 instructions the classic core cannot run. Remove "core" from the launch configuration or set it to "mcs251".',
      );
      return;
    }
    this.sim = this.rt.createSimulator(core === 'mcs251' ? 'mcs251' : 'classic');
    this.sim.setWideInterruptFrame(args.wideInterruptFrame === true);
    this.sim.load(program);
    this.listing = undefined;
    this.itemStarts = undefined;
    this.oscillatorMHz =
      typeof args.oscillatorMHz === 'number' && args.oscillatorMHz > 0
        ? args.oscillatorMHz
        : DEFAULT_OSCILLATOR_MHZ;
    this.scopes = this.scopesOf(this.sim, program);
    this.syncDataBreakpoints();

    // Breakpoints that arrived before the source map existed.
    this.syncBreakpoints();
    for (const [sourcePath, requested] of this.breakpoints) {
      for (const bp of requested) {
        this.sendEvent(new BreakpointEvent('changed', this.resolve(sourcePath, bp)));
      }
    }

    this.sendResponse(response);
    // Only now can breakpoints be resolved, so only now ask for them.
    this.sendEvent(new InitializedEvent());
  }

  protected override configurationDoneRequest(
    response: DebugProtocol.ConfigurationDoneResponse,
  ): void {
    this.sendResponse(response);
    // Running always executes the instruction it starts on, so a
    // breakpoint on the very first one is looked at here.
    const first = this.stopOnEntry || !this.sim ? undefined : this.arrive(this.sim, false);
    if (this.stopOnEntry) {
      this.sendEvent(stopped('entry'));
    } else if (first) {
      this.sendEvent(first);
    } else {
      this.continueExecution();
    }
  }

  protected override setBreakPointsRequest(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments,
  ): void {
    const sourcePath = args.source.path ?? '';
    // The editor sends the whole list again whenever one breakpoint of
    // the file changes; the others keep the hits they have counted.
    const before = [...this.breakpoints]
      .filter(([known]) => samePath(known, sourcePath))
      .flatMap(([, list]) => list);
    const requested = (args.breakpoints ?? []).map((bp): RequestedBreakpoint => {
      const same = before.find(
        (old) =>
          old.line === bp.line &&
          old.condition === bp.condition &&
          old.hitCondition === bp.hitCondition &&
          old.logMessage === bp.logMessage,
      );
      return {
        id: this.nextBreakpointId++,
        line: bp.line,
        condition: bp.condition,
        hitCondition: bp.hitCondition,
        logMessage: bp.logMessage,
        hits: same?.hits ?? { count: 0 },
        problem: hitConditionProblem(bp.hitCondition),
      };
    });
    for (const known of this.breakpoints.keys()) {
      if (samePath(known, sourcePath)) {
        this.breakpoints.delete(known);
      }
    }
    this.breakpoints.set(sourcePath, requested);
    this.syncBreakpoints();
    response.body = { breakpoints: requested.map((bp) => this.resolve(sourcePath, bp)) };
    this.sendResponse(response);
  }

  protected override threadsRequest(response: DebugProtocol.ThreadsResponse): void {
    response.body = { threads: [new Thread(THREAD_ID, 'main')] };
    this.sendResponse(response);
  }

  protected override stackTraceRequest(response: DebugProtocol.StackTraceResponse): void {
    const { sim, program } = this;
    if (!sim || !program) {
      response.body = { stackFrames: [], totalFrames: 0 };
      this.sendResponse(response);
      return;
    }
    const pc = sim.pc;
    const location = program.sourceMap.locate(pc);
    // Included files are named by their absolute path.
    const file = location ? (location.file ?? this.programPath) : undefined;
    const frame: DebugProtocol.StackFrame = new StackFrame(
      0,
      address(pc, this.addressDigits),
      file ? new Source(path.basename(file), file) : undefined,
      location?.line ?? 0,
      1,
    );
    frame.instructionPointerReference = address(pc, this.addressDigits);
    response.body = { stackFrames: [frame], totalFrames: 1 };
    this.sendResponse(response);
  }

  protected override scopesRequest(response: DebugProtocol.ScopesResponse): void {
    response.body = {
      scopes: this.scopes.map((scope, i) => new Scope(scope.name, i + 1, false)),
    };
    this.sendResponse(response);
  }

  protected override variablesRequest(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments,
  ): void {
    const scope = this.scopes[args.variablesReference - 1];
    response.body = { variables: this.sim && scope ? scope.build(this.sim) : [] };
    this.sendResponse(response);
  }

  protected override setVariableRequest(
    response: DebugProtocol.SetVariableResponse,
    args: DebugProtocol.SetVariableArguments,
  ): void {
    this.change(response, args.name, args.value);
  }

  protected override setExpressionRequest(
    response: DebugProtocol.SetExpressionResponse,
    args: DebugProtocol.SetExpressionArguments,
  ): void {
    this.change(response, args.expression, args.value);
  }

  /** Requests of this adapter's own: `mcsSendUart` with `{ text }`
   * feeds the serial port's receiver; `mcsSymbols` lists the program's
   * symbols; `mcsPanel` reads the whole machine for the Machine panel,
   * running or not; `mcsSetIdata` with `{ address, value }` writes a
   * byte of internal RAM, which above 7FH has no name to assign to. */
  protected override customRequest(
    command: string,
    response: DebugProtocol.Response,
    args: { text?: string; address?: number; value?: string } | undefined,
  ): void {
    if (command === 'mcsSymbols') {
      // For the editor's inline values: which names are places in memory.
      response.body = { symbols: this.program?.labels ?? [] };
      this.sendResponse(response);
    } else if (command === 'mcsPanel' && this.sim) {
      response.body = this.panelState(this.sim);
      this.sendResponse(response);
    } else if (command === 'mcsSetIdata' && this.sim) {
      this.setIdata(this.sim, response, args?.address ?? -1, args?.value ?? '');
    } else if (command === 'mcsSendUart' && this.sim) {
      this.sim.sendUart(args?.text ?? '');
      this.sendResponse(response);
      this.afterInput(this.sim);
    } else {
      super.customRequest(command, response, args);
    }
  }

  private setIdata(
    sim: Simulator,
    response: DebugProtocol.Response,
    address: number,
    text: string,
  ): void {
    try {
      const value = valueOf(sim, this.program?.labels ?? [], text);
      if (!Number.isInteger(address) || address < 0 || address > 0xff) {
        throw new Error('Internal RAM is 00H-FFH.');
      }
      if (!Number.isInteger(value) || value < 0 || value > 0xff) {
        throw new Error(`${text.trim()} does not fit in a byte.`);
      }
      sim.writeIdata(address, value);
      this.rememberData(sim);
    } catch (error) {
      this.sendErrorResponse(
        response,
        3005,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    this.sendResponse(response);
    this.sendEvent(new InvalidatedEvent(['variables']));
  }

  private panelState(sim: Simulator): PanelState {
    // Between two run slices the serial output has not been shown yet.
    this.flushUart(sim);
    const snapshot = sim.snapshot();
    return {
      running: this.running,
      stops: this.stops,
      core: snapshot.core,
      pc: snapshot.pc,
      pcDigits: this.addressDigits,
      cycles: snapshot.cycles,
      megahertz: this.oscillatorMHz,
      idata: Array.from(snapshot.idata),
      sfr: Array.from(snapshot.sfr),
      pins: Array.from(snapshot.pins),
      portInputs: Array.from(snapshot.portInputs),
      extra: mcs251RegisterNames(snapshot).flatMap((name) => {
        const reg = readRegister(snapshot, name);
        return reg ? [{ name, value: reg.value, bits: reg.bits }] : [];
      }),
      uart: this.uartLog,
      uartTotal: this.uartTotal,
    };
  }

  private change(
    response: DebugProtocol.SetVariableResponse | DebugProtocol.SetExpressionResponse,
    target: string,
    value: string,
  ): void {
    if (!this.sim || !this.program) {
      this.sendErrorResponse(response, 3005, 'No program is loaded.');
      return;
    }
    if (this.running && target.trim().toUpperCase() === 'PC') {
      this.sendErrorResponse(response, 3006, 'Pause the program before moving where it executes.');
      return;
    }
    try {
      // A row's own text may end in a note, `0x80 (CY)`.
      const typed = /^\s*(\S+)\s+\([^()]*\)\s*$/.exec(value)?.[1] ?? value;
      response.body = { value: assign(this.sim, this.program.labels, target, typed) };
      this.rememberData(this.sim);
    } catch (error) {
      this.sendErrorResponse(
        response,
        3005,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    this.sendResponse(response);
    // Other rows may show the same storage (`ACC` and `PSW.P`, a port
    // and its pins), and `PC` is where the editor shows execution.
    this.sendEvent(new InvalidatedEvent(['variables', 'stacks']));
  }

  /** What the Debug Console takes besides an expression: `uart TEXT`
   * sends to the serial port; `NAME = EXPR` and `NAME op= EXPR`
   * (`R1 ^= 0b1`, `R1 = ~R1`) change a value. */
  private command(text: string): string | undefined {
    if (!this.sim || !this.program) {
      return undefined;
    }
    const uart = /^uart\s(.*)$/is.exec(text);
    if (uart) {
      this.sim.sendUart(uart[1]!);
      this.afterInput(this.sim);
      return `sent ${uart[1]!.length} byte(s)`;
    }
    const assignment = parseAssignment(text);
    if (assignment) {
      const value = assign(this.sim, this.program.labels, assignment.target, assignment.expression);
      this.rememberData(this.sim);
      this.sendEvent(new InvalidatedEvent(['variables', 'stacks']));
      return value;
    }
    return undefined;
  }

  protected override evaluateRequest(
    response: DebugProtocol.EvaluateResponse,
    args: DebugProtocol.EvaluateArguments,
  ): void {
    if (args.context === 'repl') {
      try {
        const done = this.command(args.expression.trim());
        if (done !== undefined) {
          response.body = { result: done, variablesReference: 0 };
          this.sendResponse(response);
          return;
        }
      } catch (error) {
        this.sendErrorResponse(
          response,
          3005,
          error instanceof Error ? error.message : String(error),
        );
        return;
      }
    }
    const result =
      this.sim && this.program
        ? show(this.sim, this.program.labels, args.expression, args.context)
        : undefined;
    if (result === undefined) {
      // Not one name: an expression, for Watch and the Debug Console.
      const computed = args.context === 'hover' ? undefined : this.compute(args.expression);
      if (computed !== undefined) {
        response.body = { result: computed, variablesReference: 0 };
        this.sendResponse(response);
        return;
      }
      // Hovers ask about every word; VS Code shows nothing for a failed
      // hover evaluation, so this text is only seen in Watch/Console.
      this.sendErrorResponse(
        response,
        3004,
        this.computeError ?? `Not a register, label or address: ${args.expression}`,
      );
      return;
    }
    response.body = { result, variablesReference: 0 };
    this.sendResponse(response);
  }

  private computeError: string | undefined;

  /** An expression's value as hex and decimal, or `undefined` (with
   * `computeError` saying why) when it is not one. */
  private compute(expression: string): string | undefined {
    this.computeError = undefined;
    if (!this.sim || !this.program) {
      return undefined;
    }
    try {
      const value = valueOf(this.sim, this.program.labels, expression);
      const hex = value < 0 ? `-0x${(-value).toString(16)}` : `0x${value.toString(16)}`;
      return `${hex} (${value})`;
    } catch (error) {
      // One word that is no name reads better as the plain message.
      if (/[^\w.?$\s]/.test(expression)) {
        this.computeError = error instanceof Error ? error.message : String(error);
      }
      return undefined;
    }
  }

  protected override continueRequest(response: DebugProtocol.ContinueResponse): void {
    this.sendResponse(response);
    this.continueExecution();
  }

  protected override stepInRequest(response: DebugProtocol.StepInResponse): void {
    this.sendResponse(response);
    this.execute((sim) => {
      sim.step();
      return Promise.resolve(stopped('step'));
    });
  }

  /** "Jump to Cursor": the lines execution can be moved to. */
  protected override gotoTargetsRequest(
    response: DebugProtocol.GotoTargetsResponse,
    args: DebugProtocol.GotoTargetsArguments,
  ): void {
    const hit = this.program?.sourceMap.resolveBreakpoint(
      args.line,
      this.sourceMapFile(args.source.path ?? ''),
    );
    response.body = {
      targets: hit
        ? [
            {
              id: hit.address,
              label: address(hit.address, this.addressDigits),
              line: hit.line,
              instructionPointerReference: address(hit.address, this.addressDigits),
            },
          ]
        : [],
    };
    this.sendResponse(response);
  }

  protected override gotoRequest(
    response: DebugProtocol.GotoResponse,
    args: DebugProtocol.GotoArguments,
  ): void {
    if (!this.sim || this.running) {
      this.sendErrorResponse(response, 3006, 'Pause the program before moving where it executes.');
      return;
    }
    this.sim.setPc(args.targetId);
    this.sendResponse(response);
    this.sendEvent(stopped('goto'));
  }

  // ---- memory and disassembly ----

  protected override readMemoryRequest(
    response: DebugProtocol.ReadMemoryResponse,
    args: DebugProtocol.ReadMemoryArguments,
  ): void {
    const reference = parseMemoryReference(args.memoryReference);
    if (!this.sim || !reference) {
      this.sendErrorResponse(
        response,
        3007,
        `Not a memory of this machine: ${args.memoryReference}`,
      );
      return;
    }
    const start = reference.address + (args.offset ?? 0);
    const read = readMemory(this.sim, reference.space, start, args.count);
    response.body = {
      address: address(read.address, reference.space === 'code' ? this.addressDigits : 4),
      data: Buffer.from(read.data).toString('base64'),
      unreadableBytes: read.unreadable,
    };
    this.sendResponse(response);
  }

  protected override writeMemoryRequest(
    response: DebugProtocol.WriteMemoryResponse,
    args: DebugProtocol.WriteMemoryArguments,
  ): void {
    const reference = parseMemoryReference(args.memoryReference);
    if (!this.sim || !reference) {
      this.sendErrorResponse(
        response,
        3007,
        `Not a memory of this machine: ${args.memoryReference}`,
      );
      return;
    }
    try {
      const start = reference.address + (args.offset ?? 0);
      const data = Buffer.from(args.data, 'base64');
      response.body = { bytesWritten: writeMemory(this.sim, reference.space, start, data) };
      this.rememberData(this.sim);
    } catch (error) {
      this.sendErrorResponse(
        response,
        3007,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    this.sendResponse(response);
    this.sendEvent(new InvalidatedEvent(['variables']));
  }

  protected override disassembleRequest(
    response: DebugProtocol.DisassembleResponse,
    args: DebugProtocol.DisassembleArguments,
  ): void {
    const reference = parseMemoryReference(args.memoryReference);
    const { sim, program } = this;
    if (!sim || !program || reference?.space !== 'code') {
      this.sendErrorResponse(response, 3008, `Not a code address: ${args.memoryReference}`);
      return;
    }
    const end = program.bytes.length;
    this.listing ??= buildListing(sim, program.sourceMap, end);
    const starts = (this.itemStarts ??= new Set(
      Array.from(program.sourceMap.itemAddresses() as ArrayLike<number>),
    ));
    const rows = listingWindow(
      sim,
      this.listing,
      end,
      codeEnd(sim.core),
      reference.address + (args.offset ?? 0),
      args.instructionOffset ?? 0,
      args.instructionCount,
    );
    response.body = {
      instructions: rows.map((row): DebugProtocol.DisassembledInstruction => {
        if (!row) {
          return {
            address: address(0, this.addressDigits),
            instruction: '',
            presentationHint: 'invalid',
          };
        }
        // Only a row that starts an item of the source is on its line;
        // padding after it is not.
        const location = starts.has(row.address) ? program.sourceMap.locate(row.address) : null;
        const file = location ? (location.file ?? this.programPath) : undefined;
        return {
          address: address(row.address, this.addressDigits),
          instructionBytes: Array.from(row.bytes, (b) => b.toString(16).padStart(2, '0')).join(' '),
          instruction: row.text,
          ...(file && location
            ? { location: new Source(path.basename(file), file), line: location.line }
            : {}),
        };
      }),
    };
    this.sendResponse(response);
  }

  protected override setInstructionBreakpointsRequest(
    response: DebugProtocol.SetInstructionBreakpointsResponse,
    args: DebugProtocol.SetInstructionBreakpointsArguments,
  ): void {
    const addresses = args.breakpoints.map((bp) => {
      const reference = parseMemoryReference(bp.instructionReference);
      return reference?.space === 'code' ? reference.address + (bp.offset ?? 0) : undefined;
    });
    this.instructionBreakpoints = new Set(addresses.filter((a) => a !== undefined));
    this.syncBreakpoints();
    response.body = {
      breakpoints: addresses.map((a) => ({
        id: this.nextBreakpointId++,
        verified: a !== undefined && a >= 0 && a < codeEnd(this.sim?.core ?? 'classic'),
      })),
    };
    this.sendResponse(response);
  }

  // ---- data breakpoints ----

  protected override dataBreakpointInfoRequest(
    response: DebugProtocol.DataBreakpointInfoResponse,
    args: DebugProtocol.DataBreakpointInfoArguments,
  ): void {
    const storage =
      this.sim && this.program
        ? storageOf(this.sim.snapshot(), this.program.labels, args.name)
        : undefined;
    response.body = storage
      ? {
          // The name again, so that the breakpoint can be found in the
          // next session, where addresses may have moved.
          dataId: args.name.trim().toUpperCase(),
          description: `${args.name.trim()} changes`,
          accessTypes: ['write'],
          canPersist: true,
        }
      : { dataId: null, description: `${args.name} is not a byte or a bit of memory` };
    this.sendResponse(response);
  }

  protected override setDataBreakpointsRequest(
    response: DebugProtocol.SetDataBreakpointsResponse,
    args: DebugProtocol.SetDataBreakpointsArguments,
  ): void {
    const requested = args.breakpoints.map((bp): DataBreakpoint => ({
      id: this.nextBreakpointId++,
      name: bp.dataId,
      // Resolved by `syncDataBreakpoints`.
      storage: { space: 'idata', address: 0 },
      last: undefined,
    }));
    this.dataBreakpoints = requested;
    const found = this.syncDataBreakpoints();
    response.body = {
      breakpoints: requested.map((bp) =>
        found.has(bp)
          ? { id: bp.id, verified: true }
          : { id: bp.id, verified: false, message: `${bp.name} is not in this program.` },
      ),
    };
    this.sendResponse(response);
  }

  /** Places the watches for the data breakpoints that name something
   * this program has, and returns those. */
  private syncDataBreakpoints(): Set<DataBreakpoint> {
    const found = new Set<DataBreakpoint>();
    const { sim, program } = this;
    if (!sim || !program) {
      return found;
    }
    const snapshot = sim.snapshot();
    for (const bp of this.dataBreakpoints) {
      const storage = storageOf(snapshot, program.labels, bp.name);
      if (storage) {
        bp.storage = storage;
        found.add(bp);
      }
    }
    this.dataBreakpoints = this.dataBreakpoints.filter((bp) => found.has(bp));
    sim.setWatches(this.dataBreakpoints.map((bp) => watchOf(bp.storage)));
    this.rememberData(sim);
    return found;
  }

  private dataValue(sim: Simulator, bp: DataBreakpoint): number | undefined {
    return readStorage(sim.snapshot(), bp.storage, (at) => sim.readXdata(at, 1)[0] ?? 0);
  }

  /** Takes the current values as the ones a change is measured from. */
  private rememberData(sim: Simulator): void {
    for (const bp of this.dataBreakpoints) {
      bp.last = this.dataValue(sim, bp);
    }
    sim.changedWatch();
  }

  /** A watched byte changed: the stop for it, or `undefined` when no
   * data breakpoint's own value did (another bit of the byte). */
  private atDataChange(sim: Simulator): DebugProtocol.StoppedEvent | undefined {
    const changes: string[] = [];
    const ids: number[] = [];
    for (const bp of this.dataBreakpoints) {
      const now = this.dataValue(sim, bp);
      if (now !== bp.last) {
        const show = (value: number | undefined): string =>
          value === undefined
            ? '?'
            : bp.storage.space === 'bit'
              ? String(value)
              : address(value, 2);
        changes.push(`${bp.name} changed from ${show(bp.last)} to ${show(now)}`);
        ids.push(bp.id);
        bp.last = now;
      }
    }
    if (changes.length === 0) {
      return undefined;
    }
    const event = stopped('data breakpoint', changes.join('; '));
    event.body.hitBreakpointIds = ids;
    return event;
  }

  /** Runs a call to its return; any other instruction is one step. */
  protected override nextRequest(response: DebugProtocol.NextResponse): void {
    this.sendResponse(response);
    this.execute((sim) => {
      const [instruction] = sim.disassemble(sim.pc, 1);
      if (!instruction || !CALL.test(instruction.text)) {
        sim.step();
        return Promise.resolve(stopped('step'));
      }
      const returnAddress = instruction.address + instruction.bytes.length;
      const sp = sim.sp;
      return this.stepUntil(sim, 'Step Over', () => sim.pc === returnAddress && sim.sp <= sp);
    });
  }

  protected override stepOutRequest(response: DebugProtocol.StepOutResponse): void {
    this.sendResponse(response);
    this.execute((sim) => {
      // The routine's own return is the return instruction that leaves
      // SP below where it is now. A POP alone may do that too, and a
      // return from a nested call or an interrupt does not.
      const sp = sim.sp;
      let returning = false;
      return this.stepUntil(
        sim,
        'Step Out',
        () => returning && sim.sp < sp,
        () => {
          const [first, second] = sim.readCode(sim.pc, 2);
          returning = first === RET || first === RETI || (first === ESCAPE && second === ERET);
        },
      );
    });
  }

  protected override pauseRequest(response: DebugProtocol.PauseResponse): void {
    this.pauseRequested = true;
    this.sendResponse(response);
  }

  protected override disconnectRequest(response: DebugProtocol.DisconnectResponse): void {
    this.release();
    this.sendResponse(response);
  }

  // ---- breakpoints ----

  /** The source map's name for a file: `null` for the program itself,
   * otherwise its absolute path (a file that is not part of the program
   * simply has no lines there). */
  private sourceMapFile(sourcePath: string): string | null {
    return samePath(sourcePath, this.programPath) ? null : path.resolve(sourcePath);
  }

  private resolve(sourcePath: string, bp: RequestedBreakpoint): DebugProtocol.Breakpoint {
    if (!this.program) {
      return { id: bp.id, verified: false, line: bp.line };
    }
    const hit = this.program.sourceMap.resolveBreakpoint(bp.line, this.sourceMapFile(sourcePath));
    if (hit && bp.problem) {
      return { id: bp.id, verified: false, line: hit.line, message: bp.problem };
    }
    return hit
      ? { id: bp.id, verified: true, line: hit.line }
      : {
          id: bp.id,
          verified: false,
          line: bp.line,
          message: 'No code of the program being debugged at or after this line.',
        };
  }

  private syncBreakpoints(): void {
    const at = new Map<number, RequestedBreakpoint[]>();
    if (this.program) {
      for (const [sourcePath, requested] of this.breakpoints) {
        const file = this.sourceMapFile(sourcePath);
        for (const bp of requested) {
          const hit = this.program.sourceMap.resolveBreakpoint(bp.line, file);
          if (hit && !bp.problem) {
            at.set(hit.address, [...(at.get(hit.address) ?? []), bp]);
          }
        }
      }
    }
    this.breakpointsAt = at;
    this.sim?.setBreakpoints([...at.keys(), ...this.instructionBreakpoints]);
  }

  /**
   * Execution is on an address with a breakpoint: the stop for it, or
   * `undefined` when every breakpoint there says to go on (a condition
   * that does not hold, a hit count not reached, a logpoint).
   */
  private atBreakpoint(sim: Simulator): DebugProtocol.StoppedEvent | undefined {
    const pc = sim.pc;
    const ids: number[] = [];
    for (const bp of this.breakpointsAt.get(pc) ?? []) {
      const outcome = reach(bp, bp.hits, this.ruleHost(sim));
      if (outcome.output !== undefined) {
        this.sendEvent(new OutputEvent(`${outcome.output}\n`, 'console'));
      }
      if (outcome.stop) {
        ids.push(bp.id);
      }
    }
    // A line breakpoint here has logged and counted above either way.
    if (this.instructionBreakpoints.has(pc)) {
      return stopped('instruction breakpoint');
    }
    if (ids.length === 0) {
      return undefined;
    }
    const event = stopped('breakpoint');
    event.body.hitBreakpointIds = ids;
    return event;
  }

  /**
   * An instruction has just run (or execution is about to start): the
   * stop for a data breakpoint whose value changed, if `watched` says a
   * watched byte did, or for a breakpoint on the address now reached.
   * Both are looked at, so that a breakpoint's count and log message
   * are not lost when the data breakpoint is what stops.
   */
  private arrive(sim: Simulator, watched: boolean): DebugProtocol.StoppedEvent | undefined {
    const data = watched ? this.atDataChange(sim) : undefined;
    const here = this.hasBreakpoint(sim.pc) ? this.atBreakpoint(sim) : undefined;
    return data ?? here;
  }

  /** After something the debugger did from outside that the program
   * can see as its own input (a byte on the serial port): stops for a
   * data breakpoint on what it changed. */
  private afterInput(sim: Simulator): void {
    if (this.dataBreakpoints.length === 0 || sim.changedWatch() < 0) {
      return;
    }
    const event = this.atDataChange(sim);
    if (!event) {
      return;
    }
    if (this.running) {
      this.pendingStop = event;
    } else {
      this.sendEvent(event);
    }
  }

  private hasBreakpoint(address: number): boolean {
    return this.breakpointsAt.has(address) || this.instructionBreakpoints.has(address);
  }

  private ruleHost(sim: Simulator): RuleHost {
    const labels = this.program?.labels ?? [];
    return {
      value: (expression) => valueOf(sim, labels, expression),
      text: (expression) => {
        const shown = show(sim, labels, expression, 'watch');
        return shown ?? address(valueOf(sim, labels, expression), 2);
      },
    };
  }

  // ---- scopes ----

  private get addressDigits(): number {
    return this.sim?.core === 'mcs251' ? 6 : 4;
  }

  private scopesOf(sim: Simulator, program: AssembleResult): ScopeDefinition[] {
    const ofSnapshot =
      (build: (snapshot: ReturnType<Simulator['snapshot']>) => DebugProtocol.Variable[]) =>
      (machine: Simulator) =>
        build(machine.snapshot());
    const scopes: ScopeDefinition[] = [
      {
        name: 'Registers',
        build: (machine) => {
          const snapshot = machine.snapshot();
          return [...registersScope(snapshot), ...timingVariables(snapshot, this.oscillatorMHz)];
        },
      },
      { name: 'R0-R7 (active bank)', build: ofSnapshot(bankRegistersScope) },
    ];
    if (program.labels.some(isStored)) {
      scopes.push({
        name: 'Symbols',
        build: (machine) =>
          symbolsScope(
            machine.snapshot(),
            program.labels,
            (at) => machine.readXdata(at, 1)[0] ?? 0,
          ),
      });
    }
    scopes.push(
      { name: 'Ports', build: ofSnapshot(portsScope) },
      { name: 'Peripherals', build: ofSnapshot(peripheralsScope) },
    );
    if (sim.core === 'mcs251') {
      scopes.push({
        name: 'MCS-251 Registers (Rm/WRj/DRk)',
        build: ofSnapshot(mcs251RegistersScope),
      });
    }
    scopes.push({ name: 'Memory', build: memoryScope });
    return scopes;
  }

  // ---- execution ----

  /** Starts `run` unless something is already running. A throw or
   * rejection ends the session instead of leaving it hung. */
  private execute(run: (sim: Simulator) => Promise<DebugProtocol.StoppedEvent | undefined>): void {
    const sim = this.sim;
    if (!sim || this.running) {
      return;
    }
    this.running = true;
    this.pauseRequested = false;
    this.pendingStop = undefined;
    // A value the user changed while stopped is not the program's doing.
    this.rememberData(sim);
    new Promise<DebugProtocol.StoppedEvent | undefined>((resolve) => resolve(run(sim))).then(
      (event) => {
        // `undefined` or a replaced simulator: the session ended meanwhile.
        if (event && this.sim === sim) {
          this.running = false;
          this.flushUart(sim);
          this.sendEvent(event);
        }
      },
      (error: unknown) => this.fail(error),
    );
  }

  private continueExecution(): void {
    this.execute(async (sim) => {
      for (;;) {
        // Continuing from a breakpoint is fine: `run` always executes
        // the instruction it is stopped on.
        const { stopped: why } = sim.run({ instructions: this.limits.continueSlice });
        const event = why === 'budget' ? undefined : this.arrive(sim, why === 'watch');
        if (event) {
          return event;
        }
        this.flushUart(sim);
        await yieldToEventLoop();
        if (this.sim !== sim) {
          return undefined;
        }
        if (this.pendingStop) {
          return this.pendingStop;
        }
        if (this.pauseRequested) {
          return stopped('pause');
        }
      }
    });
  }

  /** Shows what the program sent on its serial port in the Debug Console. */
  private flushUart(sim: Simulator): void {
    const bytes = sim.takeUartOutput();
    if (bytes.length > 0) {
      const text = String.fromCharCode(...bytes);
      this.uartLog = (this.uartLog + text).slice(-UART_LOG_LENGTH);
      this.uartTotal += text.length;
      this.sendEvent(new OutputEvent(text, 'stdout'));
    }
  }

  private async stepUntil(
    sim: Simulator,
    what: string,
    done: () => boolean,
    before?: () => void,
  ): Promise<DebugProtocol.StoppedEvent | undefined> {
    const { stepSlice, maxStepInstructions } = this.limits;
    for (let executed = 1; executed <= maxStepInstructions; executed++) {
      before?.();
      sim.step();
      if (done()) {
        return stopped('step');
      }
      const event = this.arrive(sim, this.dataBreakpoints.length > 0 && sim.changedWatch() >= 0);
      if (event) {
        return event;
      }
      if (executed % stepSlice === 0) {
        await yieldToEventLoop();
        if (this.sim !== sim) {
          return undefined;
        }
        if (this.pendingStop) {
          return this.pendingStop;
        }
        if (this.pauseRequested) {
          return stopped('pause');
        }
      }
    }
    const message = `${what} did not finish within ${maxStepInstructions.toLocaleString('en-US')} instructions; paused.`;
    this.sendEvent(new OutputEvent(`${message}\n`, 'console'));
    return stopped('pause', message);
  }

  private fail(error: unknown): void {
    const message = `The simulator stopped unexpectedly: ${error instanceof Error ? error.message : String(error)}`;
    this.release();
    this.sendEvent(new OutputEvent(`${message}\n`, 'stderr'));
    this.host.showError(message);
    this.sendEvent(new TerminatedEvent());
  }

  /** Frees the wasm machine. Running loops notice and stop. */
  private release(): void {
    this.running = false;
    this.sim?.dispose();
    this.sim = undefined;
  }
}
