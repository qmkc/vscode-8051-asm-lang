# MCS-51/251 Assembly (A51/A251)

VS Code language support and a simulator-backed debugger for MCS-51 (8051)
and MCS-251 assembly in the Keil A51/A251 dialect. Assembling, formatting
and simulation are done by the Rust core of
[mcs-runtime](https://github.com/qmkc/mcs-runtime), compiled to
WebAssembly and used through `@mcs-runtime/core`; nothing is installed or
run outside the extension.

![The Machine panel beside a program stopped in the debugger, with inline values](assets/debugger.png)

## Languages

| Language id | Files          | Dialect                                                                                               |
| ----------- | -------------- | ----------------------------------------------------------------------------------------------------- |
| `a51`       | `.asm`, `.a51` | Classic MCS-51                                                                                        |
| `a251`      | `.a251`        | MCS-251: everything in `a51` plus the MCS-251 instructions and the `R8`-`R15`, `WRj`, `DRk` registers |

## Features

![Syntax highlighting](assets/highlighting.png)

- Syntax highlighting. The keyword lists are generated from the
  assembler's own mnemonic and directive tables.
- Diagnostics from the assembler as you type, including errors inside
  `$INCLUDE`d files (shown on the `$INCLUDE` line). Rule `ASM` is anything
  the assembler reports; rule `DUP` marks a symbol defined more than once.
- Quick fixes: "did you mean" for a misspelt mnemonic, suppress a
  diagnostic on one line, or turn a rule off in user or workspace settings.
- Formatting of a document or a selection: column alignment, optional
  case normalisation, comma and comment spacing, blank-line collapsing.
- Hover: instruction reference (operands, opcode, bytes, cycles, flags)
  for MCS-51 mnemonics, a description for MCS-251 ones, the definition of
  a symbol, and a description of a register. Instruction text is available
  in English, Traditional Chinese and Simplified Chinese, following the
  VS Code display language.
- Completion of mnemonics, directives, registers and the symbols defined
  in the file.
- Go to Definition, Find All References, Rename Symbol and the Outline
  for labels, `EQU`/`SET`/`BIT`/`DATA`-style constants and macros. These
  work within one file.
- Folding of `MACRO`, `REPT`, `WHILE` and `IF` blocks.
- Snippets for common program skeletons.

Text after a top-level `END` is ignored by every feature, as it is by the
assembler.

### Suppressing a diagnostic

```asm
        MOV     A,#300          ; mcsasm-disable-line
        ; mcsasm-disable-next-line ASM
        MOV     A,#300
```

Without a rule code the comment suppresses every rule on that line.

### `$INCLUDE` and other `$` lines

`$INCLUDE (path)` is resolved relative to the including file. A file is
only read if it lies inside the workspace folder (or, with no workspace
folder, the directory of the file being assembled) and is at most 4 MB.
An included file that is open in an editor is read from the editor, saved
or not.

Listing-only controls (`$NOMOD51`, `$TITLE`, `$DEBUG`, ...) are accepted
and ignored by the assembler. The conditional controls `$IF`/`$SET` are
not supported and are reported as errors: use the `IF`/`ELSE`/`ENDIF`
directives instead.

## Debugging

The `mcsasm` debugger assembles a file and runs it in the built-in
simulator: the classic core for `.asm`/`.a51`, the MCS-251 core (Binary
mode) for `.a251`. Press F5 in an assembly file, run the command
**Debug A51/A251 File** (`mcsAsm.debug`), or add a launch configuration:

```json
{
  "type": "mcsasm",
  "request": "launch",
  "name": "Debug A51/A251 File",
  "program": "${file}",
  "stopOnEntry": true
}
```

| Attribute            | Meaning                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `program`            | Path of the file to assemble and run. Required.                                                      |
| `stopOnEntry`        | Stop before the first instruction. Default `true`.                                                   |
| `core`               | `"classic"` or `"mcs251"`: the CPU to simulate. Default: by the file's extension.                    |
| `oscillatorMHz`      | Crystal frequency, for the elapsed time under Registers. Default `12`.                               |
| `wideInterruptFrame` | MCS-251 configuration bit `INTR`: interrupts push four bytes instead of two. Default `false`.        |

The program is assembled from the editor's current text, so unsaved
changes are included. If it does not assemble, the errors are listed in
the Debug Console and the session does not start.

Supported:

- Line breakpoints in the program and in the files it includes. A
  breakpoint on a line without code moves to the next line that has some.
- Conditional breakpoints (right-click the breakpoint, **Edit
  Breakpoint**): an expression, stop when it is not zero
  (`COUNT == 3`, `R0 > 5 && !FLAG`, `P1 & 0x0F`). A hit count: `5`
  stops from the fifth time on, and `==5`, `>5`, `<5`, `%5` (every
  fifth) work too. A log message prints instead of stopping, with
  `{expression}` replaced by its value (`count is {COUNT}`). A
  condition that cannot be evaluated stops the program and says why in
  the Debug Console.
- Data breakpoints: right-click a row in Variables, **Break on Value
  Change**. The program stops after the instruction that changed that
  register, SFR, byte, bit or symbol. The program's own variables are
  listed under **Symbols**.
- Memory view: the binary icon on a row of **Symbols** or
  `R0`-`R7`, or on `IDATA`, `SFR`, `XDATA` and `CODE` under **Memory**,
  opens that memory in the hex editor (VS Code offers to install its
  Hex Editor extension the first time). Internal RAM, SFRs and external
  RAM can be edited there; program memory is read-only.
- Disassembly view (right-click in the editor or the call stack, **Open
  Disassembly View**), with breakpoints on instructions there.
- **Jump to Cursor** (right-click a line while paused) moves the program
  counter to that line without executing anything.
- Continue, Pause, Step Into (one instruction), Step Over (runs an
  `ACALL`/`LCALL`/`ECALL` to its return) and Step Out. Step Over and Step
  Out give up and pause after 1,000,000 instructions.
- Variables: registers (`PC`, `ACC`, `B`, `SP`, `DPTR`, `PSW` with its
  flags), `R0`-`R7` of the active bank, ports `P0`-`P3`, timer, serial and
  interrupt SFRs, and on MCS-251 `R8`-`R15`, `WRj` and `DRk`. Under
  Registers, `cycles` counts machine cycles since reset and `time` is
  how long they take with the crystal set by `oscillatorMHz`: step over
  a delay routine and read how long it is.
- Watch, Debug Console and hover evaluation of a register name, an SFR
  name or a label (shown as its address). Watch and the Debug Console
  also take a direct address (`30H` is that byte of internal RAM, `90H`
  an SFR) and a single bit (`P1.0`, `20H.3`).
- Inline values: while paused, each visible line up to the current one
  shows the value of the registers, SFRs, direct addresses and bits it
  names (`MOV 30H,A` shows `30H = 0x05, A = 0x05`). Turn it off with
  VS Code's `debug.inlineValues` setting.
- The program's own symbols, in Watch, the Debug Console, hover, inline
  values and MCS Live. A symbol defined with a memory type shows what
  is stored there and can be changed: `COUNT DATA 30H`, `IDATA`,
  `XDATA`, `FLAG BIT 20H.1`, and a label in a `DSEG`/`ISEG`/`XSEG`/
  `BSEG` segment (`VAR: DS 1`). A code label shows its address. An
  `EQU` or `SET` is a number, so `COUNT EQU 30H` shows `0x0030`; write
  `[COUNT]` for the byte at that address (`[COUNT] = 5`,
  `[COUNT+1]`). `[R0]` is the byte `@R0` points to.
- Changing a value: edit it in Variables or Watch, or type
  `NAME = VALUE` in the Debug Console. Registers, SFRs, `R0`-`R7`, a
  direct address and a single bit can be set (`A`, `P1`, `30H`,
  `P1.0`), with the number written as `0x1F`, `1FH`, `0b1010` or `31`.
  `PC` can be set too (`PC = 0` starts again without a reset), and on
  MCS-251 `R8`-`R15`, `WRj` and `DRk`.
  The Debug Console and the MCS Live view also change values while the
  program runs; VS Code's own Variables and Watch only while paused.
- The new value may be an expression, and the Debug Console takes
  compound assignments:

  ```txt
  R1 = 0x10        R1 ^= 0b1        R1 |= 1         R1 &= 0x0F
  R1 = ~R1         R1 <<= 2         R1 += 1         A = R1 & 0x0F | 0x30
  P1.0 ^= 1        30H |= 0x80      P1.IN &= ~(1 << 3)
  R2 = [30H] >> 4  ; [30H] reads the byte at 30H, a bare 30H is the number
  ```

  Operators: `~ ! - +` in front, `* / % + - << >> & ^ |`, the
  comparisons `== != < <= > >=` (1 or 0) and `&& ||`, with C's
  precedence, and parentheses. A result is cut to the target's width
  only when it is negative (`~R1`); one that is too large is an error.
  The same expressions work in Watch (`[30H] & 0x0F`, `A + R1`).
- Port I/O: under Ports, `Pn` is the latch the program wrote, `Pn.PIN`
  the level on the pins, and `Pn.IN` the level applied from outside.
  Set `P1.IN` to `0xFE` to hold P1.0 low, as a pressed button does, or
  one pin with `P1.IN.0 = 0`. In MCS Live, open `P1.IN` and click a pin
  to press or release it.
- Serial port: what the program sends appears in the Debug Console;
  `uart TEXT` there, or the Live view's send button, feeds its receiver.
- **MCS Live**, an icon of its own in the activity bar on the left,
  shown while an assembly file is open or an `mcsasm` session is active.
  It holds two views, **Machine** and **Watch & Variables**.
- **Machine** draws the chip: registers and the PSW flags, the pins of
  P0-P3, a seven-segment display and a row of LEDs wired to a port of
  your choice, the timers and interrupt enables, the serial port, and
  internal RAM with the stack. It follows the program while it runs.
  Amber marks what changed since the program last stopped. Click a
  value to type a new one (a number or an expression), a flag to flip
  it, a pin to hold it low from outside as a pressed button would, and
  type into the UART box to send text to the program. HEX / DEC / BIN
  sets how numbers are written. The button in the view's title bar
  opens the same panel as an editor tab, where it has room for several
  columns. Before a session starts it offers to debug the current file.
- **Watch & Variables** is a plain list. Its title bar sets
  the number format (hexadecimal, binary or decimal), and the pencil on
  a row changes that value, also while the program runs. It shows
  the same registers and its own watch expressions and keeps updating while the
  program runs. VS Code's Variables and Watch views are only filled in
  while the program is paused. Add an expression with the `+` button;
  the list is kept per workspace.

Not supported: a call stack (there is always one frame), data
breakpoints on `PC`, `DPTR` or the MCS-251 registers, and peripherals
beyond what the simulator core models. A data breakpoint on `R0`-`R7`
watches the register bank that is active when it is set.

## Commands

| Command                        | Title                               | Notes                                                                  |
| ------------------------------ | ----------------------------------- | ---------------------------------------------------------------------- |
| `mcsAsm.debug`                 | Debug A51/A251 File                 | Starts debugging the active file.                                      |
| `mcsAsm.machine.open`          | Open Machine Panel in an Editor Tab | The Machine view, in a tab beside the editor.                          |
| `mcsAsm.live.setFormat`        | Set Number Format                   | Hexadecimal, binary or decimal in the MCS Live view.                   |
| `mcsAsm.live.sendUart`         | Send Text to Serial Port            | Feeds the program's UART receiver.                                     |
| `mcsAsm.live.addWatch`         | Add Live Watch Expression           | Adds an expression to the MCS Live view.                               |
| `mcsAsm.disableDiagnosticRule` | (none)                              | Used by the "Disable this rule" quick fix; not in the Command Palette. |

## Settings

| Setting                          | Default    | Meaning                                                                                          |
| -------------------------------- | ---------- | ------------------------------------------------------------------------------------------------ |
| `mcsAsm.format.mnemonicColumn`   | `8`        | Column (0-indexed) the mnemonic starts at. 0-200.                                                |
| `mcsAsm.format.operandColumn`    | `16`       | Column the operands start at. 0-200.                                                             |
| `mcsAsm.format.commentColumn`    | `40`       | Column a trailing comment starts at. 0-200.                                                      |
| `mcsAsm.format.indentStyle`      | `spaces`   | `spaces` or `tabs`.                                                                              |
| `mcsAsm.format.tabSize`          | `8`        | Tab stop width when `indentStyle` is `tabs`. 1-16.                                               |
| `mcsAsm.format.longLabelStyle`   | `newline`  | `newline` or `sameLine`: where the mnemonic goes after a label too long for `mnemonicColumn`.    |
| `mcsAsm.format.caseStyle`        | `preserve` | `preserve`, `upper` or `lower` for mnemonics, directives and registers.                          |
| `mcsAsm.format.commaSpacing`     | `preserve` | `preserve` or `space` (a space after each operand comma).                                        |
| `mcsAsm.format.semicolonSpacing` | `preserve` | `preserve` or `space` (a space before a comment's semicolon).                                    |
| `mcsAsm.format.indentMacroBody`  | `false`    | Indent the body of `MACRO`/`REPT`/`WHILE`/`IF` blocks one level.                                 |
| `mcsAsm.format.maxBlankLines`    | `1`        | Consecutive blank lines kept. 0-100.                                                             |
| `mcsAsm.diagnostics.enable`      | `true`     | Show diagnostics.                                                                                |
| `mcsAsm.diagnostics.severity`    | `{}`       | Per-rule override, e.g. `{ "DUP": "warning", "ASM": "off" }`. Values: `error`, `warning`, `off`. |

## Development

The assembler, formatter and simulator come from the npm package
[`@mcs-runtime/core`](https://github.com/qmkc/mcs-runtime).

```sh
pnpm install
pnpm run build     # grammar, locale data, bundle, wasm copy
pnpm run test      # unit tests in plain Node
pnpm run package   # .vsix
```

`watch` rebuilds the bundle on change; the **Run Extension** launch
configuration uses it. `test` bundles `src/test/*.test.ts` against a small
stand-in for the `vscode` module. `test:integration` runs the same tests
inside a downloaded VS Code.

The same sources live in `mcs-runtime` under `editors/vscode`; this
repository is where the extension is released from.

## License

MIT
