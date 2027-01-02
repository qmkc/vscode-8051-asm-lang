# Change Log

## [0.2.1]

- The extension's name says "8051" again, and its description, keywords
  and categories cover what it does (a debugger and simulator, snippets),
  so that a search for 8051 finds it. No change in behaviour.

## [0.2.0]

Rebuilt on `@mcs-runtime/core`, an assembler and simulator for MCS-51 and
MCS-251. The extension now covers two dialects, `a51` and `a251`
(MCS-251), and has a debugger. Settings and suppression comments use the
`mcsAsm.*` / `mcsasm-disable-line` names; the `a51.*` settings of 0.1.x
are no longer read.

Debugger (new, type `mcsasm`):

- Runs the program in a simulator: breakpoints, Step Into, Step Over,
  Step Out, Pause, and registers, ports and peripherals in the Variables
  view.
- Values can be changed: registers, SFRs, RAM and single bits, from
  Variables, Watch, the Debug Console (`NAME = VALUE`) or the MCS Live
  view. `Pn.IN` sets the level applied to a port from outside and
  `Pn.PIN` shows the pins.
- The program's `DATA`/`IDATA`/`XDATA`/`BIT` symbols and data-segment
  labels can be watched and changed by name; `[NAME]` reads the byte an
  `EQU` names.
- Expressions in Watch and as new values, and compound assignments in
  the Debug Console (`R1 ^= 0b1`, `R1 = ~R1`, `P1.IN &= ~(1 << 3)`).
- Serial output appears in the Debug Console; `uart TEXT` sends input.
- Machine panel, in the MCS Live side bar and as an editor tab: the
  registers and flags, port pins, a seven-segment display and LEDs, the
  timers, the serial port and internal RAM, drawn and kept up to date
  while the program runs. What changed since the last stop is marked.
  Values, flags, pins and RAM bytes are changed by clicking them, and
  text is sent to the serial port from the panel.
- The MCS Live view shows numbers in hex, binary or decimal.
- Inline values: while paused, the value of each register, SFR, direct
  address and bit is shown next to the line that names it.
- MCS Live view: the same registers and its own watch expressions,
  updated while the program runs (VS Code's Variables and Watch views
  are only filled in while it is paused). Watch expressions take a
  register, SFR, label, direct address (`30H`) or bit (`P1.0`).
- The program is assembled from the open editor text, including unsaved
  changes. Programs that use `$INCLUDE` can be debugged; includes are
  only read from inside the workspace folder and up to 4 MB.
- Breakpoints in included files work. A breakpoint in a file that is not
  part of the program is shown as unverified.
- Step Over and Step Out that do not finish within 1,000,000
  instructions pause with a message.
- On MCS-251, `PC` is shown as one 24-bit value. Any SFR name can be
  evaluated in Watch and the Debug Console.
- Conditional breakpoints, hit counts and logpoints; data breakpoints
  (**Break on Value Change**) on registers, SFRs, memory, bits and the
  program's symbols, which have their own **Symbols** scope.
- Memory view of internal RAM, SFRs, external RAM and program memory;
  Disassembly view with instruction breakpoints; **Jump to Cursor**.
- Launch options `core`, `oscillatorMHz` (machine cycles and elapsed
  time are shown under Registers) and `wideInterruptFrame` (MCS-251
  `INTR = 1`).
- Disassembly writes hex numbers the assembler accepts (`0A5H`).

Assembler:

- `LED EQU P1.0` (and `ACC.7`, `20H.1`, another bit's name) defines a
  bit; `COUNT EQU R5` and `PTR EQU R0` give a register another name.
- A definition that fails is reported once, not again at every use.
- Labels on `ELSE`, `ENDIF` and `ENDM` lines are defined; `AR0`-`AR7`
  work in `IF` and `EQU`; the comparisons can be spelled `GTE`/`LTE`.
- A251: 16-bit direct addresses (`EDATA addr`), `MOVH`, `TRAP`, `PUSH
  BYTE #data`, bits outside the classic bit space (`SETB 30H.2`,
  `EBIT`), and `MOV DRk,#-1` loads all ones. A symbol carries its class:
  `BUF EDATA 1234H` and `FLAG EBIT 30H.2` (or `FLAG BIT 30H.2`) select
  the 16-bit address and extended bit forms where they are used, and a
  class or type can be written before an operand (`PUSH DATA 30H`, `MOV
  WR0,WORD 30H`). The debugger shows and changes such symbols by name.
- The simulator's `MOV Rm,dir16` and `MOV dir16,Rm` (and the other byte
  instructions with a 16-bit direct address) now read and write memory;
  they did nothing before.
- A stop in the padding between two parts of a program (after an `ORG`)
  is shown without a source line, not on the line before it.
- Operands, `DB`/`DW` and definitions take expressions: `HIGH`, `LOW`,
  `MOD`, `SHL`, `SHR`, comparisons, character constants and `$`
  (`MOV TH0,#HIGH(65536-50000)`, `SJMP $`, `LEN EQU $-MSG`).
- A `SET` symbol has, at each use, the value it had at that point.
- Giving a label, `EQU`, `DATA` or `BIT` name a second, different value is
  an error.
- `#-1` and other negative byte values down to -256 are accepted, so
  `#NOT 80H` is `#7FH`.
- `AND`, `OR`, `XOR` and `NOT` work on bits (`#01H OR 20H` is `21H`), and
  a true comparison is all ones.
- `ORG`, `DS`, `DBIT` and `AT` take expressions, and `ORG` moves the
  counter of the segment it is in. Instructions and `DB`/`DW` outside a
  code segment are errors.
- New: `ELSEIF`, `USING` with `AR0`-`AR7`, `JMP label` and `CALL label`
  (assembled as `LJMP`/`LCALL`), `label: DBIT n`, the `D`, `O` and `Q`
  number suffixes, doubled quotes in strings.
- A name such as `DEADH` is a name; a hex number starts with a digit.
- Nothing after `END` is read.
- One assembly reports the errors of both passes, in line order.

Editor:

- An error underlines the name it is about instead of the whole line.
- Diagnostics follow `$INCLUDE`; errors in an included file are shown on
  the `$INCLUDE` line. Listing controls such as `$NOMOD51` are accepted;
  `$IF`/`$SET` and unknown controls are reported as errors.
- Diagnostics are recomputed 250 ms after the last edit rather than on
  every keystroke.
- A repeated label is no longer reported twice on the same line. The
  same `LOCAL` label in two macros, and the same name defined in two
  branches of an `IF`, are no longer reported as duplicates.
- Hover, Go to Definition, References and Rename agree on what an
  identifier is (`?` and `$` are allowed, as in the assembler).
- The `mcsAsm.format.*` number settings have ranges: columns 0-200,
  `tabSize` 1-16, `maxBlankLines` 0-100.
- Quick-fix titles, rename errors and the duplicate-symbol message are
  translated to Traditional and Simplified Chinese.

Packaging:

- Requires VS Code 1.90 or later (was 1.144).
- The extension package contains only the bundle, the wasm core, grammars,
  snippets and translations.
- Built on `@mcs-runtime/core`.

## [0.1.1]

- Diagnostics can now be disabled entirely (`a51.diagnostics.enable`), have their severity overridden or turned off by rule code everywhere (`a51.diagnostics.severity`, e.g. `{ "AS001": "off" }`; codes are prefixed `AS`/`AM` for syntax/semantic rules), or be suppressed for a single line with an `a51-disable-line`/`a51-disable-next-line` comment — useful for extended dialects (e.g. MCS-251/A251) whose instructions this checker doesn't recognize
- Quick fixes for each diagnostic: skip the line, disable the rule for this user, or disable it for this workspace
- "Did you mean '...'" quick fixes for `unknown-instruction` (`AS001`) typos, ranked by closeness
- Rename Symbol for labels, constants, and macros

## [0.0.1]

Initial release.

- Syntax highlighting for 8051 (MCS-51) A51 assembly (`.asm`, `.a51`)
- Document and selection formatting, with configurable columns, case style, comma/semicolon spacing, long-label handling, macro-body indentation, and blank-line collapsing
- Diagnostics: unknown instructions/directives, wrong operand counts, unresolved branch targets, invalid `@Ri` indirect addressing, unmatched/unclosed `MACRO`/`IF`/`REPT`/`WHILE` blocks, and duplicate symbol definitions
- Hover reference with opcode, byte length, cycle count, flags, and addressing-mode notes
- Hover on any label/constant/macro reference shows its kind, value/parameters, defining line, and the doc comment written directly above its definition
- Snippets for common A51 patterns (reset vector, interrupt table, ISR, subroutine, macro, delay loop, `EQU`, `BIT`, `CJNE`)
- Auto-completion for instructions, directives, registers, and document symbols
- Go to Definition, Find All References, document outline, and code folding for `MACRO`/`IF`/`REPT`/`WHILE` blocks
- Localization: English, Simplified Chinese, and Traditional Chinese
