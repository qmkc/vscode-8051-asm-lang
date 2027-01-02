import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { DebugProtocol } from '@vscode/debugprotocol';
import type { Runtime } from '@mcs-runtime/core';

import { McsDebugSession, type DebugHost, type SessionLimits } from '../debug/debugSession';
import type { PanelState } from '../panel/view';
import { rt } from './testRuntime';

const MAIN = [
  '        ORG 0', // 1
  'START:  MOV A,#1', // 2
  '        LCALL SUB', // 3
  '        INC A', // 4
  'LOOP:   SJMP LOOP', // 5
  '$INCLUDE (sub.inc)', // 6
  '        END', // 7
].join('\n');
const SUB = ['; a subroutine', 'SUB:    NOP', '        NOP', '        RET'].join('\n');

/** Drives a session over DAP messages, as VS Code's inline adapter does. */
class Client {
  readonly showErrors: string[] = [];
  readonly open = new Map<string, string>();
  readonly session: McsDebugSession;
  private seq = 1;
  private readonly responses = new Map<number, (response: DebugProtocol.Response) => void>();
  private readonly events: DebugProtocol.Event[] = [];
  private waiting: (() => void) | undefined;

  constructor(runtime: Runtime, root: string, limits: Partial<SessionLimits> = {}) {
    const host: DebugHost = {
      openDocumentText: (p) => this.open.get(p),
      workspaceRootOf: () => root,
      showError: (message) => this.showErrors.push(message),
    };
    this.session = new McsDebugSession(runtime, host, limits);
    this.session.onDidSendMessage((raw) => {
      const message = raw as DebugProtocol.ProtocolMessage;
      if (message.type === 'response') {
        const response = message as DebugProtocol.Response;
        this.responses.get(response.request_seq)?.(response);
        this.responses.delete(response.request_seq);
      } else {
        this.events.push(message as DebugProtocol.Event);
        this.waiting?.();
      }
    });
  }

  request(command: string, args: object = {}): Promise<DebugProtocol.Response> {
    const seq = this.seq++;
    return new Promise((resolve) => {
      this.responses.set(seq, resolve);
      const request: DebugProtocol.Request = { seq, type: 'request', command, arguments: args };
      this.session.handleMessage(request);
    });
  }

  /** Whether an event of this name has arrived and not been taken. */
  has(name: string): boolean {
    return this.events.some((e) => e.event === name);
  }

  /** Takes the oldest untaken event of this name, waiting for it. */
  async event(name: string): Promise<DebugProtocol.Event> {
    const deadline = Date.now() + 5000;
    for (;;) {
      const index = this.events.findIndex((e) => e.event === name);
      if (index !== -1) {
        return this.events.splice(index, 1)[0];
      }
      const left = deadline - Date.now();
      assert.ok(left > 0, `timed out waiting for the '${name}' event`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.waiting = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  async stoppedReason(): Promise<string> {
    return ((await this.event('stopped')) as DebugProtocol.StoppedEvent).body.reason;
  }

  async frame(): Promise<DebugProtocol.StackFrame> {
    const response = (await this.request('stackTrace', {
      threadId: 1,
    })) as DebugProtocol.StackTraceResponse;
    return response.body.stackFrames[0];
  }

  setBreakpoints(file: string, lines: number[]): Promise<DebugProtocol.Breakpoint[]> {
    return this.request('setBreakpoints', {
      source: { path: file },
      breakpoints: lines.map((line) => ({ line })),
    }).then((r) => (r as DebugProtocol.SetBreakpointsResponse).body.breakpoints);
  }

  /** initialize + launch + configurationDone, up to the entry stop. */
  async launch(program: string, breakpoints: Record<string, number[]> = {}): Promise<void> {
    await this.request('initialize', { adapterID: 'mcsasm' });
    const response = await this.request('launch', { program });
    assert.ok(response.success, response.message);
    await this.event('initialized');
    for (const [file, lines] of Object.entries(breakpoints)) {
      await this.setBreakpoints(file, lines);
    }
    await this.request('configurationDone');
    assert.strictEqual(await this.stoppedReason(), 'entry');
  }
}

suite('debug session', () => {
  let dir = '';
  let main = '';
  let sub = '';
  let client: Client | undefined;

  function start(limits: Partial<SessionLimits> = {}, runtime: Runtime = rt): Client {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcsasm-dbg-')));
    main = path.join(dir, 'main.a51');
    sub = path.join(dir, 'sub.inc');
    fs.writeFileSync(main, MAIN);
    fs.writeFileSync(sub, SUB);
    client = new Client(runtime, dir, limits);
    return client;
  }

  teardown(() => {
    client?.session.dispose();
    client = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('initialized is sent by launch, once the program is loaded, not by initialize', async () => {
    const c = start();
    await c.request('initialize', { adapterID: 'mcsasm' });
    assert.strictEqual(c.has('initialized'), false);
    assert.ok((await c.request('launch', { program: main })).success);
    assert.strictEqual(c.has('initialized'), true);
    await c.request('configurationDone');
    assert.strictEqual(await c.stoppedReason(), 'entry');
    const frame = await c.frame();
    assert.strictEqual(frame.line, 2);
    assert.strictEqual(frame.source?.path, main);
  });

  test('breakpoints resolve per source file and report the line they moved to', async () => {
    const c = start();
    await c.launch(main);
    assert.deepStrictEqual(
      (await c.setBreakpoints(main, [1, 4, 7])).map((b) => [b.verified, b.line]),
      [
        [true, 2], // ORG has no code: slides to the next line that does
        [true, 4],
        [false, 7], // nothing at or after END
      ],
    );
    assert.deepStrictEqual(
      (await c.setBreakpoints(sub, [1, 4])).map((b) => [b.verified, b.line]),
      [
        [true, 2],
        [true, 4],
      ],
    );
    const [other] = await c.setBreakpoints(path.join(dir, 'other.a51'), [2]);
    assert.strictEqual(other.verified, false);
  });

  test('a breakpoint in another file does not stop the program', async () => {
    const c = start();
    // Line 2 of an unrelated file must not become line 2 of the program.
    await c.launch(main, { [path.join(dir, 'other.a51')]: [4], [main]: [5] });
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    assert.strictEqual((await c.frame()).line, 5);
  });

  test('breakpoints set before launch are resolved when the program loads', async () => {
    const c = start();
    await c.request('initialize', { adapterID: 'mcsasm' });
    const [early] = await c.setBreakpoints(sub, [1]);
    assert.strictEqual(early.verified, false);
    await c.request('launch', { program: main, stopOnEntry: false });
    const changed = (await c.event('breakpoint')) as DebugProtocol.BreakpointEvent;
    assert.deepStrictEqual(
      [changed.body.breakpoint.id, changed.body.breakpoint.verified, changed.body.breakpoint.line],
      [early.id, true, 2],
    );
    await c.request('configurationDone');
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
  });

  test('continue runs in slices, stops at a breakpoint in an included file, and resumes past it', async () => {
    const c = start({ continueSlice: 1 });
    await c.launch(main, { [sub]: [3] });
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    const frame = await c.frame();
    assert.deepStrictEqual([frame.source?.path, frame.line], [sub, 3]);

    // From the breakpoint the program ends up spinning in LOOP forever;
    // Pause must still get through.
    await c.request('continue', { threadId: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(c.has('stopped'), false);
    await c.request('pause', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'pause');
    assert.strictEqual((await c.frame()).line, 5);
  });

  test('Step Over runs a call to its return; Step Out leaves the subroutine', async () => {
    const c = start();
    await c.launch(main);
    await c.request('stepIn', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'step');
    assert.strictEqual((await c.frame()).line, 3);

    await c.request('next', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'step');
    assert.strictEqual((await c.frame()).line, 4);

    await c.request('disconnect');
    const again = start();
    await again.launch(main);
    await again.request('stepIn', { threadId: 1 });
    await again.event('stopped');
    await again.request('stepIn', { threadId: 1 });
    await again.event('stopped');
    const inside = await again.frame();
    assert.deepStrictEqual([inside.source?.path, inside.line], [sub, 2]);
    await again.request('stepOut', { threadId: 1 });
    assert.strictEqual(await again.stoppedReason(), 'step');
    assert.strictEqual((await again.frame()).line, 4);
  });

  test('variables and expressions are answered while the program runs', async () => {
    const c = start();
    fs.writeFileSync(
      main,
      '        MOV 30H,#0\nLOOP:   INC 30H\n        INC A\n        SJMP LOOP\n',
    );
    await c.launch(main);
    await c.request('continue', { threadId: 1 });
    const read = async () => {
      const scopes = (await c.request('scopes', { frameId: 0 })) as DebugProtocol.ScopesResponse;
      const reference = scopes.body.scopes[0]!.variablesReference;
      const vars = (await c.request('variables', {
        variablesReference: reference,
      })) as DebugProtocol.VariablesResponse;
      const watch = (await c.request('evaluate', {
        expression: '30H',
        context: 'watch',
      })) as DebugProtocol.EvaluateResponse;
      assert.ok(watch.success, watch.message);
      return `${vars.body.variables.map((v) => v.value).join(' ')} | ${watch.body.result}`;
    };
    const first = await read();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await read();
    assert.notStrictEqual(first, second, 'the values move while it runs');
    assert.strictEqual(c.has('stopped'), false);
    await c.request('pause', { threadId: 1 });
    await c.event('stopped');
  });

  test('values can be changed, and the serial port is wired to the Debug Console', async () => {
    const c = start();
    // Echoes every received byte.
    fs.writeFileSync(
      main,
      [
        '        MOV SCON,#50H',
        'L:      JNB RI,L',
        '        MOV A,SBUF',
        '        CLR RI',
        '        MOV SBUF,A',
        'W:      JNB TI,W',
        '        CLR TI',
        '        SJMP L',
      ].join('\n') + '\n',
    );
    await c.launch(main);
    const set = (await c.request('setExpression', {
      expression: '30H',
      value: '0b1010',
    })) as DebugProtocol.SetExpressionResponse;
    assert.strictEqual(set.body.value, '0x0a');
    const bad = await c.request('setVariable', {
      variablesReference: 1,
      name: 'cycles',
      value: '0',
    });
    assert.strictEqual(bad.success, false);
    const repl = (await c.request('evaluate', {
      expression: 'P1.IN = 0xFE',
      context: 'repl',
    })) as DebugProtocol.EvaluateResponse;
    assert.strictEqual(repl.body.result, '0xfe');

    await c.request('continue', { threadId: 1 });
    // While it runs, too.
    const running = (await c.request('evaluate', {
      expression: '31H ^= 0b101',
      context: 'repl',
    })) as DebugProtocol.EvaluateResponse;
    assert.strictEqual(running.body.result, '0x05');
    const watch = (await c.request('evaluate', {
      expression: '[31H] << 1',
      context: 'watch',
    })) as DebugProtocol.EvaluateResponse;
    assert.strictEqual(watch.body.result, '0xa (10)');
    assert.strictEqual(c.has('stopped'), false);
    assert.ok((await c.request('mcsSendUart', { text: 'Hi' })).success);
    let text = '';
    while (text.length < 2) {
      const output = (await c.event('output')) as DebugProtocol.OutputEvent;
      if (output.body.category === 'stdout') {
        text += output.body.output;
      }
    }
    assert.strictEqual(text, 'Hi');
    await c.request('pause', { threadId: 1 });
    await c.event('stopped');
  });

  test('Step Out runs to the return, not to the first POP', async () => {
    const c = start();
    fs.writeFileSync(
      main,
      [
        '        LCALL WORK',
        '        NOP',
        'WORK:   PUSH ACC',
        '        MOV A,#5',
        '        POP ACC',
        '        NOP',
        '        RET',
      ].join('\n') + '\n',
    );
    await c.launch(main);
    await c.request('stepIn', { threadId: 1 });
    await c.event('stopped');
    await c.request('stepIn', { threadId: 1 });
    await c.event('stopped');
    assert.strictEqual((await c.frame()).line, 4);
    await c.request('stepOut', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'step');
    assert.strictEqual((await c.frame()).line, 2);
  });

  test('Step Over and Step Out stop at a breakpoint on the way', async () => {
    const c = start();
    await c.launch(main, { [sub]: [3] });
    await c.request('stepIn', { threadId: 1 });
    await c.event('stopped');
    await c.request('next', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    assert.strictEqual((await c.frame()).line, 3);
  });

  test('Step Out that never returns pauses at the limit instead of ending the session', async () => {
    const c = start({ maxStepInstructions: 300, stepSlice: 100 });
    await c.launch(main, { [main]: [5] });
    await c.request('continue', { threadId: 1 });
    await c.event('stopped');
    await c.setBreakpoints(main, []);

    await c.request('stepOut', { threadId: 1 });
    const stop = (await c.event('stopped')) as DebugProtocol.StoppedEvent;
    assert.strictEqual(stop.body.reason, 'pause');
    assert.match(stop.body.text ?? '', /Step Out did not finish within 300 instructions/);
    assert.strictEqual(c.has('terminated'), false);
    // Still usable afterwards.
    assert.strictEqual((await c.frame()).line, 5);
  });

  test('Step Over a call that never returns pauses at the limit too', async () => {
    const c = start({ maxStepInstructions: 300 });
    fs.writeFileSync(main, '        ORG 0\n        LCALL SPIN\n        NOP\nSPIN:   SJMP SPIN\n');
    await c.launch(main);
    await c.request('next', { threadId: 1 });
    const stop = (await c.event('stopped')) as DebugProtocol.StoppedEvent;
    assert.strictEqual(stop.body.reason, 'pause');
    assert.match(stop.body.text ?? '', /Step Over did not finish/);
    assert.strictEqual(c.has('terminated'), false);
  });

  test('launch assembles the open editor buffer, not the file on disk', async () => {
    const c = start();
    fs.writeFileSync(main, '        BOGUS\n');
    c.open.set(main, MAIN);
    c.open.set(sub, '; unsaved edit\n\nSUB:    RET\n');
    await c.launch(main, { [sub]: [1] });
    await c.request('continue', { threadId: 1 });
    await c.event('stopped');
    assert.strictEqual((await c.frame()).line, 3);
  });

  test('an assembly error fails the launch and lists the errors', async () => {
    const c = start();
    fs.writeFileSync(sub, 'SUB:    BOGUS\n');
    await c.request('initialize', { adapterID: 'mcsasm' });
    const response = await c.request('launch', { program: main });
    assert.strictEqual(response.success, false);
    const output = (await c.event('output')) as DebugProtocol.OutputEvent;
    assert.match(output.body.output, /^sub\.inc:1: .*BOGUS/);
    assert.strictEqual(c.has('initialized'), false);
  });

  test('a throw while running ends the session with an error instead of hanging', async () => {
    let disposed = 0;
    const broken: Runtime = Object.create(rt);
    broken.createSimulator = (core) => {
      const sim = rt.createSimulator(core);
      const dispose = sim.dispose.bind(sim);
      sim.run = () => {
        throw new Error('boom');
      };
      sim.dispose = () => {
        disposed++;
        dispose();
      };
      return sim;
    };
    const c = start({}, broken);
    await c.launch(main);
    await c.request('continue', { threadId: 1 });
    await c.event('terminated');
    assert.match(c.showErrors[0], /boom/);
    assert.strictEqual(c.has('stopped'), false);
    assert.ok(disposed >= 1);
  });

  test('disconnect while running frees the simulator and stops the run loop', async () => {
    const disposed: boolean[] = [];
    const tracking: Runtime = Object.create(rt);
    tracking.createSimulator = (core) => {
      const sim = rt.createSimulator(core);
      const dispose = sim.dispose.bind(sim);
      sim.dispose = () => {
        disposed.push(true);
        dispose();
      };
      return sim;
    };
    const c = start({ continueSlice: 10 }, tracking);
    await c.launch(main);
    await c.request('continue', { threadId: 1 });
    assert.ok((await c.request('disconnect')).success);
    assert.ok(disposed.length >= 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(c.has('stopped'), false);
    assert.strictEqual(c.has('terminated'), false);
    assert.deepStrictEqual(c.showErrors, []);
  });
  const COUNTER = [
    'COUNT   DATA 30H', // 1
    'FLAG    BIT 20H.1', // 2
    '        ORG 0', // 3
    '        MOV COUNT,#0', // 4
    'LOOP:   INC COUNT', // 5
    '        MOV A,COUNT', // 6
    '        CJNE A,#3,NEXT', // 7
    '        SETB FLAG', // 8
    'NEXT:   SJMP LOOP', // 9
  ].join('\n');

  async function evaluate(c: Client, expression: string, context = 'watch'): Promise<string> {
    const response = (await c.request('evaluate', {
      expression,
      context,
    })) as DebugProtocol.EvaluateResponse;
    assert.ok(response.success, response.message);
    return response.body.result;
  }

  async function lineBreakpoints(
    c: Client,
    breakpoints: DebugProtocol.SourceBreakpoint[],
  ): Promise<DebugProtocol.Breakpoint[]> {
    const response = (await c.request('setBreakpoints', {
      source: { path: main },
      breakpoints,
    })) as DebugProtocol.SetBreakpointsResponse;
    return response.body.breakpoints;
  }

  test('a conditional breakpoint stops only when its condition holds', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    await lineBreakpoints(c, [{ line: 6, condition: 'COUNT == 3 && !FLAG' }]);
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    assert.strictEqual(await evaluate(c, 'COUNT'), '0x03');
  });

  test('a hit count skips the first hits, and a bad one is reported', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    const [bad] = await lineBreakpoints(c, [{ line: 6, hitCondition: 'often' }]);
    assert.strictEqual(bad!.verified, false);
    assert.match(bad!.message ?? '', /Not a hit count/);
    await lineBreakpoints(c, [{ line: 6, hitCondition: '%4' }]);
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    assert.strictEqual(await evaluate(c, 'COUNT'), '0x04');
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    assert.strictEqual(await evaluate(c, 'COUNT'), '0x08');
  });

  test('a logpoint prints its message and does not stop', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    await lineBreakpoints(c, [
      { line: 6, logMessage: 'count is {COUNT}, twice {COUNT * 2}, {NOPE}' },
      { line: 8 },
    ]);
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    const lines: string[] = [];
    while (c.has('output')) {
      lines.push(((await c.event('output')) as DebugProtocol.OutputEvent).body.output);
    }
    assert.strictEqual(lines.length, 3);
    assert.match(lines[0]!, /^count is 0x01, twice 0x02, \{NOPE: /);
    assert.match(lines[2]!, /^count is 0x03, twice 0x06/);
  });

  test('a condition that cannot be evaluated stops and says why', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    await lineBreakpoints(c, [{ line: 6, condition: 'NOPE > 1' }]);
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    const output = (await c.event('output')) as DebugProtocol.OutputEvent;
    assert.match(output.body.output, /Breakpoint condition "NOPE > 1"/);
  });

  test('a data breakpoint stops after the instruction that changes the value', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    const info = (await c.request('dataBreakpointInfo', {
      name: 'flag',
    })) as DebugProtocol.DataBreakpointInfoResponse;
    assert.strictEqual(info.body.dataId, 'FLAG');
    const none = (await c.request('dataBreakpointInfo', {
      name: 'LOOP',
    })) as DebugProtocol.DataBreakpointInfoResponse;
    assert.strictEqual(none.body.dataId, null);
    const set = (await c.request('setDataBreakpoints', {
      breakpoints: [{ dataId: 'FLAG' }, { dataId: 'GONE' }],
    })) as DebugProtocol.SetDataBreakpointsResponse;
    assert.deepStrictEqual(
      set.body.breakpoints.map((b) => b.verified),
      [true, false],
    );
    // Changing it by hand is not the program changing it.
    await evaluate(c, '20H = 0x01', 'repl');
    await c.request('continue', { threadId: 1 });
    const stop = (await c.event('stopped')) as DebugProtocol.StoppedEvent;
    assert.strictEqual(stop.body.reason, 'data breakpoint');
    assert.strictEqual(stop.body.text, 'FLAG changed from 0 to 1');
    assert.strictEqual((await c.frame()).line, 9, 'stopped after SETB FLAG');
    assert.strictEqual(await evaluate(c, 'COUNT'), '0x03');

    // Also while stepping over a call, and for a whole byte.
    await c.request('setDataBreakpoints', { breakpoints: [{ dataId: 'COUNT' }] });
    await c.request('continue', { threadId: 1 });
    const next = (await c.event('stopped')) as DebugProtocol.StoppedEvent;
    assert.strictEqual(next.body.text, 'COUNT changed from 0x03 to 0x04');
  });

  test("the program's symbols are a scope, and memory can be read and written", async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    const scopes = (await c.request('scopes', { frameId: 0 })) as DebugProtocol.ScopesResponse;
    assert.deepStrictEqual(
      scopes.body.scopes.map((s) => s.name),
      ['Registers', 'R0-R7 (active bank)', 'Symbols', 'Ports', 'Peripherals', 'Memory'],
    );
    await evaluate(c, 'COUNT = 0x5A', 'repl');
    const symbols = (await c.request('variables', {
      variablesReference: scopes.body.scopes[2]!.variablesReference,
    })) as DebugProtocol.VariablesResponse;
    assert.deepStrictEqual(
      symbols.body.variables.map((v) => [v.name, v.value, v.memoryReference]),
      [
        ['COUNT', '0x5a', 'idata:30'],
        ['FLAG', '0', 'idata:20'],
      ],
    );
    const read = (await c.request('readMemory', {
      memoryReference: 'idata:30',
      offset: -1,
      count: 3,
    })) as DebugProtocol.ReadMemoryResponse;
    assert.strictEqual(read.body!.address, '0x002f');
    assert.deepStrictEqual([...Buffer.from(read.body!.data!, 'base64')], [0, 0x5a, 0]);
    const edge = (await c.request('readMemory', {
      memoryReference: 'idata:fe',
      count: 4,
    })) as DebugProtocol.ReadMemoryResponse;
    assert.strictEqual(edge.body!.unreadableBytes, 2);
    const write = (await c.request('writeMemory', {
      memoryReference: 'idata:30',
      offset: 1,
      data: Buffer.from([1, 2]).toString('base64'),
    })) as DebugProtocol.WriteMemoryResponse;
    assert.strictEqual(write.body!.bytesWritten, 2);
    assert.strictEqual(await evaluate(c, '32H'), '0x02');
    const code = (await c.request('readMemory', {
      memoryReference: 'code:0',
      count: 3,
    })) as DebugProtocol.ReadMemoryResponse;
    assert.deepStrictEqual([...Buffer.from(code.body!.data!, 'base64')], [0x75, 0x30, 0x00]);
    assert.strictEqual(
      (await c.request('writeMemory', { memoryReference: 'code:0', data: 'AA==' })).success,
      false,
    );
  });

  test('disassembly lines up with the source, before and after the address asked for', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    const frame = await c.frame();
    assert.strictEqual(frame.instructionPointerReference, '0x0000');
    const response = (await c.request('disassemble', {
      memoryReference: '0x0003',
      instructionOffset: -2,
      instructionCount: 5,
    })) as DebugProtocol.DisassembleResponse;
    const rows = response.body!.instructions;
    assert.deepStrictEqual(
      rows.map((r) => [r.address, r.instructionBytes, r.line, r.presentationHint]),
      [
        ['0x0000', undefined, undefined, 'invalid'],
        ['0x0000', '75 30 00', 4, undefined],
        ['0x0003', '05 30', 5, undefined],
        ['0x0005', 'e5 30', 6, undefined],
        ['0x0007', 'b4 03 02', 7, undefined],
      ],
    );
    assert.match(rows[2]!.instruction, /^INC /);
    // Past the program, memory is listed as it is.
    const tail = (await c.request('disassemble', {
      memoryReference: '0x0005',
      instructionOffset: 3,
      instructionCount: 3,
    })) as DebugProtocol.DisassembleResponse;
    assert.deepStrictEqual(
      tail.body!.instructions.map((r) => r.address),
      ['0x000c', '0x000e', '0x000f'],
    );
    assert.strictEqual(tail.body!.instructions[2]!.instruction, 'NOP');
  });

  test('an instruction breakpoint stops at its address, and Jump to Cursor moves the PC', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    await c.request('setInstructionBreakpoints', {
      breakpoints: [{ instructionReference: '0x0003', offset: 2 }],
    });
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'instruction breakpoint');
    assert.strictEqual((await c.frame()).line, 6);

    const targets = (await c.request('gotoTargets', {
      source: { path: main },
      line: 8,
    })) as DebugProtocol.GotoTargetsResponse;
    assert.strictEqual(targets.body.targets.length, 1);
    await c.request('goto', { threadId: 1, targetId: targets.body.targets[0]!.id });
    assert.strictEqual(await c.stoppedReason(), 'goto');
    assert.strictEqual((await c.frame()).line, 8);
    assert.strictEqual(await evaluate(c, 'PC = 0', 'repl'), '0x0000');
    assert.strictEqual((await c.frame()).line, 4);
  });

  test('launch options pick the core and the crystal', async () => {
    const c = start();
    fs.writeFileSync(main, '        NOP\n        NOP\n        SJMP $\n');
    await c.request('initialize', { adapterID: 'mcsasm' });
    const launched = await c.request('launch', { program: main, core: 'mcs251', oscillatorMHz: 6 });
    assert.ok(launched.success, launched.message);
    await c.event('initialized');
    await c.request('configurationDone');
    await c.event('stopped');
    const scopes = (await c.request('scopes', { frameId: 0 })) as DebugProtocol.ScopesResponse;
    assert.ok(scopes.body.scopes.some((s) => s.name.startsWith('MCS-251')));
    await c.request('stepIn', { threadId: 1 });
    await c.event('stopped');
    const registers = (await c.request('variables', {
      variablesReference: 1,
    })) as DebugProtocol.VariablesResponse;
    const row = (name: string) => registers.body.variables.find((v) => v.name === name)?.value;
    assert.strictEqual(row('cycles'), '1');
    assert.strictEqual(row('time'), '2 us');
    assert.strictEqual(await evaluate(c, 'WR4 = 0x1234', 'repl'), '0x1234');
    assert.strictEqual(await evaluate(c, 'R5'), '0x34');
    assert.strictEqual(await evaluate(c, 'DR8 = 0x01020304', 'repl'), '0x01020304');
    assert.strictEqual(await evaluate(c, 'R11'), '0x04');
  });
  test('a breakpoint is not skipped when a watched byte changes just before it', async () => {
    const c = start();
    fs.writeFileSync(
      main,
      [
        '        MOV 20H,#0',
        '        SETB 20H.1',
        '        NOP',
        '        SETB 20H.0',
        'E:      SJMP E',
      ].join('\n'),
    );
    await c.launch(main, { [main]: [3] });
    await c.request('setDataBreakpoints', { breakpoints: [{ dataId: '20H.0' }] });
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    assert.strictEqual((await c.frame()).line, 3);
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'data breakpoint');
  });

  test('without stopOnEntry a breakpoint on the first instruction still stops', async () => {
    const c = start();
    fs.writeFileSync(main, '        MOV A,#7\nL:      INC A\n        SJMP L\n');
    await c.request('initialize', { adapterID: 'mcsasm' });
    await c.request('launch', { program: main, stopOnEntry: false });
    await c.event('initialized');
    await c.setBreakpoints(main, [1]);
    await c.request('configurationDone');
    assert.strictEqual(await c.stoppedReason(), 'breakpoint');
    assert.strictEqual(await evaluate(c, 'A'), '0x00');
  });

  test('hit counts survive the editor sending the breakpoints again', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    await lineBreakpoints(c, [{ line: 6, hitCondition: '3' }]);
    await c.request('continue', { threadId: 1 });
    await c.event('stopped');
    assert.strictEqual(await evaluate(c, 'COUNT'), '0x03');
    await lineBreakpoints(c, [{ line: 6, hitCondition: '3' }, { line: 4 }]);
    await c.request('continue', { threadId: 1 });
    await c.event('stopped');
    assert.strictEqual(await evaluate(c, 'COUNT'), '0x04');
    // A changed rule starts counting again.
    await lineBreakpoints(c, [{ line: 6, hitCondition: '2' }]);
    await c.request('continue', { threadId: 1 });
    await c.event('stopped');
    assert.strictEqual(await evaluate(c, 'COUNT'), '0x06');
  });

  test('a logpoint still logs where an instruction breakpoint stops', async () => {
    const c = start();
    fs.writeFileSync(main, COUNTER);
    await c.launch(main);
    await lineBreakpoints(c, [{ line: 6, logMessage: 'at {COUNT}' }]);
    await c.request('setInstructionBreakpoints', {
      breakpoints: [{ instructionReference: '0x0005' }],
    });
    await c.request('continue', { threadId: 1 });
    assert.strictEqual(await c.stoppedReason(), 'instruction breakpoint');
    const output = (await c.event('output')) as DebugProtocol.OutputEvent;
    assert.strictEqual(output.body.output, 'at 0x01\n');
  });

  test('the Machine panel reads the whole machine, stopped or running', async () => {
    const c = start();
    fs.writeFileSync(
      main,
      [
        '        MOV SCON,#50H',
        '        MOV P1,#0A5H',
        '        MOV 30H,#7',
        '        MOV SBUF,#41H',
        'E:      SJMP E',
      ].join('\n'),
    );
    await c.launch(main);
    const read = async () => (await c.request('mcsPanel')).body as PanelState;
    const entry = await read();
    assert.strictEqual(entry.running, false);
    assert.strictEqual(entry.core, 'classic');
    assert.strictEqual(entry.idata.length, 256);
    assert.strictEqual(entry.sfr.length, 128);
    assert.deepStrictEqual(entry.extra, []);
    assert.strictEqual(entry.uart, '');

    await c.request('continue', { threadId: 1 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const running = await read();
    assert.strictEqual(running.running, true);
    assert.strictEqual(running.stops, entry.stops);
    assert.strictEqual(running.pins[1], 0xa5);
    assert.strictEqual(running.idata[0x30], 7);
    assert.strictEqual(running.sfr[0x98 - 0x80]! & 0xf0, 0x50);
    // Serial output reaches the panel without waiting for a stop.
    assert.strictEqual(running.uart, 'A');
    assert.strictEqual(running.uartTotal, 1);

    // A pin held low from outside shows on the pins, not in the latch.
    await c.request('setExpression', { expression: 'P1.IN.0', value: '0' });
    const held = await read();
    assert.strictEqual(held.pins[1], 0xa4);
    assert.strictEqual(held.portInputs[1], 0xfe);
    assert.strictEqual(held.sfr[0x90 - 0x80], 0xa5);

    // Where it executes is not moved under a running program.
    const moved = await c.request('setExpression', { expression: 'PC', value: '0' });
    assert.strictEqual(moved.success, false);
    assert.match(moved.message ?? '', /Pause the program/);

    await c.request('pause', { threadId: 1 });
    await c.event('stopped');
    assert.strictEqual((await read()).stops, entry.stops + 1);
    assert.ok((await c.request('setExpression', { expression: 'PC', value: '0' })).success);
  });

  test('a byte of internal RAM above 7FH can be written for the Machine panel', async () => {
    const c = start();
    await c.launch(main);
    assert.ok((await c.request('mcsSetIdata', { address: 0x90, value: '0x5A' })).success);
    assert.ok((await c.request('mcsSetIdata', { address: 0x31, value: '~0 & 0x0F' })).success);
    const state = (await c.request('mcsPanel')).body as PanelState;
    assert.strictEqual(state.idata[0x90], 0x5a);
    assert.strictEqual(state.idata[0x31], 0x0f);
    // The SFR at the same address is another place.
    assert.strictEqual(state.sfr[0x90 - 0x80], 0xff);
    const tooBig = await c.request('mcsSetIdata', { address: 0x90, value: '256' });
    assert.strictEqual(tooBig.success, false);
    assert.match(tooBig.message ?? '', /does not fit in a byte/);
    assert.strictEqual(
      (await c.request('mcsSetIdata', { address: 0x100, value: '1' })).success,
      false,
    );
  });

  test('the Machine panel gets the MCS-251 register file', async () => {
    const c = start();
    const file = path.join(dir, 'wide.a251');
    fs.writeFileSync(file, '        MOV WR4,#1234H\nE:      SJMP E\n');
    await c.launch(file);
    await c.request('next', { threadId: 1 });
    await c.event('stopped');
    const state = (await c.request('mcsPanel')).body as PanelState;
    assert.strictEqual(state.core, 'mcs251');
    assert.deepStrictEqual(
      state.extra.find((reg) => reg.name === 'WR4'),
      { name: 'WR4', value: 0x1234, bits: 16 },
    );
    assert.ok(state.extra.some((reg) => reg.name === 'R8' && reg.bits === 8));
    assert.ok(state.extra.some((reg) => reg.name === 'DR56' && reg.bits === 32));
  });

  test('a byte sent to the serial port trips a data breakpoint on RI and shows in SBUF', async () => {
    const c = start();
    fs.writeFileSync(main, '        MOV SCON,#50H\nE:      SJMP E\n');
    await c.launch(main);
    await c.request('setDataBreakpoints', { breakpoints: [{ dataId: 'SCON.0' }] });
    await c.request('continue', { threadId: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(c.has('stopped'), false);
    await c.request('mcsSendUart', { text: 'A' });
    const stop = (await c.event('stopped')) as DebugProtocol.StoppedEvent;
    assert.strictEqual(stop.body.text, 'SCON.0 changed from 0 to 1');
    assert.strictEqual(await evaluate(c, 'SBUF'), '0x41');
    // Writing SBUF from the debugger sends, as the program's write does.
    await evaluate(c, 'SBUF = 0x42', 'repl');
    assert.strictEqual(await evaluate(c, 'SCON.1'), '1');
  });

  test('[R0] is internal RAM above 80H too, and pins work inside expressions', async () => {
    const c = start();
    fs.writeFileSync(
      main,
      '        MOV R0,#90H\n        MOV @R0,#55H\n        MOV P1,#0F0H\nE:      SJMP E\n',
    );
    await c.launch(main);
    await c.request('stepIn', { threadId: 1 });
    await c.event('stopped');
    await c.request('setDataBreakpoints', { breakpoints: [{ dataId: '[R0]' }] });
    await c.request('continue', { threadId: 1 });
    const stop = (await c.event('stopped')) as DebugProtocol.StoppedEvent;
    assert.strictEqual(stop.body.text, '[R0] changed from 0x00 to 0x55');
    assert.strictEqual(await evaluate(c, '[R0]'), '0x55');
    assert.strictEqual(await evaluate(c, '[90H]'), '0xff', 'written out, 90H is P1');

    assert.strictEqual(await evaluate(c, 'P1.IN.3 ^= 1', 'repl'), '0');
    assert.strictEqual(await evaluate(c, 'P1.IN.3 == 0 && P1.PIN.3 == 0'), '0x1 (1)');
    assert.strictEqual(await evaluate(c, 'P1.IN.3 = !P1.IN.3', 'repl'), '1');
    assert.strictEqual(await evaluate(c, 'CY = 1', 'repl'), '1');
    assert.strictEqual(await evaluate(c, 'CY'), '1');
    // The row's own text, note and all, is a valid new value.
    const psw = (await c.request('setVariable', {
      variablesReference: 1,
      name: 'PSW',
      value: '0x00 (P)',
    })) as DebugProtocol.SetVariableResponse;
    assert.ok(psw.success, psw.message);
    assert.strictEqual(await evaluate(c, 'CY'), '0');
  });

  test('on the MCS-251 code above 64 KB can be listed, and big values compare right', async () => {
    const c = start();
    const file = path.join(dir, 'far.a251');
    fs.writeFileSync(file, '        EJMP 012345H\n');
    await c.launch(file);
    await c.request('stepIn', { threadId: 1 });
    await c.event('stopped');
    const frame = await c.frame();
    assert.strictEqual(frame.instructionPointerReference, '0x012345');
    const listing = (await c.request('disassemble', {
      memoryReference: frame.instructionPointerReference,
      instructionOffset: -1,
      instructionCount: 3,
    })) as DebugProtocol.DisassembleResponse;
    assert.deepStrictEqual(
      listing.body!.instructions.map((r) => [r.address, r.presentationHint]),
      [
        ['0x012344', undefined],
        ['0x012345', undefined],
        ['0x012346', undefined],
      ],
    );
    const read = (await c.request('readMemory', {
      memoryReference: 'code:10000',
      count: 4,
    })) as DebugProtocol.ReadMemoryResponse;
    assert.strictEqual(read.body!.unreadableBytes, 0);
    const set = (await c.request('setInstructionBreakpoints', {
      breakpoints: [{ instructionReference: '0x012350' }],
    })) as DebugProtocol.SetInstructionBreakpointsResponse;
    assert.strictEqual(set.body.breakpoints[0]!.verified, true);

    await evaluate(c, 'DR8 = 0x80000001', 'repl');
    assert.strictEqual(await evaluate(c, '(DR8 & 0xFF000000) == 0x80000000'), '0x1 (1)');
    assert.strictEqual(await evaluate(c, 'DR8 >> 31'), '0x1 (1)');
    assert.strictEqual(await evaluate(c, 'R11 = ~R11', 'repl'), '0xfe');
  });

  test('an .a251 program is refused on the classic core', async () => {
    const c = start();
    const file = path.join(dir, 'native.a251');
    fs.writeFileSync(file, '        MOV WR0,#1234H\n');
    await c.request('initialize', { adapterID: 'mcsasm' });
    const launched = await c.request('launch', { program: file, core: 'classic' });
    assert.strictEqual(launched.success, false);
    assert.match(launched.message ?? '', /classic core cannot run/);
  });

  test('MCS-251 EDATA and EBIT symbols can be watched and changed', async () => {
    const c = start();
    const file = path.join(dir, 'classes.a251');
    fs.writeFileSync(
      file,
      [
        'BUF     EDATA   1234H',
        'FLAG    EBIT    30H.2',
        '        MOV     R5,#5AH',
        '        MOV     BUF,R5',
        '        SETB    FLAG',
        'DONE:   SJMP    DONE',
        '',
      ].join('\n'),
    );
    await c.launch(file);
    for (let i = 0; i < 3; i++) {
      await c.request('next', { threadId: 1 });
      await c.event('stopped');
    }
    assert.strictEqual(await evaluate(c, 'BUF'), '0x5a');
    assert.strictEqual(await evaluate(c, 'FLAG'), '1');
    assert.strictEqual(await evaluate(c, '[30H]'), '0x04');
    await evaluate(c, 'FLAG = 0', 'repl');
    assert.strictEqual(await evaluate(c, '[30H]'), '0x00');
    const scopes = (await c.request('scopes', { frameId: 0 })) as DebugProtocol.ScopesResponse;
    const symbols = (await c.request('variables', {
      variablesReference: scopes.body.scopes.find((s) => s.name === 'Symbols')!.variablesReference,
    })) as DebugProtocol.VariablesResponse;
    assert.deepStrictEqual(
      symbols.body.variables.map((v) => [v.name, v.value, v.type]),
      [
        ['BUF', '0x5a', 'edata 0x1234'],
        ['FLAG', '0', 'ebit 0x30.2'],
      ],
    );
  });

  test('a stop in the padding between parts of the program shows no source line', async () => {
    const c = start();
    fs.writeFileSync(main, '        ORG 0\n        NOP\n        ORG 8\nMAIN:   SJMP MAIN\n');
    await c.launch(main);
    await c.request('next', { threadId: 1 });
    await c.event('stopped');
    const frame = await c.frame();
    assert.strictEqual(frame.source, undefined);
    assert.strictEqual(frame.instructionPointerReference, '0x0001');
  });

  test('padding between parts of the program is on no source line in the disassembly', async () => {
    const c = start();
    fs.writeFileSync(main, '        ORG 0\n        SJMP MAIN\n        ORG 8\nMAIN:   NOP\n');
    await c.launch(main);
    const listing = (await c.request('disassemble', {
      memoryReference: '0x0000',
      instructionCount: 8,
    })) as DebugProtocol.DisassembleResponse;
    assert.deepStrictEqual(
      listing.body!.instructions.map((r) => r.line),
      [2, undefined, undefined, undefined, undefined, undefined, undefined, 4],
    );
  });
});
