// Hover text for register operands. The MCS-251 facts follow the
// 8XC251SA/SB/SP/SQ User's Manual (Figures 3-6, 3-8, 5-1), as
// `crates/mcs251-isa/src/registers.rs` documents them.

const CLASSIC_FIXED: Readonly<Record<string, string>> = {
  A: 'Accumulator - the 8-bit register most arithmetic/logical instructions read from and write back to. Also addressable as bit `ACC.0`-`ACC.7`.',
  ACC: 'The accumulator as an SFR (direct address E0H) - the same storage as `A`, addressed directly, as `PUSH ACC` needs.',
  B: 'Register B - paired with accumulator A for `MUL AB`/`DIV AB` (16-bit result split across A/B); otherwise a plain general-purpose byte. In the MCS-251 register file, this is register-file location R10 - `B` and `R10` are the *same* storage, not two copies.',
  AB: 'The A:B register pair, as a single operand - only `MUL AB`/`DIV AB` use this form.',
  C: 'The carry flag (`PSW.7`) - also addressable as a stand-alone bit operand by bit instructions (`SETB C`, `CLR C`, `MOV C,bit`, `ANL C,bit`, `ORL C,bit`, ...).',
  DPTR: 'The 16-bit Data Pointer (`DPH:DPL`) - used for `@DPTR` external-data addressing (`MOVX`) and `@A+DPTR` program-memory table lookups (`MOVC`). In the MCS-251 register file, this is the word at R58:R59 - also reachable as part of `DR56` (DPX).',
  DPL: 'Low byte of `DPTR` - register-file location R59.',
  DPH: 'High byte of `DPTR` - register-file location R58.',
  PC: 'The Program Counter - not a directly addressable SFR; appears here only as the base of the `@A+PC` program-memory table-lookup addressing mode (`MOVC A,@A+PC`).',
  SP: 'The Stack Pointer - points at the last used byte of the stack. `PUSH`/`ACALL`/`LCALL` increment it before writing; `POP`/`RET`/`RETI` read then decrement it. Register-file location R63.',
  PSW: 'Program Status Word - `CY` (carry), `AC` (auxiliary carry), `F0` (user flag), `RS1:RS0` (register bank select), `OV` (overflow), `P` (accumulator parity).',
};

/** Classic `R0`-`R7` - bank-switched idata (`PSW.RS1:RS0` selects which of
 * the 4 banks), identical in both dialects. */
function classicWorkingRegister(n: number): string {
  return `General-purpose working register R${n} (0-7) - bank-switched via \`PSW.RS1:RS0\` (4 banks of 8), aliasing idata addresses 00H-1FH.`;
}

/** `R8`-`R15` - the MCS-251 register-file extension. `R10`/`R11` are
 * *not* separate storage (see `registers.rs`'s own doc comment on why) -
 * they're `B`/`ACC` under another name; `R8`/`R9`/`R12`-`R15` are
 * genuinely new, always-accessible (not bank-switched) bytes. */
function area3WorkingRegister(n: number): string {
  if (n === 10) {
    return 'Register-file location R10 - this *is* `B` (the same storage, not a copy); see `B`.';
  }
  if (n === 11) {
    return 'Register-file location R11 - this *is* `ACC`/`A` (the same storage, not a copy); see `A`.';
  }
  return `Register-file location R${n} - part of the MCS-251 extension, always accessible (not bank-switched like R0-R7).`;
}

function wrjDescription(j: number): string {
  return `16-bit word register WR${j} = R${j} (high byte) : R${j + 1} (low byte), big-endian (Figure 5-1).`;
}

function drkDescription(k: number): string {
  if (k === 56) {
    return 'DR56 (DPX) - the 32-bit view of the data-pointer addressing registers: byte 56 is reserved (reads 0), then DPXL (R57, the `MOVX` page-extension byte), then DPH:DPL (R58:R59, i.e. `DPTR`).';
  }
  if (k === 60) {
    return 'DR60 (SPX) - the 32-bit view of the stack-pointer addressing registers: bytes 60-61 are reserved (read 0), then SPH (R62), then SP (R63).';
  }
  return `32-bit double-word register DR${k} = R${k}:R${k + 1}:R${k + 2}:R${k + 3}, big-endian - part of the MCS-251 register-file extension.`;
}

/**
 * Hover description for a register token, or `undefined` if `token` is
 * not a register of the dialect whose `registers` (the assembler's own
 * list, upper-case) are given.
 */
export function describeRegister(registers: readonly string[], token: string): string | undefined {
  const upper = token.toUpperCase();
  // `ACC` is an SFR name, not in the assembler's register list.
  if (upper !== 'ACC' && !registers.includes(upper)) {
    return undefined;
  }
  if (CLASSIC_FIXED[upper]) {
    return CLASSIC_FIXED[upper];
  }
  const n = Number(upper.replace(/^[A-Z]+/, ''));
  if (upper.startsWith('WR')) {
    return wrjDescription(n);
  }
  if (upper.startsWith('DR')) {
    return drkDescription(n);
  }
  return n <= 7 ? classicWorkingRegister(n) : area3WorkingRegister(n);
}
