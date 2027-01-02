// Compiles syntaxes/*.tmLanguage.yaml into the .json files package.json's
// `contributes.grammars` points at, filling the `__PLACEHOLDER__` tokens
// with the assembler's own mnemonic and directive lists so highlighting
// cannot drift from what the assembler accepts.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const here = __dirname;
const syntaxesDir = path.join(here, '..', 'syntaxes');
const { loadRuntimeFromDisk } = require('@mcs-runtime/core/node');

// Only plain identifiers fit the grammar's keyword alternation. `$INCLUDE`
// is highlighted by the `preprocessor-dollar` rule instead.
const IDENTIFIER_WORD_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const alternation = (words) => words.filter((w) => IDENTIFIER_WORD_RE.test(w)).join('|');

const rt = loadRuntimeFromDisk();
const a51 = rt.catalog('a51');
// The a251 grammar includes source.a51, so it only adds what that
// dialect has on top.
const a251 = rt.catalog('a251');
const area3OnlyMnemonics = a251.mnemonics.filter((m) => !a51.mnemonics.includes(m));
// Its own definition directives (`EDATA`, `EBIT`) and the class and type
// words that may stand before an operand (`WORD`, `DWORD`, ...).
const area3OnlyWords = [...a251.directives, ...a251.operandWords].filter(
  (w, i, all) => !a51.directives.includes(w) && all.indexOf(w) === i,
);

const PLACEHOLDERS = {
  a51: {
    __MNEMONICS__: alternation(a51.mnemonics),
    __DIRECTIVES__: alternation(a51.directives),
  },
  a251: {
    __MNEMONICS_251_EXTRA__: alternation(area3OnlyMnemonics),
    __WORDS_251_EXTRA__: alternation(area3OnlyWords),
  },
};

for (const [code, placeholders] of Object.entries(PLACEHOLDERS)) {
  const srcPath = path.join(syntaxesDir, `${code}.tmLanguage.yaml`);
  const outPath = path.join(syntaxesDir, `${code}.tmLanguage.json`);
  let text = fs.readFileSync(srcPath, 'utf8');
  for (const [token, replacement] of Object.entries(placeholders)) {
    if (!text.includes(token)) {
      throw new Error(`${srcPath}: placeholder ${token} not found`);
    }
    text = text.split(token).join(replacement);
  }
  const doc = yaml.load(text);
  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + '\n');
  console.log(
    `Built ${path.relative(process.cwd(), outPath)} from ${path.relative(process.cwd(), srcPath)}`,
  );
}
