import { describe, it, expect, beforeEach } from 'vitest';
import path from 'path';
import fs from 'fs';
import Shell from '../index.js';
import Terminal from '../lib/Terminal.js';
import { ScreenBuffer } from '../lib/terminal/ScreenBuffer.js';
import { DomRenderer, detectRowLinks } from '../lib/terminal/DomRenderer.js';
import Pico from '../demo/pico.js';

function createMockDom() {
    const windowListeners = {};
    const makeElement = (tag = 'div') => {
        const el = {
            tagName: tag.toUpperCase(),
            style: {},
            className: '',
            textContent: '',
            _innerHTML: '',
            children: [],
            parentNode: null,
            classList: {
                _set: new Set(),
                add(c) { this._set.add(c); },
                remove(c) { this._set.delete(c); },
                contains(c) { return this._set.has(c); }
            },
            _listeners: {},
            appendChild(child) {
                child.parentNode = el;
                this.children.push(child);
                return child;
            },
            removeChild(child) {
                const idx = this.children.indexOf(child);
                if (idx !== -1) {
                    this.children.splice(idx, 1);
                    child.parentNode = null;
                }
                return child;
            },
            setAttribute(k, v) { this[k] = v; },
            addEventListener(ev, fn) {
                if (!this._listeners[ev]) this._listeners[ev] = [];
                this._listeners[ev].push(fn);
            },
            removeEventListener(ev, fn) {
                const list = this._listeners[ev];
                if (!list) return;
                const i = list.indexOf(fn);
                if (i !== -1) list.splice(i, 1);
            },
            dispatchEvent(ev, payload = {}) {
                const fns = this._listeners[ev] || [];
                for (const fn of fns) fn(payload);
            },
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 480 }),
            querySelectorAll: () => [],
            closest(selector) {
                const targetTag = String(selector || '').toUpperCase();
                let curr = el;
                while (curr) {
                    if (curr.tagName === targetTag) return curr;
                    curr = curr.parentNode;
                }
                return null;
            }
        };
        Object.defineProperty(el, 'innerHTML', {
            configurable: true,
            get() { return this._innerHTML; },
            set(v) { this._innerHTML = v; }
        });
        return el;
    };

    globalThis.window = {
        addEventListener(ev, fn) {
            if (!windowListeners[ev]) windowListeners[ev] = [];
            windowListeners[ev].push(fn);
        },
        removeEventListener(ev, fn) {
            const list = windowListeners[ev];
            if (!list) return;
            const i = list.indexOf(fn);
            if (i !== -1) list.splice(i, 1);
        },
        dispatchEvent(ev, payload = {}) {
            const fns = windowListeners[ev] || [];
            for (const fn of fns) fn(payload);
        }
    };

    globalThis.document = {
        createElement: (tag) => makeElement(tag),
        head: makeElement('head')
    };

    return { makeElement, windowListeners };
}

function waitForReady(shell) {
    return new Promise(resolve => {
        const check = status => {
            if (status === Shell.STATUS_READY) {
                shell.removeListener('status', check);
                resolve();
            }
        };
        shell.on('status', check);
    });
}

describe('Terminal decoupling and Shell resolution', () => {
    beforeEach(() => {
        createMockDom();
    });

    it('instantiates with options.cli directly', () => {
        delete globalThis.Shell;
        delete globalThis.shell;

        const customShell = new Shell({ cwd: '/test' });
        const term = new Terminal({
            el: document.createElement('div'),
            cli: customShell
        });

        expect(term.cli).toBe(customShell);
    });

    it('instantiates with options.Shell constructor', () => {
        delete globalThis.Shell;
        delete globalThis.shell;

        const term = new Terminal({
            el: document.createElement('div'),
            Shell: Shell,
            cwd: '/test'
        });

        expect(term.cli).toBeInstanceOf(Shell);
    });

    it('instantiates with globalThis.Shell fallback', () => {
        globalThis.Shell = Shell;

        const term = new Terminal({
            el: document.createElement('div'),
            cwd: '/test'
        });

        expect(term.cli).toBeInstanceOf(Shell);
    });

    it('throws a helpful error when no Shell or cli is available', () => {
        delete globalThis.Shell;
        delete globalThis.shell;

        expect(() => {
            new Terminal({
                el: document.createElement('div'),
                Shell: null
            });
        }).toThrow(/Shell is required by Terminal/);
    });

    it('can be required as a CommonJS module via dist/terminal.cjs.js', () => {
        const { createRequire } = require('module');
        const cjsRequire = createRequire(import.meta.url);
        const CjsTerminal = cjsRequire('../dist/terminal.cjs.js');
        const TermClass = CjsTerminal.default || CjsTerminal;
        expect(typeof TermClass).toBe('function');

        const customShell = new Shell({ cwd: '/test' });
        const term = new TermClass({
            el: document.createElement('div'),
            cli: customShell
        });
        expect(term.cli).toBe(customShell);
    });
});

describe('VT100 / ANSI Terminal Emulation & Line Rewriting', () => {
    let term;
    let container;

    beforeEach(() => {
        createMockDom();
        container = document.createElement('div');
        term = new Terminal({
            el: container,
            Shell: false,
            cols: 80,
            rows: 24,
            cursor: 'block'
        });
    });

    it('rewrites lines in-place using carriage return (\\r) and erase-in-line (\\x1b[K)', () => {
        term.write('Downloading: 10%');
        expect(term.getLineText(0)).toBe('Downloading: 10%');

        term.write('\rDownloading: 55% (fast)');
        expect(term.getLineText(0)).toBe('Downloading: 55% (fast)');

        term.write('\r\x1b[2KDone!');
        expect(term.getLineText(0)).toBe('Done!');
        expect(term.getLineText(1)).toBe('');
    });

    it('supports cursor addressing (CUP), relative movement (CUU/CUD/CUF/CUB), and save/restore (DECSC/DECRC)', () => {
        term.write('\x1b[5;10HHello');
        expect(term.getLineText(4)).toBe('         Hello');

        // Save cursor, jump to row 1 col 1, write Header, then restore cursor and continue writing
        term.write('\x1b7\x1b[1;1HHeader\x1b8 World!');
        expect(term.getLineText(0)).toBe('Header');
        expect(term.getLineText(4)).toBe('         Hello World!');

        // Move up 2 rows, back 6 cols
        term.write('\x1b[2A\x1b[6DAbove');
        expect(term.getLineText(2)).toBe('               Above');
    });

    it('supports DEC Special Graphics (ACS) box drawing characters used by blessed', () => {
        term.write('\x1b(0lqqqk\r\nx\x1b(BHi!\x1b(0x\r\nmqqqj\x1b(B');
        expect(term.getLineText(0)).toBe('┌───┐');
        expect(term.getLineText(1)).toBe('│Hi!│');
        expect(term.getLineText(2)).toBe('└───┘');
    });

    it('supports alternate screen buffer (\\x1b[?1049h / \\x1b[?1049l) and restores primary screen on exit', () => {
        term.writeln('Primary Line 1');
        term.writeln('Primary Line 2');
        expect(term.getLineText(0)).toBe('Primary Line 1');
        expect(term.getLineText(1)).toBe('Primary Line 2');

        // Enter alt screen
        term.write('\x1b[?1049h\x1b[1;1HFull Screen App Content');
        expect(term.screen.isAltScreen).toBe(true);
        expect(term.getLineText(0)).toBe('Full Screen App Content');
        expect(term.getLineText(1)).toBe('');

        // Exit alt screen -> primary buffer & cursor restored
        term.write('\x1b[?1049l');
        expect(term.screen.isAltScreen).toBe(false);
        expect(term.getLineText(0)).toBe('Primary Line 1');
        expect(term.getLineText(1)).toBe('Primary Line 2');
    });

    it('supports scroll regions (DECSTBM) and insert/delete lines & chars', () => {
        term.write('\x1b[1;1HFixed Header');
        term.write('\x1b[2;1HRow A');
        term.write('\x1b[3;1HRow B');
        term.write('\x1b[4;1HRow C');
        term.write('\x1b[5;1HFixed Footer');

        // Set scroll region to rows 2..4 and scroll up 1 line
        term.write('\x1b[2;4r\x1b[4;1H\nNew Row D');
        expect(term.getLineText(0)).toBe('Fixed Header');
        expect(term.getLineText(1)).toBe('Row B');
        expect(term.getLineText(2)).toBe('Row C');
        expect(term.getLineText(3)).toBe('New Row D');
        expect(term.getLineText(4)).toBe('Fixed Footer');

        // Reset scroll region and test insert/delete chars (ICH/DCH)
        term.write('\x1b[r\x1b[6;1HWorld\x1b[6;1H\x1b[6@Hello ');
        expect(term.getLineText(5)).toBe('Hello World');
        term.write('\x1b[6;1H\x1b[6P');
        expect(term.getLineText(5)).toBe('World');
    });

    it('renders SGR 16-color classes, 256-color palette, and 24-bit RGB styles', () => {
        term.write('\x1b[1;31mRedBold\x1b[0m \x1b[38;5;208mOrange256\x1b[0m \x1b[48;2;10;20;30mTrueBg\x1b[0m');
        const rowHtml = term.renderer._rowElements[0].innerHTML;
        expect(rowHtml).toContain('ansi-red-fg');
        expect(rowHtml).toContain('font-weight:bold');
        expect(rowHtml).toContain('color:rgb(255, 135, 0)');
        expect(rowHtml).toContain('background-color:rgb(10, 20, 30)');
    });

    it('replies to DSR (\\x1b[6n) cursor position and DA (\\x1b[c) queries via onData', () => {
        const responses = [];
        term.onData(d => responses.push(d));

        term.write('\x1b[4;12H\x1b[6n\x1b[c');
        expect(responses).toEqual(['\x1b[4;12R', '\x1b[?1;2c']);
    });
});

describe('HTTP / URL Auto-Linking and OSC 8 Hyperlinks', () => {
    let term;

    beforeEach(() => {
        createMockDom();
        term = new Terminal({
            el: document.createElement('div'),
            Shell: false,
            cols: 100,
            rows: 10
        });
    });

    it('auto-detects http/https/mailto/tel links and excludes trailing punctuation', () => {
        term.writeln('Visit https://example.com/docs/path?x=1, or mailto:test@example.com.');
        const html = term.renderer._rowElements[0].innerHTML;
        expect(html).toContain('<a href="https://example.com/docs/path?x=1" target="_blank" rel="noopener noreferrer" class="terminal__link">https://example.com/docs/path?x=1</a>,');
        expect(html).toContain('<a href="mailto:test@example.com" target="_blank" rel="noopener noreferrer" class="terminal__link">mailto:test@example.com</a>.');
    });

    it('renders OSC 8 explicit hyperlinks and blocks unsafe javascript: URLs', () => {
        term.writeln('\x1b]8;;https://vibestac.kr\x07VibeStack\x1b]8;;\x07 and \x1b]8;;javascript:alert(1)\x07Evil\x1b]8;;\x07');
        const html = term.renderer._rowElements[0].innerHTML;
        expect(html).toContain('<a href="https://vibestac.kr" target="_blank" rel="noopener noreferrer" class="terminal__link">VibeStack</a>');
        expect(html).not.toContain('javascript:alert');
    });

    it('excludes Unicode box-drawing characters from auto-detected URLs', () => {
        term.writeln('│https://github.com/user/repo│');
        const html = term.renderer._rowElements[0].innerHTML;
        expect(html).toContain('<a href="https://github.com/user/repo" target="_blank" rel="noopener noreferrer" class="terminal__link">https://github.com/user/repo</a>│');
        expect(html).not.toContain('repo│</a>');
    });

    it('does not override explicit OSC 8 cell.link with AUTO_URL_REGEX', () => {
        term.writeln('\x1b]8;;https://explicit.example\x07https://text.example\x1b]8;;\x07/extra');
        const html = term.renderer._rowElements[0].innerHTML;
        expect(html).toContain('<a href="https://explicit.example" target="_blank" rel="noopener noreferrer" class="terminal__link">https://text.example</a>/extra');
    });

    it('clears SGR flags and unclosed OSC 8 links on eraseInDisplay (\\x1b[2J)', () => {
        // Leave underline and OSC-8 link open, then clear screen
        term.write('\x1b[4m\x1b]8;;https://leaked.example\x07linktext');
        term.write('\x1b[2J\x1b[Hfresh');

        const row0 = term.screen.grid[0];
        // Cleared trailing cells must not inherit underline or link
        expect(row0[10].flags).toBe(0);
        expect(row0[10].link).toBeNull();
        // Subsequent text after \x1b[2J must not inherit the unclosed OSC-8 link
        expect(row0[0].ch).toBe('f');
        expect(row0[0].link).toBeNull();
        expect(term.screen.curLink).toBeNull();
    });
});

describe('Mouse Tracking & Scrollback Support', () => {
    let term;

    beforeEach(() => {
        createMockDom();
        term = new Terminal({
            el: document.createElement('div'),
            Shell: false,
            cols: 80,
            rows: 10
        });
    });

    it('encodes SGR mouse press, drag, release, and wheel events when ?1002h and ?1006h are enabled', () => {
        const events = [];
        term.onData(d => events.push(d));

        term.write('\x1b[?1002h\x1b[?1006h');
        term.sendMouse('mousedown', { button: 0, col: 12, row: 5 });
        term.sendMouse('mousemove', { button: 0, col: 15, row: 5 });
        term.sendMouse('mouseup', { button: 0, col: 15, row: 5 });
        term.sendMouse('wheel', { col: 10, row: 3, deltaY: -100 });

        expect(events).toEqual([
            '\x1b[<0;12;5M',
            '\x1b[<32;15;5M',
            '\x1b[<0;15;5m',
            '\x1b[<64;10;3M'
        ]);
    });

    it('scrolls the primary scrollback buffer on mouse wheel when mouse tracking is off', () => {
        for (let i = 1; i <= 15; i++) {
            term.writeln(`Line ${i}`);
        }
        // Bottom of viewport shows Line 7..15 + empty prompt line
        expect(term.screen.viewportOffset).toBe(0);
        term.sendMouse('wheel', { deltaY: -120 });
        expect(term.screen.viewportOffset).toBe(3);

        // Typing snaps viewport back to bottom
        term.sendKey('a');
        expect(term.screen.viewportOffset).toBe(0);
    });

    it('subtracts CSS padding on container element when computing mouse coordinates', () => {
        const el = document.createElement('div');
        el.getBoundingClientRect = () => ({ left: 100, top: 50, width: 800, height: 480 });
        globalThis.window.getComputedStyle = () => ({
            paddingLeft: '38px',
            paddingTop: '20px'
        });
        const origCreate = globalThis.document.createElement;
        globalThis.document.createElement = (tag) => {
            const node = origCreate(tag);
            if (tag === 'span') {
                node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 20 });
            }
            return node;
        };

        try {
            const paddedTerm = new Terminal({
                el,
                Shell: false,
                cols: 80,
                rows: 24
            });
            const events = [];
            paddedTerm.onData(d => events.push(d));
            paddedTerm.write('\x1b[?1000h\x1b[?1006h');

            // clientX = 100 (box.left) + 38 (padLeft) + 25 (2.5 cells) => col 3
            // clientY = 50 (box.top) + 20 (padTop) + 45 (2.25 cells) => row 3
            el.dispatchEvent('mousedown', { button: 0, clientX: 163, clientY: 115 });
            el.dispatchEvent('mouseup', { button: 0, clientX: 163, clientY: 115 });

            expect(events).toEqual([
                '\x1b[<0;3;3M',
                '\x1b[<0;3;3m'
            ]);
            paddedTerm.destroy();
        } finally {
            globalThis.document.createElement = origCreate;
            delete globalThis.window.getComputedStyle;
        }
    });

    it('preserves SGR mouse sequences in parseVtKeys and delivers them to InteractiveCommand.onInput', async () => {
        const { parseVtKeys } = require('../lib/TtyStream.js');
        expect(parseVtKeys('\x1b[<0;12;5M\x1b[<0;12;5ma\x1b[<64;10;3M')).toEqual([
            '\x1b[<0;12;5M',
            '\x1b[<0;12;5m',
            'a',
            '\x1b[<64;10;3M'
        ]);

        const receivedInputs = [];
        class MouseTui extends Shell.InteractiveCommand {
            static get name() { return 'mousetui'; }
            run() {
                this.stdout.write('\x1b[?1000h\x1b[?1006h');
                return new Promise((resolve) => {
                    this._done = resolve;
                });
            }
            onInput(key) {
                receivedInputs.push(key);
                if (key === 'q' && this._done) {
                    this._done();
                }
            }
        }

        const mouseShell = new Shell({ filesystem: { root: {} }, cwd: '/root', hostname: 'brsh' });
        const ready = waitForReady(mouseShell);
        const mouseTerm = new Terminal({
            el: document.createElement('div'),
            cli: mouseShell,
            cols: 80,
            rows: 24
        });
        await ready;

        mouseShell.context.setCommand(MouseTui);
        const done = waitForReady(mouseShell);
        mouseShell.onCommand('mousetui');
        await new Promise(r => setTimeout(r, 30));

        mouseTerm.sendMouse('mousedown', { button: 0, col: 12, row: 5 });
        mouseTerm.sendMouse('mouseup', { button: 0, col: 12, row: 5 });
        mouseTerm.sendMouse('wheel', { col: 10, row: 3, deltaY: -100 });
        mouseTerm.sendKey('q');
        await done;

        expect(receivedInputs).toEqual([
            '\x1b[<0;12;5M',
            '\x1b[<0;12;5m',
            '\x1b[<64;10;3M',
            'q'
        ]);
        mouseTerm.destroy();
    });
});

describe('brsh Shell Integration, Line Editing, and Full-Screen Apps', () => {
    let shell;
    let term;

    beforeEach(async () => {
        createMockDom();
        shell = new Shell({
            filesystem: {
                root: {
                    'hello.txt': 'Hello from file'
                }
            },
            cwd: '/root',
            hostname: 'brsh'
        });
        shell.context.setCommand(Pico);
        const ready = waitForReady(shell);
        term = new Terminal({
            el: document.createElement('div'),
            cli: shell,
            cols: 80,
            rows: 24,
            cursor: 'blink'
        });
        await ready;
    });

    it('supports interactive line editing, cursor movement, history, and running commands', async () => {
        expect(term.getLineText(0)).toBe('brsh:root$');

        for (const ch of 'echo world') term.sendKey(ch);
        expect(term.getLineText(0)).toBe('brsh:root$ echo world');

        // Move back one word (Alt+ArrowLeft) and insert "hello "
        term.sendKey('ArrowLeft', { alt: true });
        for (const ch of 'hello ') term.sendKey(ch);
        expect(term.getLineText(0)).toBe('brsh:root$ echo hello world');

        const done = waitForReady(shell);
        term.sendKey('Enter');
        await done;

        expect(term.getLineText(0)).toBe('brsh:root$ echo hello world');
        expect(term.getLineText(1)).toBe('hello world');
        expect(term.getLineText(2)).toBe('brsh:root$');

        // Navigate history up
        term.sendKey('ArrowUp');
        expect(term.getLineText(2)).toBe('brsh:root$ echo hello world');

        // Delete word with Alt+Backspace
        term.sendKey('Backspace', { alt: true });
        expect(term.getLineText(2)).toBe('brsh:root$ echo hello');
    });

    it('edits wrapped input lines in-place on backspace without repeating onto next line', async () => {
        const narrowShell = new Shell({
            filesystem: { root: {} },
            cwd: '/root',
            hostname: 'brsh'
        });
        const ready = waitForReady(narrowShell);
        // Narrow terminal to 40 columns so input easily wraps
        const narrowTerm = new Terminal({
            el: document.createElement('div'),
            cli: narrowShell,
            cols: 40,
            rows: 10
        });
        await ready;

        // Prompt is 'brsh:root$ ' (11 chars). Typing 35 chars = 46 chars total (row 0 has 40, row 1 has 6).
        for (const ch of '12345678901234567890123456789012345') narrowTerm.sendKey(ch);
        expect(narrowTerm.getLineText(0)).toBe('brsh:root$ 12345678901234567890123456789');
        expect(narrowTerm.getLineText(1)).toBe('012345');
        expect(narrowTerm.screen.cursorRow).toBe(1);

        // Backspace should edit row 1 in-place rather than repeating the line onto row 2
        narrowTerm.sendKey('Backspace');
        expect(narrowTerm.getLineText(0)).toBe('brsh:root$ 12345678901234567890123456789');
        expect(narrowTerm.getLineText(1)).toBe('01234');
        expect(narrowTerm.getLineText(2)).toBe('');
        expect(narrowTerm.screen.cursorRow).toBe(1);

        // Backspacing across the wrap boundary restores cursor cleanly back to row 0
        for (let i = 0; i < 5; i++) narrowTerm.sendKey('Backspace');
        expect(narrowTerm.getLineText(0)).toBe('brsh:root$ 12345678901234567890123456789');
        expect(narrowTerm.getLineText(1)).toBe('');
        narrowTerm.sendKey('Backspace');
        expect(narrowTerm.getLineText(0)).toBe('brsh:root$ 1234567890123456789012345678');
        expect(narrowTerm.screen.cursorRow).toBe(0);
        expect(narrowTerm.screen.cursorCol).toBe(39);
    });

    it('keeps cursor element visible when arrowing through input in blink mode', async () => {
        expect(term.renderer.cursorStyle).toBe('blink');
        for (const ch of 'abcde') term.sendKey(ch);

        // Arrow left across input characters; cursor span is rendered on each step
        const rowEl = term._cmdList.children[0];
        term.sendKey('ArrowLeft');
        expect(rowEl.innerHTML).toContain('class="terminal__cursor blink">e</span>');

        term.sendKey('ArrowLeft');
        expect(rowEl.innerHTML).toContain('class="terminal__cursor blink">d</span>');
    });

    it('runs pico in the alternate screen buffer and restores shell screen on exit', async () => {
        await shell.onCommand('echo before-pico');
        expect(term.getLineText(0)).toContain('before-pico');

        // Start pico
        const picoDone = waitForReady(shell);
        shell.onCommand('pico notes.txt');
        await new Promise(r => setTimeout(r, 20));

        expect(term.screen.isAltScreen).toBe(true);
        expect(term.getLineText(0)).toContain('pico  notes.txt');

        // Type inside pico, save (^S), and exit (^X)
        for (const ch of 'Real terminal text') term.sendKey(ch);
        term.sendKey('s', { ctrl: true });
        term.sendKey('x', { ctrl: true });
        await picoDone;

        expect(term.screen.isAltScreen).toBe(false);
        expect(term.getLineText(0)).toContain('before-pico');
        expect(shell.context.fs._getFileRaw('/root/notes.txt')).toBe('Real terminal text');
    });

    it('allows a brsh Command to control the terminal directly via this.stdout and this.stdin', async () => {
        class BlessedLikeCmd extends Shell.Command {
            static get name() { return 'tuicmd'; }
            run() {
                return new Promise(resolve => {
                    this.stdin.setEncoding('utf8');
                    this.stdin.setRawMode(true);
                    this.stdout.write(
                        '\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H' +
                        '\x1b(0lqqqqqqqqqqqqqqk\x1b(B\r\n' +
                        '\x1b(0x\x1b(B Status: IDLE \x1b(0x\x1b(B\r\n' +
                        '\x1b(0mqqqqqqqqqqqqqqj\x1b(B'
                    );

                    this.stdin.on('data', (chunk) => {
                        if (chunk.startsWith('\x1b[<0;')) {
                            // Mouse click received via this.stdin -> rewrite row 2 in-place via this.stdout
                            this.stdout.write('\x1b[2;3HStatus: CLICK');
                        } else if (chunk === 'q') {
                            this.stdout.write('\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l');
                            this.stdin.setRawMode(false);
                            resolve();
                        }
                    });
                });
            }
        }

        shell.context.setCommand(BlessedLikeCmd);
        const cmdDone = waitForReady(shell);
        shell.onCommand('tuicmd');
        await new Promise(r => setTimeout(r, 20));

        expect(term.screen.isAltScreen).toBe(true);
        expect(term.getLineText(0)).toBe('┌──────────────┐');
        expect(term.getLineText(1)).toBe('│ Status: IDLE │');
        expect(term.getLineText(2)).toBe('└──────────────┘');

        // Click inside the TUI box -> routed through shell.stdin -> cmd.stdin
        term.sendMouse('mousedown', { button: 0, col: 5, row: 2 });
        expect(term.getLineText(1)).toBe('│ Status: CLICK│');

        // Press 'q' to exit TUI command
        term.sendKey('q');
        await cmdDone;

        expect(term.screen.isAltScreen).toBe(false);
        expect(term.getLineText(0)).toContain('brsh:root$ tuicmd');
    });

    it('runs a full-screen ReplCommand (used by wbt interactive REPLs) and restores screen on exit', async () => {
        class DemoRepl extends Shell.ReplCommand {
            static get name() { return 'demorepl'; }
            shouldBeInteractive() { return true; }
            getReplTitle() { return 'Demo Interactive REPL'; }
            getReplPrompt() { return 'demo> '; }
            async evaluateReplLine(line) {
                return { output: [`result: ${line.toUpperCase()}`] };
            }
        }

        shell.context.setCommand(DemoRepl);
        const replDone = waitForReady(shell);
        shell.onCommand('demorepl');
        await new Promise(r => setTimeout(r, 30));

        expect(term.screen.isAltScreen).toBe(true);
        expect(term.getLineText(0)).toContain('Demo Interactive REPL');

        for (const ch of 'hello repl') term.sendKey(ch);
        term.sendKey('Enter');
        await new Promise(r => setTimeout(r, 30));

        expect(term.getScreenText()).toContain('demo> hello repl');
        expect(term.getScreenText()).toContain('result: HELLO REPL');

        // Exit REPL with Ctrl+D
        term.sendKey('d', { ctrl: true });
        await replDone;

        expect(term.screen.isAltScreen).toBe(false);
        expect(term.getLineText(0)).toContain('brsh:root$ demorepl');
    });

    it('runs nano text editor in Terminal alternate screen and restores screen on exit', async () => {
        const FIXTURE_NANO_WASM = path.resolve(import.meta.dirname, 'fixtures/nano.wasm');
        if (!fs.existsSync(FIXTURE_NANO_WASM)) return;
        const bytes = fs.readFileSync(FIXTURE_NANO_WASM);
        const Wbt = (await import('../lib/wbt/index.js')).default.configure({
            fetch: async () => ({
                ok: true,
                status: 200,
                arrayBuffer: async () => bytes.buffer
            })
        });
        shell.context.setCommand(Wbt);
        await shell.onCommand('wbt install nano');

        const nanoDone = waitForReady(shell);
        shell.onCommand('nano');
        await new Promise(r => setTimeout(r, 80));

        expect(term.screen.isAltScreen).toBe(true);
        expect(term.getScreenText()).toContain('GNU nano 8.0');

        // Exit nano with Ctrl+X
        term.sendKey('x', { ctrl: true });
        await nanoDone;

        expect(term.screen.isAltScreen).toBe(false);
    });

    it('runs nano text editor opening a file and displaying its content', async () => {
        const FIXTURE_NANO_WASM = path.resolve(import.meta.dirname, 'fixtures/nano.wasm');
        if (!fs.existsSync(FIXTURE_NANO_WASM)) return;
        const bytes = fs.readFileSync(FIXTURE_NANO_WASM);
        const Wbt = (await import('../lib/wbt/index.js')).default.configure({
            fetch: async () => ({
                ok: true,
                status: 200,
                arrayBuffer: async () => bytes.buffer
            })
        });
        shell.context.setCommand(Wbt);
        await shell.onCommand('wbt install nano');

        shell.context.fs.setFileByPath('greeting.txt', 'Hello from inside nano buffer!', true);

        const nanoDone = waitForReady(shell);
        shell.onCommand('nano greeting.txt');
        await new Promise(r => setTimeout(r, 80));

        expect(term.screen.isAltScreen).toBe(true);
        expect(term.getScreenText()).toContain('greeting.txt');
        expect(term.getScreenText()).toContain('Hello from inside nano buffer!');
        expect(term.getScreenText()).not.toContain('does not exist');

        // Exit nano with Ctrl+X
        term.sendKey('x', { ctrl: true });
        await nanoDone;

        expect(term.screen.isAltScreen).toBe(false);
    });
});

describe('TUI (blessed-style) Application over Virtual TTY & Real zsh PTY Compatibility', () => {
    beforeEach(() => {
        createMockDom();
    });

    it('renders a blessed-style TUI application with box borders, scroll regions, mouse & keyboard over createTty()', () => {
        const term = new Terminal({
            el: document.createElement('div'),
            Shell: false,
            cols: 40,
            rows: 10
        });

        term.writeln('Shell history before TUI');
        const tty = term.createTty();
        expect(tty.stdin.isTTY).toBe(true);
        expect(tty.stdout.isTTY).toBe(true);
        expect(tty.stdout.getWindowSize()).toEqual([40, 10]);

        const receivedInput = [];
        tty.stdin.setEncoding('utf8');
        tty.stdin.on('data', d => receivedInput.push(d));

        // Simulate blessed entering alt screen, hiding cursor, enabling SGR mouse, and drawing a bordered box
        tty.stdout.write(
            '\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H' +
            '\x1b(0lqqqqqqqqqqqqqqqqqqk\x1b(B\r\n' +
            '\x1b(0x\x1b(B \x1b[1;32mBlessed TUI Box\x1b[0m  \x1b(0x\x1b(B\r\n' +
            '\x1b(0x\x1b(B > Item 1         \x1b(0x\x1b(B\r\n' +
            '\x1b(0x\x1b(B   Item 2         \x1b(0x\x1b(B\r\n' +
            '\x1b(0mqqqqqqqqqqqqqqqqqqj\x1b(B'
        );

        expect(term.screen.isAltScreen).toBe(true);
        expect(term.screen.cursorVisible).toBe(false);
        expect(term.getLineText(0)).toBe('┌──────────────────┐');
        expect(term.getLineText(1)).toBe('│ Blessed TUI Box  │');
        expect(term.getLineText(2)).toBe('│ > Item 1         │');
        expect(term.getLineText(3)).toBe('│   Item 2         │');
        expect(term.getLineText(4)).toBe('└──────────────────┘');

        // Send key navigation and mouse click to the TUI app
        term.sendKey('ArrowDown');
        term.sendMouse('mousedown', { button: 0, col: 5, row: 4 });
        expect(receivedInput).toEqual(['\x1b[B', '\x1b[<0;5;4M']);

        // Update only rows 3 & 4 in-place via cursor addressing (like blessed smartCSR)
        tty.stdout.write('\x1b[3;3H  Item 1\x1b[4;3H> Item 2');
        expect(term.getLineText(2)).toBe('│   Item 1         │');
        expect(term.getLineText(3)).toBe('│ > Item 2         │');

        // Exit TUI app
        tty.stdout.write('\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l');
        tty.dispose();

        expect(term.screen.isAltScreen).toBe(false);
        expect(term.getLineText(0)).toBe('Shell history before TUI');
    });

    it('spawns and interacts with a real shell process in a PTY', async () => {
        const req = typeof require === 'function' ? require : null;
        const fs = req ? req('fs') : null;
        const candidates = [
            { cmd: '/bin/zsh', args: ['-f'], prompt: 'zsh-pty$ ', promptRegex: /zsh-pty\$/ },
            { cmd: '/usr/bin/zsh', args: ['-f'], prompt: 'zsh-pty$ ', promptRegex: /zsh-pty\$/ },
            { cmd: '/bin/bash', args: ['--norc', '--noprofile'], prompt: 'bash-pty$ ', promptRegex: /bash-pty\$/ },
            { cmd: '/usr/bin/bash', args: ['--norc', '--noprofile'], prompt: 'bash-pty$ ', promptRegex: /bash-pty\$/ },
            { cmd: '/bin/sh', args: [], prompt: 'sh-pty$ ', promptRegex: /sh-pty\$/ }
        ];
        const match = candidates.find(c => fs && fs.existsSync(c.cmd));
        if (!match) return;

        const term = new Terminal({
            el: document.createElement('div'),
            Shell: false,
            cols: 80,
            rows: 24
        });

        const { pty, detach } = term.spawn(match.cmd, match.args, {
            env: { PS1: match.prompt }
        });

        const waitForScreenMatch = (regex, timeoutMs = 4000) => {
            return new Promise((resolve, reject) => {
                const start = Date.now();
                const timer = setInterval(() => {
                    const text = term.getScreenText();
                    if (regex.test(text)) {
                        clearInterval(timer);
                        resolve(text);
                    } else if (Date.now() - start > timeoutMs) {
                        clearInterval(timer);
                        reject(new Error(`Timed out waiting for ${regex}. Screen:\n${text}`));
                    }
                }, 20);
            });
        };

        try {
            await waitForScreenMatch(match.promptRegex);

            // Run a command and an in-place carriage-return line rewrite in real shell
            term.onCommand('printf "step1\\rstep2-rewritten\\n"; echo SHELL_OK_$((20 + 22))');
            const screenText = await waitForScreenMatch(/SHELL_OK_42/);

            expect(term.getLineText(1)).toBe('step2-rewritten');
            expect(screenText).toContain('SHELL_OK_42');
        } finally {
            detach();
            pty.kill();
        }
    });

    it('runs a real OS ncurses (Python curses) full-screen application in a PTY and restores screen on exit', async () => {
        const term = new Terminal({
            el: document.createElement('div'),
            Shell: false,
            cols: 60,
            rows: 15
        });

        term.writeln('Primary shell line before ncurses');

        const cursesScript = [
            'import curses',
            'def main(stdscr):',
            '    curses.curs_set(0)',
            '    stdscr.clear()',
            '    win = curses.newwin(6, 30, 2, 4)',
            '    win.box()',
            '    win.addstr(1, 2, "Real NCURSES Window")',
            '    win.addstr(3, 2, "Press j to update, q to quit")',
            '    stdscr.refresh()',
            '    win.refresh()',
            '    while True:',
            '        ch = win.getch()',
            '        if ch == ord("j"):',
            '            win.addstr(2, 2, "State: UPDATED")',
            '            win.refresh()',
            '        elif ch == ord("q"):',
            '            break',
            'curses.wrapper(main)'
        ].join('\n');

        const { pty, detach } = term.spawn('python3', ['-c', cursesScript]);

        const waitForScreen = (predicate, timeoutMs = 4000) => {
            return new Promise((resolve, reject) => {
                const start = Date.now();
                const timer = setInterval(() => {
                    if (predicate()) {
                        clearInterval(timer);
                        resolve();
                    } else if (Date.now() - start > timeoutMs) {
                        clearInterval(timer);
                        reject(new Error(`Timed out waiting for curses screen:\n${term.getScreenText()}`));
                    }
                }, 20);
            });
        };

        try {
            await waitForScreen(() => term.getScreenText().includes('Real NCURSES Window'));
            expect(term.screen.isAltScreen).toBe(true);
            expect(term.getLineText(2)).toContain('┌────────────────────────────┐');
            expect(term.getLineText(3)).toContain('│ Real NCURSES Window        │');

            // Send 'j' keystroke to update window in-place via ncurses cursor addressing
            term.sendKey('j');
            await waitForScreen(() => term.getScreenText().includes('State: UPDATED'));
            expect(term.getLineText(4)).toContain('│ State: UPDATED             │');

            // Send 'q' keystroke to exit ncurses and restore primary screen
            term.sendKey('q');
            await waitForScreen(() => !term.screen.isAltScreen);
            expect(term.getLineText(0)).toBe('Primary shell line before ncurses');
        } finally {
            detach();
            pty.kill();
        }
    });
});

describe('Output Typing Animation Suppression', () => {
    beforeEach(() => {
        createMockDom();
    });

    it('renders user typing input instantly even when outputAnimation is "type"', async () => {
        const shell = new Shell({
            filesystem: { root: {} },
            cwd: '/root',
            hostname: 'brsh'
        });
        const ready = waitForReady(shell);

        const term = new Terminal({
            el: document.createElement('div'),
            cli: shell,
            cols: 80,
            rows: 24,
            outputAnimation: 'type',
            animateSpeed: 1
        });
        await ready;

        try {
            // Normal multi-line output is queued for typing animation (not rendered synchronously)
            term.writeln('Animated background output line');
            expect(term.getScreenText()).not.toContain('Animated background output line');

            // User typing into the terminal flushes pending animation and renders keystrokes synchronously
            term.sendKey('e');
            term.sendKey('c');
            term.sendKey('h');
            term.sendKey('o');
            expect(term.getScreenText()).toContain('brsh:root$ echo');
        } finally {
            term.reset();
        }
    });

    it('renders same-line rewrites (\\r, \\x1b[K) instantly without re-animating the line', () => {
        const term = new Terminal({
            el: document.createElement('div'),
            Shell: false,
            cols: 60,
            rows: 10,
            outputAnimation: 'type',
            animateSpeed: 1
        });

        try {
            term.write('\rDownloading: [###       ] 30%\x1b[K');
            expect(term.getLineText(0)).toBe('Downloading: [###       ] 30%');

            term.write('\rDownloading: [#######   ] 70%\x1b[K');
            expect(term.getLineText(0)).toBe('Downloading: [#######   ] 70%');

            term.write('\rDownloading: [##########] 100%\x1b[K');
            expect(term.getLineText(0)).toBe('Downloading: [##########] 100%');
        } finally {
            term.reset();
        }
    });

    it('renders full-screen apps instantly without typing animation', () => {
        const term = new Terminal({
            el: document.createElement('div'),
            Shell: false,
            cols: 60,
            rows: 10,
            outputAnimation: 'type',
            animateSpeed: 1
        });

        try {
            // Entering alternate screen buffer + rendering full screen happens synchronously on write()
            term.write('\x1b[?1049h\x1b[2J\x1b[HFull Screen Header\r\nBody Row 1');
            expect(term.screen.isAltScreen).toBe(true);
            expect(term.getLineText(0)).toBe('Full Screen Header');
            expect(term.getLineText(1)).toBe('Body Row 1');

            // Updating inside the full-screen app is also synchronous
            term.write('\x1b[2;1HBody Row 1 Updated');
            expect(term.getLineText(1)).toBe('Body Row 1 Updated');

            // Exiting alternate screen buffer is synchronous
            term.write('\x1b[?1049l');
            expect(term.screen.isAltScreen).toBe(false);
        } finally {
            term.reset();
        }
    });

    describe('mobileInput and destroy cleanup', () => {
        it('anchors off-screen input at fixed (0, 0) and uses preventScroll', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                mobileInput: 'click'
            });

            const input = term._mobileInputElement;
            expect(input).toBeDefined();
            expect(input.style.position).toBe('fixed');
            expect(input.style.top).toBe('0');
            expect(input.style.left).toBe('0');
            expect(input.style.width).toBe('1px');
            expect(input.style.height).toBe('1px');
            expect(input.style.opacity).toBe('0');
            expect(input.style.fontSize).toBe('16px');
            expect(input.style.pointerEvents).toBe('none');
            expect(input.style.border).toBe('0');
            expect(input.style.padding).toBe('0');
            expect(input.style.zIndex).toBe('-1');
            expect(input['aria-hidden']).toBe('true');
            expect(input.tabindex).toBe('-1');

            let focusedWith = null;
            input.focus = (opts) => {
                focusedWith = opts;
            };

            // Clicking terminal focuses with preventScroll: true
            el.dispatchEvent('click', { target: el });
            expect(focusedWith).toEqual({ preventScroll: true });

            // Clicking a link does not trigger focus
            focusedWith = null;
            const link = document.createElement('a');
            el.dispatchEvent('click', { target: link });
            expect(focusedWith).toBeNull();

            // Destroy removes input from DOM and cleans up
            expect(el.children).toContain(input);
            term.destroy();
            expect(el.children).not.toContain(input);
            expect(term._mobileInputElement).toBeNull();
        });

        it('disables autocapitalize, autocorrect, autocomplete, and spellcheck on mobile input', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                mobileInput: 'click'
            });

            const input = term._mobileInputElement;
            expect(input.autocapitalize).toBe('none');
            expect(input.autocorrect).toBe('off');
            expect(input.autocomplete).toBe('off');
            expect(input.spellcheck).toBe('false');
            expect(input.enterkeyhint).toBe('go');
            term.destroy();
        });

        it('handles mobile character typing when characters are prepended due to zero caret', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                mobileInput: 'click'
            });

            const input = term._mobileInputElement;
            const received = [];
            term.onData((data) => received.push(data));

            // Type 'h'
            input.value = 'h';
            input.dispatchEvent('input');

            // Type 'e' (prepended at offset 0 due to zero-size input caret, value becomes 'eh')
            input.value = 'eh';
            input.dispatchEvent('input');

            // Type 'l' (prepended at offset 0, value becomes 'leh')
            input.value = 'leh';
            input.dispatchEvent('input');

            // Type 'p' (prepended at offset 0, value becomes 'pleh')
            input.value = 'pleh';
            input.dispatchEvent('input');

            expect(received).toEqual(['h', 'e', 'l', 'p']);
            term.destroy();
        });

        it('handles mobile typing via inputType insertText and e.data', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                mobileInput: 'click'
            });

            const input = term._mobileInputElement;
            const received = [];
            term.onData((data) => received.push(data));

            input.value = 'a';
            input.dispatchEvent('input', { inputType: 'insertText', data: 'a' });

            input.value = 'ab';
            input.dispatchEvent('input', { inputType: 'insertText', data: 'b' });

            input.value = 'abc';
            input.dispatchEvent('input', { inputType: 'insertText', data: 'c' });

            expect(received).toEqual(['a', 'b', 'c']);
            term.destroy();
        });

        it('handles mobile backspace and Enter', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                mobileInput: 'click'
            });

            const input = term._mobileInputElement;
            const received = [];
            term.onData((data) => received.push(data));

            // Type 'hi'
            input.value = 'hi';
            input.dispatchEvent('input', { inputType: 'insertText', data: 'hi' });

            // Backspace via inputType
            input.value = 'h';
            input.dispatchEvent('input', { inputType: 'deleteContentBackward' });

            // Enter via insertLineBreak
            input.dispatchEvent('input', { inputType: 'insertLineBreak' });

            expect(received).toEqual(['hi', '\x7f', '\r']);
            expect(input.value).toBe('');
            expect(term._mobileInputBuffer).toBe('');

            term.destroy();
        });

        it('handles Android keyup with Unidentified via diff', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                mobileInput: 'click'
            });

            const input = term._mobileInputElement;
            const received = [];
            term.onData((data) => received.push(data));

            input.value = 'x';
            input.dispatchEvent('keyup', { key: 'Unidentified' });

            input.value = 'yx'; // prepended 'y'
            input.dispatchEvent('keyup', { key: 'Unidentified' });

            expect(received).toEqual(['x', 'y']);
            term.destroy();
        });
    });

    describe('Terminal Resizing and Content Preservation', () => {
        it('preserves line content cut off when resizing smaller, and restores it when resized bigger', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                cols: 80,
                rows: 24
            });

            const longLine = 'Email: eliot@piratemedia.tv (mailto:eliot@piratemedia.tv)';
            term.write(longLine + '\r\n');

            expect(term.getLineText(0)).toBe(longLine);

            // Resize down to 32 columns: reflows overflow onto next row
            term.resize(32, 24);
            expect(term.cols).toBe(32);
            expect(term.getLineText(0)).toBe(longLine.slice(0, 32));
            expect(term.getLineText(1)).toBe(longLine.slice(32));

            // In DOM, the reflowed rows are rendered
            expect(term.renderer._rowElements[0].innerHTML).toContain('Email: eliot@piratemedia.tv (mai');
            expect(term.renderer._rowElements[1].innerHTML).toContain('lto:eliot@piratemedia.tv)');

            // Resize back bigger to 80 columns: the cut off text unwraps and is fully restored
            term.resize(80, 24);
            expect(term.cols).toBe(80);
            expect(term.getLineText(0)).toBe(longLine);
            expect(term.getLineText(1)).toBe('');

            // Multiple resize cycles
            term.resize(20, 24);
            expect(term.getLineText(0)).toBe(longLine.slice(0, 20));
            expect(term.getLineText(1)).toBe(longLine.slice(20, 40));
            expect(term.getLineText(2)).toBe(longLine.slice(40));

            term.resize(100, 24);
            expect(term.getLineText(0)).toBe(longLine);
            expect(term.getLineText(1)).toBe('');
            expect(term.getLineText(2)).toBe('');

            term.destroy();
        });

        it('clears reflowed line when erased with erase-in-line', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                cols: 80,
                rows: 24
            });

            const longLine = 'Email: eliot@piratemedia.tv (mailto:eliot@piratemedia.tv)';
            term.write(longLine);

            // Resize to 32 cols: wraps onto row 0 and 1
            term.resize(32, 24);
            expect(term.getLineText(0)).toBe(longLine.slice(0, 32));
            expect(term.getLineText(1)).toBe(longLine.slice(32));

            // Move cursor to start of row 0 and erase row 0
            term.write('\x1b[H\x1b[K');
            expect(term.getLineText(0)).toBe('');

            term.destroy();
        });

        it('measures initial dimensions before attaching cli and subtracts CSS padding', () => {
            const el = document.createElement('div');
            el.clientWidth = 1020;
            el.clientHeight = 520;
            globalThis.window.getComputedStyle = () => ({
                paddingLeft: '10px',
                paddingRight: '10px',
                paddingTop: '14px',
                paddingBottom: '14px'
            });
            const origCreate = globalThis.document.createElement;
            globalThis.document.createElement = (tag) => {
                const node = origCreate(tag);
                if (tag === 'span') {
                    node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 8, height: 18 });
                }
                return node;
            };

            try {
                const sizedShell = new Shell({ cwd: '/root' });
                const term = new Terminal({
                    el,
                    cli: sizedShell
                });

                // (1020 - 20) / 8 = 125 cols; (520 - 28) / 18 = 27 rows
                expect(term.cols).toBe(125);
                expect(term.rows).toBe(27);
                expect(sizedShell.stdout.columns).toBe(125);
                expect(sizedShell.stdout.rows).toBe(27);
                expect(sizedShell.context.getVar('COLUMNS')).toBe('125');
                expect(sizedShell.context.getVar('LINES')).toBe('27');

                term.destroy();
            } finally {
                globalThis.document.createElement = origCreate;
                delete globalThis.window.getComputedStyle;
            }
        });

        it('does not double-emit Enter when mobile input keydown bubbles to window', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                mobileInput: 'click'
            });

            const received = [];
            term.onData((d) => received.push(d));

            const enterEvent = {
                key: 'Enter',
                defaultPrevented: false,
                preventDefault() { this.defaultPrevented = true; }
            };
            // Dispatch on hidden <input>, then simulate DOM bubbling to window
            term._mobileInputElement.dispatchEvent('keydown', enterEvent);
            globalThis.window.dispatchEvent('keydown', enterEvent);

            // IME composing events on window should also be ignored
            globalThis.window.dispatchEvent('keydown', { key: 'a', isComposing: true });
            globalThis.window.dispatchEvent('keydown', { key: 'a', keyCode: 229 });

            expect(received).toEqual(['\r']);
            term.destroy();
        });

        it('supports legacy/alias key names and ignores bare lock/unidentified keys', () => {
            const el = document.createElement('div');
            const term = new Terminal({
                el,
                Shell: false,
                cols: 80,
                rows: 24
            });

            const received = [];
            term.onData((d) => received.push(d));

            term.sendKey('Space');
            term.sendKey('Spacebar');
            term.sendKey('Return');
            term.sendKey('Esc');
            term.sendKey('Up');
            term.sendKey('Down');
            term.sendKey('Right');
            term.sendKey('Left');
            term.sendKey('Del');
            term.sendKey('F1');
            term.sendKey('F12');
            term.sendKey('NumLock');
            term.sendKey('ScrollLock');
            term.sendKey('CapsLock');
            term.sendKey('Dead');
            term.sendKey('Unidentified');

            expect(received).toEqual([
                ' ', ' ', '\r', '\x1b',
                '\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D',
                '\x1b[3~', '\x1bOP', '\x1b[24~'
            ]);
            term.destroy();
        });

        it('passes Ctrl+C (^C) to raw ReplCommand to clear current input instead of killing REPL', async () => {
            class LineClearRepl extends Shell.ReplCommand {
                static get name() { return 'clearrepl'; }
                shouldBeInteractive() { return true; }
                getReplTitle() { return 'LineClear REPL'; }
                getReplPrompt() { return 'lc> '; }
                async evaluateReplLine(line) {
                    return { output: [`ok:${line}`] };
                }
            }

            const replShell = new Shell({ filesystem: { root: {} }, cwd: '/root', hostname: 'brsh' });
            const ready = waitForReady(replShell);
            const term = new Terminal({
                el: document.createElement('div'),
                cli: replShell,
                cols: 60,
                rows: 15
            });
            await ready;

            replShell.context.setCommand(LineClearRepl);
            const replDone = waitForReady(replShell);
            replShell.onCommand('clearrepl');
            await new Promise(r => setTimeout(r, 30));

            for (const ch of 'draft') term.sendKey(ch);
            // Send Ctrl+C while input is non-empty -> clears input line, keeps REPL alive in alt screen
            term.sendKey('c', { ctrl: true });
            await new Promise(r => setTimeout(r, 20));

            expect(term.screen.isAltScreen).toBe(true);
            expect(term.getScreenText()).toContain('lc> draft^C');

            // Exit cleanly with Ctrl+D
            term.sendKey('d', { ctrl: true });
            await replDone;
            expect(replShell.lastCode).toBe(0);
            term.destroy();
        });

        it('keeps white-space: pre and overflow: hidden on .terminal--wrap .terminal__row in CSS', () => {
            const cssPath = path.resolve(import.meta.dirname, '../styles/terminal.css');
            const css = fs.readFileSync(cssPath, 'utf8');
            expect(css).toMatch(/\.terminal--wrap\s+\.terminal__line:not\(\.terminal__row\)/);
            expect(css).toMatch(/\.terminal--wrap\s+\.terminal__row\s*\{[^}]*white-space:\s*pre;[^}]*overflow:\s*hidden;/);
            expect(css).toMatch(/-webkit-text-size-adjust:\s*100%;\s*text-size-adjust:\s*100%;/);
            expect(css).toMatch(/\.terminal__row\s*\{[^}]*height:\s*1\.15em;[^}]*line-height:\s*1\.15em;/);
        });

        it('uses max(charRect.height, rowRect.height) and listens to visualViewport resize', () => {
            const vvListeners = {};
            globalThis.window.visualViewport = {
                addEventListener(ev, fn) {
                    if (!vvListeners[ev]) vvListeners[ev] = [];
                    vvListeners[ev].push(fn);
                },
                removeEventListener(ev, fn) {
                    const list = vvListeners[ev];
                    if (!list) return;
                    const idx = list.indexOf(fn);
                    if (idx !== -1) list.splice(idx, 1);
                },
                dispatchEvent(ev) {
                    for (const fn of vvListeners[ev] || []) fn();
                }
            };

            const el = document.createElement('div');
            el.clientWidth = 800;
            el.clientHeight = 500;
            el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 500 });

            const origCreate = globalThis.document.createElement;
            globalThis.document.createElement = (tag) => {
                const node = origCreate(tag);
                if (tag === 'span') {
                    node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 18 });
                } else if (tag === 'li') {
                    // Simulate inflated/fallback row height (25px > charRect 18px)
                    node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 25 });
                }
                return node;
            };

            try {
                const term = new Terminal({
                    el,
                    Shell: false
                });
                // Initial flush created <li> rows; trigger _measureAndSetSize via visualViewport resize
                expect(vvListeners.resize?.length).toBe(1);
                el.clientHeight = 450;
                globalThis.window.visualViewport.dispatchEvent('resize');

                // 450 / max(18, 25) = 18 rows (not 450 / 18 = 25 rows)
                expect(term.rows).toBe(18);
                expect(term.cols).toBe(80);

                term.destroy();
                expect(vvListeners.resize.length).toBe(0);
            } finally {
                globalThis.document.createElement = origCreate;
                delete globalThis.window.visualViewport;
            }
        });

        it('clamps available height using window.visualViewport.height when software keyboard opens', () => {
            const vvListeners = {};
            globalThis.window.visualViewport = {
                height: 600,
                addEventListener(ev, fn) {
                    if (!vvListeners[ev]) vvListeners[ev] = [];
                    vvListeners[ev].push(fn);
                },
                removeEventListener(ev, fn) {
                    const list = vvListeners[ev];
                    if (!list) return;
                    const idx = list.indexOf(fn);
                    if (idx !== -1) list.splice(idx, 1);
                },
                dispatchEvent(ev) {
                    for (const fn of vvListeners[ev] || []) fn();
                }
            };

            const el = document.createElement('div');
            el.clientWidth = 800;
            el.clientHeight = 600;
            el.getBoundingClientRect = () => ({ left: 0, top: 40, width: 800, height: 600 });

            const origCreate = globalThis.document.createElement;
            globalThis.document.createElement = (tag) => {
                const node = origCreate(tag);
                if (tag === 'span' || tag === 'li') {
                    node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 20 });
                }
                return node;
            };

            try {
                const term = new Terminal({ el, Shell: false });
                // 600 - 40 = 560 => 560 / 20 = 28 rows
                expect(term.rows).toBe(28);

                // Software keyboard shrinks visualViewport.height to 300 while el.clientHeight stays 600
                globalThis.window.visualViewport.height = 300;
                globalThis.window.visualViewport.dispatchEvent('resize');
                // (300 - 40) / 20 = 13 rows
                expect(term.rows).toBe(13);

                term.destroy();
            } finally {
                globalThis.document.createElement = origCreate;
                delete globalThis.window.visualViewport;
            }
        });

        it('emulates touch-to-scroll for primary scrollback, alt-screen, and mouse tracking', () => {
            const el = document.createElement('div');
            el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 200 });
            const origCreate = globalThis.document.createElement;
            globalThis.document.createElement = (tag) => {
                const node = origCreate(tag);
                if (tag === 'span' || tag === 'li') {
                    node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 10, height: 20 });
                }
                return node;
            };

            try {
                const term = new Terminal({ el, Shell: false, cols: 80, rows: 10 });
                for (let i = 1; i <= 20; i++) {
                    term.writeln(`Line ${i}`);
                }
                expect(term.screen.viewportOffset).toBe(0);

                // Small tap movement (<= 8px) must not scroll or preventDefault
                let prevented = false;
                el.dispatchEvent('touchstart', { touches: [{ clientX: 50, clientY: 100 }] });
                el.dispatchEvent('touchmove', {
                    touches: [{ clientX: 50, clientY: 105 }],
                    preventDefault() { prevented = true; }
                });
                el.dispatchEvent('touchend', { touches: [] });
                expect(prevented).toBe(false);
                expect(term.screen.viewportOffset).toBe(0);

                // Swipe finger down (dy > 0) scrolls primary scrollback UP
                el.dispatchEvent('touchstart', { touches: [{ clientX: 50, clientY: 100 }] });
                el.dispatchEvent('touchmove', {
                    touches: [{ clientX: 50, clientY: 110 }],
                    preventDefault() { prevented = true; }
                });
                expect(prevented).toBe(true);
                el.dispatchEvent('touchmove', {
                    touches: [{ clientX: 50, clientY: 150 }],
                    preventDefault() { prevented = true; }
                });
                el.dispatchEvent('touchend', { touches: [] });
                expect(term.screen.viewportOffset).toBe(2);

                // Swipe finger up (dy < 0) scrolls primary scrollback DOWN
                el.dispatchEvent('touchstart', { touches: [{ clientX: 50, clientY: 150 }] });
                el.dispatchEvent('touchmove', {
                    touches: [{ clientX: 50, clientY: 140 }],
                    preventDefault() {}
                });
                el.dispatchEvent('touchmove', {
                    touches: [{ clientX: 50, clientY: 120 }],
                    preventDefault() {}
                });
                el.dispatchEvent('touchend', { touches: [] });
                expect(term.screen.viewportOffset).toBe(1);

                // Alt-screen without mouse tracking sends ArrowUp / ArrowDown
                const keys = [];
                term.onData(d => keys.push(d));
                term.write('\x1b[?1049h');
                el.dispatchEvent('touchstart', { touches: [{ clientX: 25, clientY: 100 }] });
                el.dispatchEvent('touchmove', { touches: [{ clientX: 25, clientY: 90 }], preventDefault() {} });
                el.dispatchEvent('touchmove', { touches: [{ clientX: 25, clientY: 70 }], preventDefault() {} });
                el.dispatchEvent('touchend', { touches: [] });
                expect(keys).toEqual(['\x1b[B']);

                // With SGR mouse tracking enabled, sends SGR wheel event at touch cell coords
                keys.length = 0;
                term.write('\x1b[?1000h\x1b[?1006h');
                el.dispatchEvent('touchstart', { touches: [{ clientX: 25, clientY: 50 }] });
                el.dispatchEvent('touchmove', { touches: [{ clientX: 25, clientY: 60 }], preventDefault() {} });
                el.dispatchEvent('touchmove', { touches: [{ clientX: 25, clientY: 80 }], preventDefault() {} });
                el.dispatchEvent('touchend', { touches: [] });
                // clientX=25 => col 3; clientY=80 => row 5; finger down => wheel up (64)
                expect(keys).toEqual(['\x1b[<64;3;5M']);

                term.destroy();
            } finally {
                globalThis.document.createElement = origCreate;
            }
        });

        it('propagates resize to InteractiveCommand stdout and calls onResize directly and via ScriptCommand', async () => {
            const prevGlobalShell = globalThis.shell;
            globalThis.shell = Shell;
            const resizeEvents = [];
            let activeCmd = null;

            class ResizeTui extends Shell.InteractiveCommand {
                static get name() { return 'resizetui'; }
                run() {
                    activeCmd = this;
                    return new Promise((resolve) => {
                        this._done = resolve;
                    });
                }
                onInput(key) {
                    if (key === 'q' && this._done) {
                        this._done();
                    }
                }
                onResize(cols, rows) {
                    resizeEvents.push({
                        cols,
                        rows,
                        stdoutCols: this.stdout.columns,
                        stdoutRows: this.stdout.rows,
                        size: this.terminalSize
                    });
                }
            }

            const tuiShell = new Shell({
                filesystem: {
                    root: {},
                    bin: {
                        'tui-wrapper': '#!/bin/brsh\nresizetui\n'
                    }
                },
                permissions: {
                    '/bin/tui-wrapper': 0o755
                },
                cwd: '/root',
                hostname: 'brsh'
            });
            const ready = waitForReady(tuiShell);
            const term = new Terminal({
                el: document.createElement('div'),
                cli: tuiShell,
                cols: 80,
                rows: 24
            });
            await ready;

            tuiShell.context.setCommand(ResizeTui);

            // 1. Direct InteractiveCommand invocation
            const directDone = waitForReady(tuiShell);
            tuiShell.onCommand('resizetui');
            await new Promise(r => setTimeout(r, 30));
            expect(activeCmd).not.toBeNull();

            term.resize(100, 35);
            expect(resizeEvents).toEqual([{
                cols: 100,
                rows: 35,
                stdoutCols: 100,
                stdoutRows: 35,
                size: { cols: 100, rows: 35 }
            }]);

            term.sendKey('q');
            await directDone;

            // 2. InteractiveCommand invoked via #!/bin/brsh ScriptCommand wrapper
            resizeEvents.length = 0;
            activeCmd = null;
            const scriptDone = waitForReady(tuiShell);
            tuiShell.onCommand('/bin/tui-wrapper');
            await new Promise(r => setTimeout(r, 30));
            expect(activeCmd).not.toBeNull();

            term.resize(120, 42);
            expect(resizeEvents).toEqual([{
                cols: 120,
                rows: 42,
                stdoutCols: 120,
                stdoutRows: 42,
                size: { cols: 120, rows: 42 }
            }]);

            term.sendKey('q');
            await scriptDone;
            term.destroy();
            if (prevGlobalShell === undefined) delete globalThis.shell;
            else globalThis.shell = prevGlobalShell;
        });

        it('detects nested <span> inside <a> links and respects linkClickMode ("ctrl" vs "always")', () => {
            const createLinkTarget = () => {
                const anchor = document.createElement('a');
                anchor.className = 'terminal__link';
                anchor.href = 'https://example.com';
                const span = document.createElement('span');
                span.textContent = 'https://example.com';
                anchor.appendChild(span);
                return { anchor, span };
            };

            // Invalid linkClickMode throws
            expect(() => new Terminal({
                el: document.createElement('div'),
                Shell: false,
                linkClickMode: 'invalid'
            })).toThrow(/linkClickMode/);

            // 1. Default mode ('ctrl'): plain click during mouse tracking forwards to TUI;
            //    Ctrl/Meta+click on nested <span> bypasses TUI mouse tracking so the link opens
            const elCtrl = document.createElement('div');
            const termCtrl = new Terminal({ el: elCtrl, Shell: false, cols: 80, rows: 24 });
            const ctrlEvents = [];
            termCtrl.onData(d => ctrlEvents.push(d));
            termCtrl.write('\x1b[?1000h\x1b[?1006h');

            const { span: spanCtrl } = createLinkTarget();
            let plainPrevented = false;
            elCtrl.dispatchEvent('mousedown', {
                button: 0,
                clientX: 20,
                clientY: 20,
                target: spanCtrl,
                preventDefault: () => { plainPrevented = true; }
            });
            expect(plainPrevented).toBe(true);
            expect(ctrlEvents).toHaveLength(1);

            let ctrlPrevented = false;
            elCtrl.dispatchEvent('mousedown', {
                button: 0,
                clientX: 20,
                clientY: 20,
                ctrlKey: true,
                target: spanCtrl,
                preventDefault: () => { ctrlPrevented = true; }
            });
            expect(ctrlPrevented).toBe(false);
            expect(ctrlEvents).toHaveLength(1);

            // _onMobileInputClick should not steal focus when clicking nested <span> inside <a>
            let focused = false;
            if (termCtrl._mobileInputElement) {
                termCtrl._mobileInputElement.focus = () => { focused = true; };
            }
            elCtrl.dispatchEvent('click', { target: spanCtrl });
            expect(focused).toBe(false);
            termCtrl.destroy();

            // 2. 'always' mode: plain click on nested <span> during mouse tracking opens link without TUI mouse event
            const elAlways = document.createElement('div');
            const termAlways = new Terminal({
                el: elAlways,
                Shell: false,
                cols: 80,
                rows: 24,
                linkClickMode: 'always'
            });
            const alwaysEvents = [];
            termAlways.onData(d => alwaysEvents.push(d));
            termAlways.write('\x1b[?1000h\x1b[?1006h');

            const { span: spanAlways } = createLinkTarget();
            let alwaysPrevented = false;
            elAlways.dispatchEvent('mousedown', {
                button: 0,
                clientX: 20,
                clientY: 20,
                target: spanAlways,
                preventDefault: () => { alwaysPrevented = true; }
            });
            expect(alwaysPrevented).toBe(false);
            expect(alwaysEvents).toHaveLength(0);
            termAlways.destroy();
        });
    });
});

describe('Interactive typing latency optimizations', () => {
    beforeEach(() => {
        createMockDom();
    });

    it('uses \\r\\x1b[K and dirties only the prompt row on single-line edits, while wrapped edits use \\x1b[J and cleanly erase shrunk lines', async () => {
        const shell = new Shell({ filesystem: { root: {} }, cwd: '/root', hostname: 'brsh' });
        const ready = waitForReady(shell);
        const term = new Terminal({
            el: document.createElement('div'),
            cli: shell,
            cols: 40,
            rows: 24,
            cursor: 'blink'
        });
        await ready;

        const chunks = [];
        shell.on('data', (chunk) => chunks.push(chunk));

        const dirtySnapshots = [];
        const origFlush = term.renderer.flushRender.bind(term.renderer);
        term.renderer.flushRender = () => {
            dirtySnapshots.push([...term.screen.dirtyRows]);
            return origFlush();
        };

        try {
            // 1. Single-line typing, arrowing, and backspace emit \r\x1b[K and only dirty row 0
            chunks.length = 0;
            dirtySnapshots.length = 0;
            term.sendKey('a');
            term.sendKey('b');
            term.sendKey('c');
            expect(chunks.length).toBe(3);
            for (const c of chunks) {
                expect(c).toContain('\r\x1b[K');
                expect(c).not.toContain('\x1b[J');
            }
            expect(dirtySnapshots).toEqual([[0], [0], [0]]);

            chunks.length = 0;
            dirtySnapshots.length = 0;
            term.sendKey('ArrowLeft');
            term.sendKey('Backspace');
            for (const c of chunks) {
                expect(c).toContain('\r\x1b[K');
                expect(c).not.toContain('\x1b[J');
            }
            expect(dirtySnapshots).toEqual([[0], [0]]);
            expect(term.getLineText(0)).toBe('brsh:root$ ac');

            // 2. Wrap past 40 columns onto row 1 ('brsh:root$ ac' is 13 chars; +30 = 43 chars, inserted before 'c')
            for (const ch of '012345678901234567890123456789') term.sendKey(ch);
            expect(shell._lastPromptEndRowOffset).toBe(1);
            expect(shell._lastPromptRowOffset).toBe(1);
            expect(term.getLineText(1)).toBe('89c');

            // Move cursor back to row 0 (Ctrl+A) and kill rest of line (Ctrl+K) -> must emit \x1b[J and clear row 1
            term.sendKey('a', { ctrl: true });
            expect(shell._lastPromptRowOffset).toBe(0);
            expect(shell._lastPromptEndRowOffset).toBe(1);

            chunks.length = 0;
            dirtySnapshots.length = 0;
            term.sendKey('k', { ctrl: true });
            expect(chunks.some(c => c.includes('\x1b[J'))).toBe(true);
            expect(term.getLineText(0)).toBe('brsh:root$');
            expect(term.getLineText(1)).toBe('');
            expect(shell._lastPromptRowOffset).toBe(0);
            expect(shell._lastPromptEndRowOffset).toBe(0);

            // Subsequent single-line keystroke returns to \r\x1b[K and only dirties row 0
            chunks.length = 0;
            dirtySnapshots.length = 0;
            term.sendKey('x');
            expect(chunks[0]).toContain('\r\x1b[K');
            expect(chunks[0]).not.toContain('\x1b[J');
            expect(dirtySnapshots).toEqual([[0]]);

            // 3. Ctrl+C on wrapped input resets both offsets to 0
            for (const ch of '12345678901234567890123456789012345') term.sendKey(ch);
            expect(shell._lastPromptEndRowOffset).toBe(1);
            term.sendKey('c', { ctrl: true });
            expect(shell._lastPromptRowOffset).toBe(0);
            expect(shell._lastPromptEndRowOffset).toBe(0);

            const rowAfterCtrlC = term.screen.cursorRow;
            chunks.length = 0;
            dirtySnapshots.length = 0;
            term.sendKey('y');
            expect(chunks[0]).toContain('\r\x1b[K');
            expect(chunks[0]).not.toContain('\x1b[J');
            expect(dirtySnapshots).toEqual([[rowAfterCtrlC]]);

            // 4. Enter on wrapped input resets both offsets to 0 for the next prompt
            for (const ch of '12345678901234567890123456789012345') term.sendKey(ch);
            expect(shell._lastPromptEndRowOffset).toBe(1);
            const cmdDone = waitForReady(shell);
            term.sendKey('Enter');
            await cmdDone;
            expect(shell._lastPromptRowOffset).toBe(0);
            expect(shell._lastPromptEndRowOffset).toBe(0);

            const rowAfterEnter = term.screen.cursorRow;
            chunks.length = 0;
            dirtySnapshots.length = 0;
            term.sendKey('z');
            expect(chunks[0]).toContain('\r\x1b[K');
            expect(chunks[0]).not.toContain('\x1b[J');
            expect(dirtySnapshots).toEqual([[rowAfterEnter]]);
        } finally {
            term.destroy();
        }
    });

    it('ScreenBuffer.eraseInDisplay skips already-blank rows and only marks modified rows dirty', () => {
        const buf = new ScreenBuffer(20, 8);

        // Populate rows 0, 2, 4 (styled space), and 5 (isWrapped); keep rows 1, 3, 6, 7 blank
        buf.setCursor(0, 0);
        for (const ch of 'row0') buf.putChar(ch);
        buf.setCursor(2, 0);
        for (const ch of 'row2') buf.putChar(ch);
        buf.setCursor(4, 0);
        buf.curBg = 2;
        buf.putChar(' ');
        buf.resetAttributes();
        buf.grid[5].isWrapped = true;

        const blankRow1 = buf.grid[1];
        const blankRow3 = buf.grid[3];
        const blankRow6 = buf.grid[6];
        const blankRow7 = buf.grid[7];

        buf.setCursor(0, 2);
        buf.dirtyRows.clear();
        buf.eraseInDisplay(0);

        expect([...buf.dirtyRows].sort((a, b) => a - b)).toEqual([0, 2, 4, 5]);
        expect(buf.grid[1]).toBe(blankRow1);
        expect(buf.grid[3]).toBe(blankRow3);
        expect(buf.grid[6]).toBe(blankRow6);
        expect(buf.grid[7]).toBe(blankRow7);
        expect(buf.getLineText(2)).toBe('');
        expect(buf.grid[4][0].bg).toBeNull();
        expect(buf.grid[5].isWrapped).toBe(false);

        // Also test mode 1 (above cursor) and mode 2 (entire screen)
        buf.setCursor(0, 0);
        buf.eraseInLine(0);
        buf.setCursor(1, 0);
        for (const ch of 'top') buf.putChar(ch);
        buf.setCursor(3, 0);
        for (const ch of 'mid') buf.putChar(ch);
        buf.setCursor(6, 0);
        for (const ch of 'bot') buf.putChar(ch);

        buf.setCursor(4, 2);
        buf.dirtyRows.clear();
        buf.eraseInDisplay(1);
        expect([...buf.dirtyRows].sort((a, b) => a - b)).toEqual([1, 3, 4]);

        buf.dirtyRows.clear();
        buf.eraseInDisplay(2);
        expect([...buf.dirtyRows]).toEqual([6]);
    });

    it('DomRenderer._renderRow skips redundant innerHTML writes and fast-paths detectRowLinks', () => {
        const container = document.createElement('div');
        const screen = new ScreenBuffer(40, 5);
        const renderer = new DomRenderer(container, screen, { cursor: 'block' });
        renderer.flushRender();

        const writeCounts = renderer._rowElements.map((el) => {
            let count = 0;
            let val = el._innerHTML;
            Object.defineProperty(el, 'innerHTML', {
                configurable: true,
                get() { return val; },
                set(v) {
                    count++;
                    val = v;
                    el._innerHTML = v;
                }
            });
            return { get count() { return count; } };
        });

        for (const ch of 'hello') screen.putChar(ch);
        renderer.flushRender();
        expect(writeCounts[0].count).toBe(1);
        expect(writeCounts[1].count).toBe(0);
        expect(writeCounts[2].count).toBe(0);

        // Re-dirtying row 0 and blank row 1 with unchanged state skips innerHTML writes
        screen.dirtyRows.add(0);
        screen.dirtyRows.add(1);
        renderer.flushRender();
        expect(writeCounts[0].count).toBe(1);
        expect(writeCounts[1].count).toBe(0);

        // Actual content change writes new HTML
        screen.putChar('!');
        renderer.flushRender();
        expect(writeCounts[0].count).toBe(2);

        // Clearing row 0 and hiding cursor writes empty string once, then caches ''
        screen.setCursor(0, 0);
        screen.eraseInLine(0);
        screen.cursorVisible = false;
        renderer.flushRender();
        expect(writeCounts[0].count).toBe(3);
        expect(renderer._rowElements[0].innerHTML).toBe('');

        screen.dirtyRows.add(0);
        renderer.flushRender();
        expect(writeCounts[0].count).toBe(3);

        // Reassigning container resets cache and renders into the new container
        const nextContainer = document.createElement('div');
        renderer.container = nextContainer;
        screen.setCursor(0, 0);
        for (const ch of 'new') screen.putChar(ch);
        renderer.flushRender();
        expect(nextContainer.children.length).toBe(5);
        expect(renderer._rowElements[0].innerHTML).toContain('new');

        // detectRowLinks fast paths: blank row, colon-free text, explicit OSC 8 link, and https URL
        const blankBuf = new ScreenBuffer(25, 4);
        expect(detectRowLinks(blankBuf.grid[0]).every(l => l === null)).toBe(true);

        blankBuf.setCursor(0, 0);
        for (const ch of 'plain command text') blankBuf.putChar(ch);
        expect(detectRowLinks(blankBuf.grid[0]).every(l => l === null)).toBe(true);

        blankBuf.setCursor(1, 0);
        blankBuf.curLink = 'https://explicit.example';
        for (const ch of 'click') blankBuf.putChar(ch);
        blankBuf.curLink = null;
        const explicitLinks = detectRowLinks(blankBuf.grid[1]);
        expect(explicitLinks.slice(0, 5)).toEqual(new Array(5).fill('https://explicit.example'));
        expect(explicitLinks[5]).toBeNull();

        blankBuf.setCursor(2, 0);
        for (const ch of 'go https://example.com!') blankBuf.putChar(ch);
        const autoLinks = detectRowLinks(blankBuf.grid[2]);
        expect(autoLinks.slice(3, 22)).toEqual(new Array(19).fill('https://example.com'));
        expect(autoLinks[22]).toBeNull();
    });

    it('Terminal._autoScroll skips synchronous layout reads on same-line typing and scrolls on newlines/scrollback', async () => {
        const makeLayoutSpyEl = () => {
            let layoutReads = 0;
            const scrollCalls = [];
            const el = document.createElement('div');
            Object.defineProperty(el, 'scrollTop', {
                configurable: true,
                get() { layoutReads++; return 100; }
            });
            Object.defineProperty(el, 'offsetHeight', {
                configurable: true,
                get() { layoutReads++; return 200; }
            });
            Object.defineProperty(el, 'scrollHeight', {
                configurable: true,
                get() { layoutReads++; return 300; }
            });
            el.scrollTo = (x, y) => { scrollCalls.push([x, y]); };
            return {
                el,
                resetCounts() {
                    layoutReads = 0;
                    scrollCalls.length = 0;
                },
                get layoutReads() { return layoutReads; },
                get scrollCalls() { return scrollCalls; }
            };
        };

        // 1. Stream-only Terminal tests (same-line writes, newlines, and capped maxScrollback)
        const spy = makeLayoutSpyEl();
        const term = new Terminal({
            el: spy.el,
            Shell: false,
            cols: 40,
            rows: 5,
            maxScrollback: 3
        });

        spy.resetCounts();
        term.write('prompt$ ');
        term.write('\r\x1b[Kprompt$ a');
        term.write('\r\x1b[Kprompt$ ab');
        expect(spy.layoutReads).toBe(0);
        expect(spy.scrollCalls).toEqual([]);

        term.writeln('line 1');
        expect(spy.layoutReads).toBeGreaterThan(0);
        expect(spy.scrollCalls).toEqual([[0, 300]]);

        // Fill scrollback to maxScrollback (3) and land cursor at bottom row (4)
        for (let i = 2; i <= 8; i++) {
            term.writeln(`line ${i}`);
        }
        expect(term.screen.scrollback.length).toBe(3);
        expect(term.screen.cursorRow).toBe(4);

        // Same-line write on bottom row skips layout reads
        spy.resetCounts();
        term.write('\r\x1b[Kbottom$ hi');
        expect(spy.layoutReads).toBe(0);
        expect(spy.scrollCalls).toEqual([]);

        // Scrolling when scrollback.length is already capped at maxScrollback still auto-scrolls via scrollCount
        term.writeln('scrolls even when capped');
        expect(term.screen.scrollback.length).toBe(3);
        expect(spy.layoutReads).toBeGreaterThan(0);
        expect(spy.scrollCalls).toEqual([[0, 300]]);
        term.destroy();

        // 2. Interactive Shell typing vs Enter
        const shellSpy = makeLayoutSpyEl();
        const shell = new Shell({ filesystem: { root: {} }, cwd: '/root', hostname: 'brsh' });
        const ready = waitForReady(shell);
        const shellTerm = new Terminal({
            el: shellSpy.el,
            cli: shell,
            cols: 40,
            rows: 10
        });
        await ready;

        shellSpy.resetCounts();
        for (const ch of 'echo ok') shellTerm.sendKey(ch);
        expect(shellSpy.layoutReads).toBe(0);
        expect(shellSpy.scrollCalls).toEqual([]);

        const done = waitForReady(shell);
        shellTerm.sendKey('Enter');
        await done;
        expect(shellSpy.layoutReads).toBeGreaterThan(0);
        expect(shellSpy.scrollCalls.length).toBeGreaterThan(0);
        shellTerm.destroy();
    });

    it('preserves DOM innerHTML parity across alt-screen enter, drawing, partial/full erases, cursor visibility, resize, and exit', async () => {
        const shell = new Shell({ filesystem: { root: {} }, cwd: '/root', hostname: 'brsh' });
        const ready = waitForReady(shell);
        const term = new Terminal({
            el: document.createElement('div'),
            cli: shell,
            cols: 40,
            rows: 8,
            cursor: 'block'
        });
        await ready;

        try {
            await shell.onCommand('echo primary-text');
            await shell.onCommand('echo https://example.com');

            expect(term.getLineText(1)).toBe('primary-text');
            expect(term.getLineText(3)).toBe('https://example.com');
            expect(term.getLineText(4)).toBe('brsh:root$');
            expect(term.renderer._rowElements[3].innerHTML).toContain('<a href="https://example.com"');

            const primaryHtml = term.renderer._rowElements.map((el) => el.innerHTML);
            expect(primaryHtml[5]).toBe('');
            expect(primaryHtml[6]).toBe('');
            expect(primaryHtml[7]).toBe('');

            // Enter alt screen and draw styled text, a hyperlink, and rows 2..3 while leaving rows 4..7 blank
            term.write('\x1b[?1049h\x1b[2J\x1b[H');
            term.write('\x1b[1;31mALT HEADER\x1b[0m\r\nRow 2 link: https://alt.example\r\nRow 3 line\r\nRow 4 line');

            expect(term.screen.isAltScreen).toBe(true);
            expect(term.renderer._rowElements[0].innerHTML).toContain('ansi-red-fg');
            expect(term.renderer._rowElements[0].innerHTML).toContain('ALT HEADER');
            expect(term.renderer._rowElements[1].innerHTML).toContain('<a href="https://alt.example"');
            expect(term.renderer._rowElements[2].innerHTML).toContain('Row 3 line');
            expect(term.renderer._rowElements[3].innerHTML).toContain('Row 4 line');
            for (let r = 0; r < 8; r++) {
                expect(term.renderer._rowElements[r].innerHTML).not.toContain('primary-text');
                expect(term.renderer._rowElements[r].innerHTML).not.toContain('https://example.com');
            }
            for (let r = 4; r < 8; r++) {
                expect(term.renderer._rowElements[r].innerHTML.trim()).toBe('');
            }

            // Hide cursor, then show cursor on blank row 5 (1-based row 6 col 5)
            term.write('\x1b[?25l');
            expect(term.renderer._rowElements.every((el) => !el.innerHTML.includes('terminal__cursor'))).toBe(true);
            term.write('\x1b[?25h\x1b[6;5H');
            expect(term.renderer._rowElements[5].innerHTML).toContain('terminal__cursor block');

            // Partial erase from row 3 col 1 to end of display (\x1b[0J)
            term.write('\x1b[3;1H\x1b[0J');
            expect(term.renderer._rowElements[0].innerHTML).toContain('ALT HEADER');
            expect(term.renderer._rowElements[1].innerHTML).toContain('<a href="https://alt.example"');
            expect(term.renderer._rowElements[2].innerHTML).not.toContain('Row 3 line');
            expect(term.renderer._rowElements[3].innerHTML).not.toContain('Row 4 line');

            // Full erase (\x1b[2J\x1b[H)
            term.write('\x1b[2J\x1b[H');
            expect(term.renderer._rowElements.every((el) => !el.innerHTML.includes('ALT HEADER') && !el.innerHTML.includes('alt.example'))).toBe(true);
            expect(term.renderer._rowElements[0].innerHTML).toContain('terminal__cursor block');

            // Resize smaller and back while in alt screen
            term.resize(30, 6);
            term.write('\x1b[2;1HResized Alt');
            expect(term.renderer._rowElements.length).toBe(6);
            expect(term.renderer._rowHtmlCache.length).toBe(6);
            expect(term.renderer._rowElements[1].innerHTML).toContain('Resized Alt');

            term.resize(40, 8);
            expect(term.renderer._rowElements.length).toBe(8);
            expect(term.renderer._rowHtmlCache.length).toBe(8);

            // Exit alt screen -> primary DOM innerHTML fully restored
            term.write('\x1b[?1049l');
            expect(term.screen.isAltScreen).toBe(false);
            expect(term.renderer._rowElements.map((el) => el.innerHTML)).toEqual(primaryHtml);

            // Typing on restored primary prompt updates DOM cleanly
            term.sendKey('o');
            term.sendKey('k');
            expect(term.renderer._rowElements[4].innerHTML).toContain('brsh:root$ ok');
            expect(term.renderer._rowElements[5].innerHTML).toBe('');
            expect(term.renderer._rowElements[6].innerHTML).toBe('');
            expect(term.renderer._rowElements[7].innerHTML).toBe('');
        } finally {
            term.destroy();
        }
    });

    it('completes shell commands and renders trailing prompt cleanly when outputAnimation is "type"', async () => {
        const shell = new Shell({ filesystem: { root: {} }, cwd: '/root', hostname: 'brsh' });
        const ready = waitForReady(shell);
        const term = new Terminal({
            el: document.createElement('div'),
            cli: shell,
            cols: 60,
            rows: 10,
            outputAnimation: 'type',
            animateSpeed: 5
        });
        await ready;

        try {
            const done = waitForReady(shell);
            shell.onCommand('echo animated-hello');
            await done;

            const start = Date.now();
            while (Date.now() - start < 500) {
                if (!term._typeQueue && term._typeTimer === null && term.getScreenText().includes('animated-hello') && term.getScreenText().includes('brsh:root$')) {
                    break;
                }
                await new Promise((r) => setTimeout(r, 15));
            }

            const screenText = term.getScreenText();
            expect(screenText).toContain('animated-hello');
            expect(screenText).toContain('brsh:root$');
            expect(term.renderer._rowElements.some((el) => el.innerHTML.includes('animated-hello'))).toBe(true);
            expect(term.renderer._rowElements.some((el) => el.innerHTML.includes('brsh:root$'))).toBe(true);

            // Subsequent typing renders synchronously on the prompt row
            term.sendKey('a');
            expect(term.getScreenText()).toContain('brsh:root$ a');
            expect(term.renderer._rowElements.some((el) => el.innerHTML.includes('brsh:root$ a'))).toBe(true);
        } finally {
            term.reset();
            term.destroy();
        }
    });
});



