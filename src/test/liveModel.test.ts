import * as assert from 'assert';

import { liveChildren, liveRoots, type Request } from '../debug/liveModel';

const request: Request = (command, args) => {
  const a = args as { variablesReference?: number; expression?: string };
  switch (command) {
    case 'scopes':
      return Promise.resolve({ scopes: [{ name: 'Registers', variablesReference: 1 }] });
    case 'variables':
      return Promise.resolve({
        variables: a.variablesReference === 1 ? [{ name: 'ACC', value: '0x12' }] : [],
      });
    case 'evaluate':
      return a.expression === 'P1'
        ? Promise.resolve({ result: '0xff' })
        : Promise.reject(new Error(`Not a register, label or address: ${a.expression}`));
    default:
      return Promise.reject(new Error(command));
  }
};

suite('live view model', () => {
  test('the top level is the watch group and then the scopes', async () => {
    assert.deepStrictEqual(await liveRoots(request), [
      { kind: 'watches' },
      { kind: 'scope', name: 'Registers', reference: 1 },
    ]);
  });

  test('a scope lists its variables', async () => {
    const [, scope] = await liveRoots(request);
    assert.deepStrictEqual(await liveChildren(request, scope!, []), [
      { kind: 'variable', scope: 'Registers', name: 'ACC', value: '0x12' },
    ]);
  });

  test('a watch that cannot be evaluated shows why instead of failing the view', async () => {
    assert.deepStrictEqual(await liveChildren(request, { kind: 'watches' }, ['P1', 'NOPE']), [
      { kind: 'watch', expression: 'P1', value: '0xff', failed: false },
      {
        kind: 'watch',
        expression: 'NOPE',
        value: 'Not a register, label or address: NOPE',
        failed: true,
      },
    ]);
  });
  test("a port's input opens into its eight pins, highest first", async () => {
    const pins = await liveChildren(
      () => Promise.reject(new Error('no request is needed')),
      { kind: 'variable', scope: 'Ports', name: 'P1.IN', value: '0xf7' },
      [],
    );
    assert.deepStrictEqual(
      pins.map((pin) => (pin.kind === 'pin' ? `${pin.name}=${Number(pin.high)}` : '')),
      [
        'P1.IN.7=1',
        'P1.IN.6=1',
        'P1.IN.5=1',
        'P1.IN.4=1',
        'P1.IN.3=0',
        'P1.IN.2=1',
        'P1.IN.1=1',
        'P1.IN.0=1',
      ],
    );
    const none = await liveChildren(
      () => Promise.reject(new Error('no request is needed')),
      { kind: 'variable', scope: 'Ports', name: 'P1', value: '0xff' },
      [],
    );
    assert.deepStrictEqual(none, []);
  });
});
