// The Machine panel: what runs inside the webview. It draws the state
// the extension posts and posts back what the user changes. The page
// is built once; each reading only touches the nodes whose value moved.
import type { FromWebview, PanelStrings, ToWebview } from '../src/panel/protocol';
import {
  Baseline,
  NUMBER_FORMATS,
  PSW_BITS,
  SEGMENTS,
  SFR_ADDRESS,
  asciiOf,
  bankAddress,
  editText,
  elapsed,
  formatNumber,
  litSegments,
  ramInput,
  registerBank,
  sfr,
  stackTop,
  timers,
  type NumberFormat,
  type PanelState,
  type Segment,
} from '../src/panel/view';

declare function acquireVsCodeApi(): {
  postMessage(message: FromWebview): void;
  getState(): unknown;
  setState(state: unknown): void;
};
declare const MCS_PANEL_STRINGS: PanelStrings;

/** What is remembered while the editor stays open. */
interface Saved {
  format: NumberFormat;
  closed: string[];
  segmentPort: number;
  commonCathode: boolean;
  ledPort: number;
  ledActiveLow: boolean;
}

const vscode = acquireVsCodeApi();
const strings = MCS_PANEL_STRINGS;
const saved: Saved = {
  format: 'hex',
  closed: ['peripherals'],
  segmentPort: 1,
  commonCathode: true,
  ledPort: 1,
  ledActiveLow: true,
  ...(vscode.getState() as Partial<Saved> | undefined),
};
const save = (): void => vscode.setState(saved);
const post = (message: FromWebview): void => vscode.postMessage(message);

type Update = (state: PanelState, base: PanelState) => void;
const updates: Update[] = [];
const baseline = new Baseline();
let current: PanelState | undefined;

type Child = Node | string | undefined;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) {
      element.setAttribute(name, value);
    }
  }
  element.append(...children.filter((child): child is Node | string => child !== undefined));
  return element;
}

/** Sets text or a class only when it differs, so that an unchanged
 * reading costs no layout. */
function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) {
    node.textContent = text;
  }
}
function setClass(node: Element, name: string, on: boolean): void {
  if (node.classList.contains(name) !== on) {
    node.classList.toggle(name, on);
  }
}

// ---- a value that can be clicked and typed over ----

interface ValueOptions {
  /** Name read to screen readers and shown in the tooltip. */
  label: string;
  bits: number;
  read(state: PanelState): number;
  /** Always hexadecimal, whatever number format is chosen. */
  hexOnly?: boolean;
  /** How the new value is sent; without it the value cannot be changed. */
  write?(text: string, state: PanelState): FromWebview;
}

function value(options: ValueOptions): HTMLElement {
  const format = (): NumberFormat => (options.hexOnly ? 'hex' : saved.format);
  const button = h(options.write ? 'button' : 'span', {
    class: 'val',
    type: options.write ? 'button' : undefined,
  });
  updates.push((state, base) => {
    const now = options.read(state);
    setText(button, formatNumber(now, options.bits, format()));
    setClass(button, 'changed', now !== options.read(base));
    const title = `${options.label} = ${formatNumber(now, options.bits, 'hex')}H (${now})`;
    button.title = options.write ? `${title} · ${strings.editHint}` : title;
  });
  if (options.write) {
    button.setAttribute('aria-label', options.label);
    button.addEventListener('click', () => {
      if (current) {
        edit(button, editText(options.read(current), options.bits, format()), (text) =>
          post(options.write!(text, current!)),
        );
      }
    });
  }
  return button;
}

/** Puts a text field where `target` is until Enter, Tab, Escape or a
 * click elsewhere. With `over` the field lies on top of `target`
 * instead of taking its place, so that a table keeps its shape. */
function edit(
  target: HTMLElement,
  text: string,
  commit: (text: string) => void,
  over = false,
): void {
  const input = h('input', {
    class: 'val-input',
    type: 'text',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': target.getAttribute('aria-label') ?? undefined,
  });
  input.value = text;
  input.style.width = `${Math.max(text.length + 1, 4)}ch`;
  let done = false;
  const finish = (accept: boolean): void => {
    if (done) {
      return;
    }
    done = true;
    const typed = input.value.trim();
    if (over) {
      input.remove();
    } else {
      input.replaceWith(target);
    }
    if (accept) {
      target.focus();
      if (typed !== '' && typed !== text) {
        commit(typed);
      }
    }
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      // Otherwise the key goes on to press the button that comes back.
      event.preventDefault();
      finish(true);
    } else if (event.key === 'Tab') {
      // Keeps what was typed; the key then moves on from `target`.
      finish(true);
    } else if (event.key === 'Escape') {
      finish(false);
      target.focus();
    }
  });
  input.addEventListener('blur', () => finish(false));
  input.addEventListener('input', () => {
    input.style.width = `${Math.max(input.value.length + 1, 4)}ch`;
  });
  if (over) {
    input.classList.add('over');
    input.style.left = `${target.offsetLeft}px`;
    input.style.top = `${target.offsetTop}px`;
    target.parentElement!.append(input);
  } else {
    target.replaceWith(input);
  }
  input.focus();
  input.select();
}

const setExpression =
  (expression: string) =>
  (text: string): FromWebview => ({ type: 'set', expression, value: text });

/** A named value in a box: the name above, the value below. */
function cell(name: string, options: Omit<ValueOptions, 'label'>): HTMLElement {
  return h(
    'div',
    { class: 'cell' },
    h('span', { class: 'name' }, name),
    value({ label: name, ...options }),
  );
}

const sfrCell = (name: keyof typeof SFR_ADDRESS, settable = true): HTMLElement =>
  cell(name, {
    bits: 8,
    read: (state) => sfr(state, SFR_ADDRESS[name]),
    write: settable ? setExpression(name) : undefined,
  });

/**
 * One tab stop for a table of buttons: the arrow keys, Home and End
 * move inside it, and Tab leaves it. `columns` is how many there are
 * in a row at the moment.
 */
function arrowKeys(items: readonly HTMLElement[], columns: () => number): void {
  let at = 0;
  items.forEach((item, index) => {
    item.tabIndex = index === 0 ? 0 : -1;
    item.addEventListener('focus', () => {
      items[at]!.tabIndex = -1;
      at = index;
      item.tabIndex = 0;
    });
    item.addEventListener('keydown', (event) => {
      const row = columns();
      const to =
        event.key === 'ArrowRight'
          ? index + 1
          : event.key === 'ArrowLeft'
            ? index - 1
            : event.key === 'ArrowDown'
              ? index + row
              : event.key === 'ArrowUp'
                ? index - row
                : event.key === 'Home'
                  ? index - (index % row)
                  : event.key === 'End'
                    ? index - (index % row) + row - 1
                    : undefined;
      if (to !== undefined) {
        event.preventDefault();
        items[Math.min(Math.max(to, 0), items.length - 1)]!.focus();
      }
    });
  });
}

/** A small light with a name: on, or not. */
function lamp(name: string, read: (state: PanelState) => boolean): HTMLElement {
  const node = h('span', { class: 'lamp' }, name);
  updates.push((state) => {
    const on = read(state);
    setClass(node, 'on', on);
    node.title = `${name} = ${on ? 1 : 0}`;
  });
  return node;
}

// ---- sections ----

function section(id: string, title: string, ...body: Child[]): HTMLElement {
  const details = h(
    'details',
    { class: 'section', id },
    h('summary', {}, h('span', { class: 'title' }, title)),
    h('div', { class: 'body' }, ...body),
  );
  details.open = !saved.closed.includes(id);
  details.addEventListener('toggle', () => {
    saved.closed = saved.closed.filter((other) => other !== id);
    if (!details.open) {
      saved.closed.push(id);
    }
    save();
  });
  return details;
}

function statusBar(): HTMLElement {
  const label = h('span', { class: 'state-label' });
  const state = h('span', { class: 'state' }, h('span', { class: 'dot' }), label);
  const pc = h('span', { class: 'mono' });
  const time = h('span', { class: 'muted mono' });
  const formats = h('div', {
    class: 'seg',
    role: 'group',
    'aria-label': strings.numberFormat,
  });
  for (const format of NUMBER_FORMATS) {
    const button = h('button', { type: 'button' }, format.toUpperCase());
    button.addEventListener('click', () => {
      saved.format = format;
      save();
      redraw();
    });
    updates.push(() => {
      button.setAttribute('aria-pressed', String(saved.format === format));
      // Binary is long: the stylesheet lets it wrap.
      setClass(document.body, 'binary', saved.format === 'bin');
    });
    formats.append(button);
  }
  updates.push((now) => {
    setText(label, now.running ? strings.running : strings.paused);
    setClass(state, 'running', now.running);
    setText(pc, `PC ${formatNumber(now.pc, now.pcDigits * 4, 'hex')}`);
    setText(time, `${now.cycles} cycles · ${elapsed(now.cycles, now.megahertz)}`);
  });
  return h(
    'header',
    { class: 'status' },
    h('div', { class: 'status-main' }, state, pc, time),
    formats,
  );
}

function registers(): HTMLElement {
  const flags = h('div', { class: 'flags', role: 'group', 'aria-label': 'PSW' });
  for (const flag of PSW_BITS) {
    const button = h('button', { type: 'button', class: 'flag' }, flag.name);
    if (flag.settable) {
      button.addEventListener('click', () => {
        if (current) {
          const on = (sfr(current, SFR_ADDRESS.PSW) >> flag.bit) & 1;
          post({ type: 'set', expression: `PSW.${flag.bit}`, value: on ? '0' : '1' });
        }
      });
    } else {
      button.disabled = true;
    }
    updates.push((state, base) => {
      const on = (sfr(state, SFR_ADDRESS.PSW) >> flag.bit) & 1;
      const before = (sfr(base, SFR_ADDRESS.PSW) >> flag.bit) & 1;
      setClass(button, 'on', on === 1);
      setClass(button, 'changed', on !== before);
      button.setAttribute('aria-pressed', String(on === 1));
      button.title = `${flag.name} = ${on} · ${flag.settable ? strings.flagHint : strings.parityHint}`;
    });
    flags.append(button);
  }

  const bank = h('span', { class: 'muted' });
  updates.push((state) => setText(bank, `bank ${registerBank(state)}`));
  const bankCells = Array.from({ length: 8 }, (_, n) =>
    cell(`R${n}`, {
      bits: 8,
      read: (state) => state.idata[bankAddress(state, n)] ?? 0,
      write: setExpression(`R${n}`),
    }),
  );

  // The MCS-251 register file, built when a reading first carries it.
  const extra = h('div', { class: 'cells wide' });
  const extraBlock = h(
    'details',
    { class: 'sub-details' },
    h('summary', {}, 'R8–R15 · WRj · DRk'),
    extra,
  );
  extraBlock.hidden = true;
  let extraNames = '';
  const extraUpdates: Update[] = [];
  updates.push((state, base) => {
    const names = state.extra.map((reg) => reg.name).join(' ');
    if (names !== extraNames) {
      extraNames = names;
      extraBlock.hidden = names === '';
      const before = updates.length;
      extra.replaceChildren(
        ...state.extra.map((reg, index) =>
          cell(reg.name, {
            bits: reg.bits,
            read: (s) => s.extra[index]?.value ?? 0,
            // Words and double words are read-only in the debugger.
            write: reg.bits === 8 ? setExpression(reg.name) : undefined,
          }),
        ),
      );
      // `cell` queued its updates on the page's list; keep them here,
      // so that a rebuild does not leave the old ones behind.
      extraUpdates.splice(0, extraUpdates.length, ...updates.splice(before));
    }
    for (const update of extraUpdates) {
      update(state, base);
    }
  });

  return section(
    'registers',
    'Registers',
    h(
      'div',
      { class: 'cells' },
      cell('A', { bits: 8, read: (s) => sfr(s, SFR_ADDRESS.ACC), write: setExpression('ACC') }),
      cell('B', { bits: 8, read: (s) => sfr(s, SFR_ADDRESS.B), write: setExpression('B') }),
      cell('SP', { bits: 8, read: (s) => sfr(s, SFR_ADDRESS.SP), write: setExpression('SP') }),
      cell('DPTR', {
        bits: 16,
        read: (s) => (sfr(s, SFR_ADDRESS.DPH) << 8) | sfr(s, SFR_ADDRESS.DPL),
        write: setExpression('DPTR'),
      }),
      cell('PC', {
        bits: 16,
        read: (s) => s.pc,
        hexOnly: true,
        write: setExpression('PC'),
      }),
      cell('PSW', {
        bits: 8,
        read: (s) => sfr(s, SFR_ADDRESS.PSW),
        write: setExpression('PSW'),
      }),
    ),
    flags,
    h('h3', { class: 'sub' }, 'R0–R7 ', bank),
    h('div', { class: 'cells eight' }, ...bankCells),
    extraBlock,
  );
}

const BITS = [7, 6, 5, 4, 3, 2, 1, 0];

function ports(): HTMLElement {
  const pinButtons: HTMLElement[] = [];
  const rows = [0, 1, 2, 3].map((port) => {
    const pins = h('span', { class: 'bits', role: 'group', 'aria-label': `P${port}` });
    for (const bit of BITS) {
      const name = `P${port}.${bit}`;
      const button = h('button', { type: 'button', class: 'bit', 'aria-label': name });
      button.addEventListener('click', () => {
        if (current) {
          const held = (((current.portInputs[port] ?? 0xff) >> bit) & 1) === 0;
          post({ type: 'set', expression: `P${port}.IN.${bit}`, value: held ? '1' : '0' });
        }
      });
      updates.push((state, base) => {
        const level = ((state.pins[port] ?? 0) >> bit) & 1;
        const held = (((state.portInputs[port] ?? 0xff) >> bit) & 1) === 0;
        setText(button, String(level));
        setClass(button, 'on', level === 1);
        setClass(button, 'held', held);
        setClass(button, 'changed', level !== (((base.pins[port] ?? 0) >> bit) & 1));
        button.setAttribute('aria-pressed', String(held));
        button.title = `${name} = ${level}${held ? ` · ${strings.pinHeld}` : ''}`;
      });
      pins.append(button);
      pinButtons.push(button);
    }
    return h(
      'div',
      { class: 'port-row' },
      h('span', { class: 'name' }, `P${port}`),
      pins,
      value({
        label: `P${port}`,
        bits: 8,
        hexOnly: true,
        read: (state) => sfr(state, SFR_ADDRESS.P0 + port * 0x10),
        write: setExpression(`P${port}`),
      }),
    );
  });
  arrowKeys(pinButtons, () => 8);
  return section(
    'ports',
    'Ports',
    h(
      'div',
      { class: 'ports' },
      h(
        'div',
        { class: 'port-row legend', 'aria-hidden': 'true' },
        h('span'),
        h('span', { class: 'bits' }, ...BITS.map((bit) => h('span', {}, String(bit)))),
        h('span', {}, 'latch'),
      ),
      ...rows,
    ),
    h('p', { class: 'note' }, strings.pinHint),
  );
}

/** Segment outlines on a 44x76 grid. */
const SEGMENT_SHAPES: Record<Segment, { x: number; y: number; w: number; h: number }> = {
  a: { x: 8, y: 0, w: 24, h: 6 },
  f: { x: 0, y: 6, w: 6, h: 28 },
  b: { x: 34, y: 6, w: 6, h: 28 },
  g: { x: 8, y: 34, w: 24, h: 6 },
  e: { x: 0, y: 40, w: 6, h: 28 },
  c: { x: 34, y: 40, w: 6, h: 28 },
  d: { x: 8, y: 68, w: 24, h: 6 },
  dp: { x: 44, y: 68, w: 6, h: 6 },
};

function portPicker(label: string, read: () => number, write: (port: number) => void): HTMLElement {
  const select = h('select', { 'aria-label': label });
  for (const port of [0, 1, 2, 3]) {
    select.append(h('option', { value: String(port) }, `P${port}`));
  }
  select.value = String(read());
  select.addEventListener('change', () => {
    write(Number(select.value));
    save();
    redraw();
  });
  return select;
}

function checkbox(label: string, read: () => boolean, write: (on: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox' });
  input.checked = read();
  input.addEventListener('change', () => {
    write(input.checked);
    save();
    redraw();
  });
  return h('label', { class: 'check' }, input, label);
}

function peripherals(): HTMLElement {
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('class', 'seven-seg');
  svg.setAttribute('viewBox', '-6 -6 62 88');
  svg.setAttribute('role', 'img');
  const shapes = SEGMENTS.map((segment) => {
    const shape = SEGMENT_SHAPES[segment];
    const rect = document.createElementNS(svgNs, 'rect');
    rect.setAttribute('x', String(shape.x));
    rect.setAttribute('y', String(shape.y));
    rect.setAttribute('width', String(shape.w));
    rect.setAttribute('height', String(shape.h));
    rect.setAttribute('rx', segment === 'dp' ? '3' : '2');
    rect.setAttribute('class', 'segment');
    svg.append(rect);
    return rect;
  });
  updates.push((state) => {
    const lit = litSegments(state.pins[saved.segmentPort] ?? 0, saved.commonCathode);
    SEGMENTS.forEach((segment, index) => setClass(shapes[index]!, 'lit', lit[segment]));
    svg.setAttribute(
      'aria-label',
      `7-segment: ${SEGMENTS.filter((segment) => lit[segment]).join(' ') || '-'}`,
    );
  });

  const leds = h('div', { class: 'leds', role: 'img' });
  const dots = BITS.map((bit) => {
    const dot = h('span', { class: 'led' }, h('i'), h('span', {}, String(bit)));
    leds.append(dot);
    return dot;
  });
  updates.push((state) => {
    const level = state.pins[saved.ledPort] ?? 0;
    const lit = BITS.map((bit) => (((level >> bit) & 1) === 1) !== saved.ledActiveLow);
    dots.forEach((dot, index) => setClass(dot, 'lit', lit[index]!));
    leds.setAttribute('aria-label', `LEDs: ${lit.map((on) => (on ? '1' : '0')).join('')}`);
  });

  return section(
    'peripherals',
    'Peripherals',
    h(
      'div',
      { class: 'peripheral' },
      h('div', { class: 'plate' }, svg),
      h(
        'div',
        { class: 'controls' },
        h('h3', { class: 'sub' }, '7-segment'),
        h(
          'label',
          { class: 'pick' },
          strings.onPort,
          portPicker(
            `7-segment ${strings.onPort}`,
            () => saved.segmentPort,
            (port) => (saved.segmentPort = port),
          ),
        ),
        checkbox(
          strings.commonCathode,
          () => saved.commonCathode,
          (on) => (saved.commonCathode = on),
        ),
      ),
    ),
    h(
      'div',
      { class: 'peripheral' },
      h('div', { class: 'plate' }, leds),
      h(
        'div',
        { class: 'controls' },
        h('h3', { class: 'sub' }, 'LEDs'),
        h(
          'label',
          { class: 'pick' },
          strings.onPort,
          portPicker(
            `LEDs ${strings.onPort}`,
            () => saved.ledPort,
            (port) => (saved.ledPort = port),
          ),
        ),
        checkbox(
          strings.activeLow,
          () => saved.ledActiveLow,
          (on) => (saved.ledActiveLow = on),
        ),
      ),
    ),
  );
}

function timersAndSerial(): HTMLElement {
  const rows = [0, 1, 2].map((index) => {
    const read = (state: PanelState) => timers(state)[index]!;
    const mode = h('span', { class: 'muted mode' });
    updates.push((state) => setText(mode, read(state).mode));
    return h(
      'div',
      { class: 'timer-row' },
      h('span', { class: 'name' }, `T${index}`),
      value({ label: `T${index}`, bits: 16, read: (state) => read(state).value }),
      lamp(`TR${index}`, (state) => read(state).running),
      lamp(`TF${index}`, (state) => read(state).overflowed),
      mode,
    );
  });
  return section(
    'timers',
    'Timers & Interrupts',
    h('div', { class: 'timers' }, ...rows),
    h(
      'div',
      { class: 'cells' },
      sfrCell('TMOD'),
      sfrCell('TCON'),
      sfrCell('IE'),
      sfrCell('IP'),
      sfrCell('SCON'),
      // Writing SBUF sends the byte, so it is not offered as an edit.
      sfrCell('SBUF', false),
    ),
    h(
      'div',
      { class: 'lamps' },
      lamp('EA', (s) => (sfr(s, SFR_ADDRESS.IE) & 0x80) !== 0),
      lamp('ES', (s) => (sfr(s, SFR_ADDRESS.IE) & 0x10) !== 0),
      lamp('ET1', (s) => (sfr(s, SFR_ADDRESS.IE) & 0x08) !== 0),
      lamp('EX1', (s) => (sfr(s, SFR_ADDRESS.IE) & 0x04) !== 0),
      lamp('ET0', (s) => (sfr(s, SFR_ADDRESS.IE) & 0x02) !== 0),
      lamp('EX0', (s) => (sfr(s, SFR_ADDRESS.IE) & 0x01) !== 0),
      lamp('TI', (s) => (sfr(s, SFR_ADDRESS.SCON) & 0x02) !== 0),
      lamp('RI', (s) => (sfr(s, SFR_ADDRESS.SCON) & 0x01) !== 0),
    ),
  );
}

function uart(): HTMLElement {
  const log = h('pre', { class: 'uart-log', role: 'log', tabindex: '0', 'aria-label': 'UART' });
  const trimmed = h('p', { class: 'note' }, strings.uartTrimmed);
  let shown: string | undefined;
  updates.push((state) => {
    if (state.uart !== shown) {
      const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
      // New output is added to what is there, which keeps a selection
      // being copied; only a log that lost its beginning is rewritten.
      if (shown !== undefined && shown !== '' && state.uart.startsWith(shown)) {
        log.append(state.uart.slice(shown.length));
      } else {
        log.textContent = state.uart === '' ? strings.uartEmpty : state.uart;
      }
      shown = state.uart;
      setClass(log, 'empty', state.uart === '');
      if (atEnd) {
        log.scrollTop = log.scrollHeight;
      }
    }
    trimmed.hidden = state.uartTotal <= state.uart.length;
  });
  const input = h('input', {
    type: 'text',
    class: 'text',
    placeholder: strings.uartPlaceholder,
    'aria-label': strings.uartPlaceholder,
    spellcheck: 'false',
    autocomplete: 'off',
  });
  const form = h(
    'form',
    { class: 'uart-form' },
    input,
    h('button', { type: 'submit', class: 'action' }, strings.send),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (input.value !== '') {
      post({ type: 'uart', text: input.value });
      input.value = '';
    }
  });
  return section('uart', 'UART', trimmed, log, form);
}

function memory(): HTMLElement {
  const grid = h('div', { class: 'ram' });
  const cells: HTMLButtonElement[] = [];
  for (let address = 0; address < 256; address++) {
    if (address % 8 === 0) {
      grid.append(h('span', { class: 'addr' }, formatNumber(address, 8, 'hex')));
    }
    const button = h('button', { type: 'button', class: 'byte' });
    button.addEventListener('click', () => {
      if (current) {
        edit(
          button,
          formatNumber(current.idata[address] ?? 0, 8, 'hex'),
          (text) => post({ type: 'ram', address, value: ramInput(text) }),
          true,
        );
      }
    });
    cells.push(button);
    grid.append(button);
  }
  arrowKeys(cells, () => getComputedStyle(grid).gridTemplateColumns.split(' ').length - 1);
  const lastValue = new Array<number>(256).fill(-1);
  updates.push((state, base) => {
    const sp = sfr(state, SFR_ADDRESS.SP);
    const bank = registerBank(state) * 8;
    for (let address = 0; address < 256; address++) {
      const byte = state.idata[address] ?? 0;
      const node = cells[address]!;
      if (lastValue[address] !== byte) {
        lastValue[address] = byte;
        node.textContent = formatNumber(byte, 8, 'hex');
        node.title = `${formatNumber(address, 8, 'hex')}H = ${formatNumber(byte, 8, 'hex')}H (${byte}) '${asciiOf(byte)}'`;
        node.setAttribute('aria-label', `${formatNumber(address, 8, 'hex')}H`);
        setClass(node, 'zero', byte === 0);
      }
      setClass(node, 'changed', byte !== (base.idata[address] ?? 0));
      setClass(node, 'sp', address === sp);
      setClass(node, 'bank', address >= bank && address < bank + 8);
    }
  });

  const stack = h('div', { class: 'stack' });
  let stackShown = '';
  updates.push((state) => {
    const rows = stackTop(state, 8);
    const key = rows.map((row) => `${row.address}:${row.value}`).join(',');
    if (key === stackShown) {
      return;
    }
    stackShown = key;
    stack.replaceChildren(
      ...(rows.length === 0
        ? [h('span', { class: 'muted' }, strings.stackEmpty)]
        : rows.map((row, index) =>
            h(
              'span',
              { class: index === 0 ? 'stack-item top' : 'stack-item' },
              h('span', { class: 'muted' }, `${formatNumber(row.address, 8, 'hex')} `),
              formatNumber(row.value, 8, 'hex'),
            ),
          )),
    );
  });

  return section(
    'memory',
    'Internal RAM',
    grid,
    h(
      'div',
      { class: 'ram-key' },
      h('span', { class: 'key bank' }, 'R0–R7'),
      h('span', { class: 'key sp' }, 'SP'),
    ),
    h('h3', { class: 'sub' }, 'Stack ', h('span', { class: 'muted' }, 'top first')),
    stack,
  );
}

// ---- the page ----

const machine = h(
  'main',
  { class: 'machine' },
  statusBar(),
  h(
    'div',
    { class: 'sections' },
    registers(),
    ports(),
    peripherals(),
    timersAndSerial(),
    uart(),
    memory(),
  ),
  h('p', { class: 'note legend-note' }, h('span', { class: 'swatch' }), strings.changedLegend),
);
machine.hidden = true;

const startButton = h('button', { type: 'button', class: 'action primary' }, strings.start);
startButton.addEventListener('click', () => post({ type: 'start' }));
const idle = h(
  'div',
  { class: 'idle' },
  h('h2', {}, strings.idleTitle),
  h('p', {}, strings.idleBody),
  startButton,
);

const toast = h('div', { class: 'toast', role: 'alert' });
toast.hidden = true;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function showError(message: string): void {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.hidden = true), 6000);
}
toast.addEventListener('click', () => (toast.hidden = true));

document.body.append(idle, machine, toast);

let base: PanelState | undefined;
function redraw(): void {
  if (current && base) {
    for (const update of updates) {
      update(current, base);
    }
  }
}

window.addEventListener('message', (event: MessageEvent<ToWebview>) => {
  const message = event.data;
  if (message.type === 'state') {
    current = message.state;
    base = baseline.next(message.state, message.session);
    idle.hidden = true;
    machine.hidden = false;
    redraw();
  } else if (message.type === 'idle') {
    current = undefined;
    base = undefined;
    baseline.reset();
    machine.hidden = true;
    idle.hidden = false;
  } else {
    showError(message.message);
  }
});

post({ type: 'ready' });
