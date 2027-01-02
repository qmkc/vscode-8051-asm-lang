import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { assembleProgram, createIncludeReader, MAX_INCLUDE_BYTES } from '../assembleProgram';
import { rt } from './testRuntime';

/** Creates a temp tree from `{ relativePath: content }`. */
function tree(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcsasm-inc-')));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

suite('assembleProgram: $INCLUDE loader', () => {
  let dir = '';
  teardown(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('resolves against the including file, with either separator, and names the file by its absolute path', () => {
    dir = tree({ 'ws/src/inc/defs.inc': 'X EQU 1\n' });
    const read = createIncludeReader(path.join(dir, 'ws'));
    const from = path.join(dir, 'ws/src/main.a51');
    const expected = { name: path.join(dir, 'ws/src/inc/defs.inc'), text: 'X EQU 1\n' };
    assert.deepStrictEqual(read('inc/defs.inc', from), expected);
    assert.deepStrictEqual(read('inc\\defs.inc', from), expected);
    // The same path from a file elsewhere is a different file.
    assert.strictEqual(read('inc/defs.inc', path.join(dir, 'ws/main.a51')), undefined);
  });

  test('refuses to leave the root: .., absolute paths and symlinks', () => {
    dir = tree({ 'secret.inc': 'S EQU 9\n', 'ws/main.a51': '' });
    fs.symlinkSync(path.join(dir, 'secret.inc'), path.join(dir, 'ws/link.inc'));
    const read = createIncludeReader(path.join(dir, 'ws'));
    const from = path.join(dir, 'ws/main.a51');
    assert.strictEqual(read('../secret.inc', from), undefined);
    assert.strictEqual(read('sub/../../secret.inc', from), undefined);
    assert.strictEqual(read(path.join(dir, 'secret.inc'), from), undefined);
    assert.strictEqual(read('link.inc', from), undefined);
  });

  test('.. is allowed while it stays inside the root', () => {
    dir = tree({ 'ws/common/defs.inc': 'X EQU 1\n' });
    const read = createIncludeReader(path.join(dir, 'ws'));
    assert.ok(read('../common/defs.inc', path.join(dir, 'ws/app/main.a51')));
  });

  test('refuses a file over the size cap, a directory, a missing file and a buffer with no path', () => {
    dir = tree({ 'ws/big.inc': '', 'ws/sub/x.inc': '', 'ws/ok.inc': '' });
    fs.truncateSync(path.join(dir, 'ws/big.inc'), MAX_INCLUDE_BYTES + 1);
    const read = createIncludeReader(path.join(dir, 'ws'));
    const from = path.join(dir, 'ws/main.a51');
    assert.strictEqual(read('big.inc', from), undefined);
    assert.strictEqual(read('sub', from), undefined);
    assert.strictEqual(read('nope.inc', from), undefined);
    assert.strictEqual(read(path.join(dir, 'ws/ok.inc'), ''), undefined);
  });

  test('prefers the open editor buffer over the file on disk', () => {
    dir = tree({ 'ws/defs.inc': 'X EQU 1\n' });
    const file = path.join(dir, 'ws/defs.inc');
    const read = createIncludeReader(path.join(dir, 'ws'), (p) =>
      p === file ? 'X EQU 2\n' : undefined,
    );
    assert.deepStrictEqual(read('defs.inc', path.join(dir, 'ws/main.a51')), {
      name: file,
      text: 'X EQU 2\n',
    });
  });

  test('assembles across nested includes and maps addresses back to each file', () => {
    dir = tree({
      'ws/main.a51': '',
      'ws/lib/delay.inc': '$NOMOD51\n$INCLUDE (parts/body.inc)\n        RET\n',
      'ws/lib/parts/body.inc': 'DELAY:  NOP\n',
    });
    const program = assembleProgram(rt, {
      path: path.join(dir, 'ws/main.a51'),
      text: '$NOMOD51\n        ORG 0\n        LCALL DELAY\nHERE:   SJMP HERE\n$INCLUDE (lib/delay.inc)\n        END\n',
      dialect: 'a51',
    });
    assert.deepStrictEqual(program.errors, []);
    assert.deepStrictEqual(program.sourceMap.locate(0), { file: null, line: 3 });
    assert.deepStrictEqual(program.sourceMap.locate(5), {
      file: path.join(dir, 'ws/lib/parts/body.inc'),
      line: 1,
    });
    assert.deepStrictEqual(program.sourceMap.locate(6), {
      file: path.join(dir, 'ws/lib/delay.inc'),
      line: 3,
    });
  });

  test('a buffer with no path cannot include anything', () => {
    const program = assembleProgram(rt, {
      path: undefined,
      text: '$INCLUDE (x.inc)\n',
      dialect: 'a51',
    });
    assert.strictEqual(program.ok, false);
    assert.strictEqual(program.errors[0].line, 1);
  });
});
