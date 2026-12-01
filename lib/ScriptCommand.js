'use strict';

const LocalCommand = require('./local/LocalCommand');
const { parseVtKeys, hasCustomStdinListener } = require('./TtyStream');
const { splitStatements } = require('./shellSyntax');

/**
 * Returns true if the first line of a file is a shebang for a known/supported
 * interpreter: #!/sh.js (legacy), #!/bin/sh, or #!/bin/brsh.
 */
function isKnownInterpreter(firstLine) {
    return /^#!\/(sh\.js|bin\/(sh|brsh))/.test(firstLine);
}

class ScriptCommand extends LocalCommand {
    constructor(script, args, context, source = false) {
        super(args, context);
        this.script = script;
        this.source = source;
    }

    // Only capture input when the sandbox itself has a command waiting for it
    // (e.g. an active `read` or interactive TUI/WASM app). This prevents swallowing
    // keystrokes during normal non-interactive command execution.
    get captureInput() {
        if (!this.sandbox || !this.sandbox.runningCommand) return false;
        const child = this.sandbox.runningCommand;
        return Boolean(
            child.captureInput
            || child.interactive
            || child._inAltScreen
            || hasCustomStdinListener(child)
        );
    }

    get interactive() {
        return !!(this.sandbox
            && this.sandbox.runningCommand
            && this.sandbox.runningCommand.interactive);
    }

    get isRaw() {
        if (this.sandbox && this.sandbox.runningCommand) {
            const child = this.sandbox.runningCommand;
            return Boolean(child.isRaw || (child.stdinStream && child.stdinStream.isRaw));
        }
        return Boolean(this.stdinStream && this.stdinStream.isRaw);
    }

    get _inAltScreen() {
        return Boolean(
            this.__inAltScreen ||
            (this.sandbox
                && this.sandbox.runningCommand
                && this.sandbox.runningCommand._inAltScreen)
        );
    }

    set _inAltScreen(val) {
        this.__inAltScreen = Boolean(val);
    }

    onInput(char) {
        if ((char === '^C' || char === '\x03') && !this.isRaw) {
            this.kill('SIGINT');
            return;
        }
        if (this.sandbox) {
            this.sandbox.onInput(char);
        }
    }

    kill(signal = 'SIGINT') {
        this._killed = true;
        if (this.sandbox && this.sandbox.runningCommand && typeof this.sandbox.runningCommand.kill === 'function') {
            this.sandbox.runningCommand.kill(signal);
        }
        if (!this.inline && this.sandbox && typeof this.sandbox.destroy === 'function') {
            this.sandbox.destroy(130);
        }
        super.kill(signal);
    }

    //runs block text straight in the given shell rather than a sandbox copy, so cd, functions
    //and variables set by a block typed at the prompt stick around
    runInline(shell, text) {
        this.inline = true;
        this.sandbox = shell;
        this._scriptFunctions = {};
        return this._executeNodes(this._parseLines(text.split('\n')))
            .catch(e => {
                if (e && (e.__type === 'return' || e.__type === 'errexit')) {
                    shell.lastCode = e.code;
                } else if (e && (e.__type === 'break' || e.__type === 'continue')) {
                    shell.emit('stdErr', `${e.__type}: only meaningful in a for or while loop`);
                    shell.lastCode = 1;
                } else {
                    return Promise.reject(e);
                }
            });
    }

    run() {
        this._managesOwnStdinCapture = true;
        const rawRef = (this.context && this.context.fs) || this.fs;
        const fs = (rawRef && rawRef[Symbol.for('brsh.fs.target')]) || rawRef;
        const fsOpts = fs && fs.isRealFilesystem
            ? { useRealFilesystem: true }
            : { filesystem: (fs && fs.getRaw()) || {}, permissions: (fs && fs.getRawPermissions()) || {} };
        this.sandbox = new globalThis.shell({
            cwd: (fs && fs.cwd) || '/',
            ...fsOpts,
            subshell: true
        });
        this.sandbox.context.source(this.context);
        if (!this.source) {
            //each script starts its own option parsing, not wherever the caller got to
            this.sandbox.context.setVar('OPTIND', '1');
            if (this.scriptName) {
                this.sandbox.context.setVar('0', this.scriptName);
            }
        }

        const cols = (this.stdout && this.stdout.columns)
            || (this.stdinStream && this.stdinStream.columns)
            || (this.context && typeof this.context.getVar === 'function' && parseInt(this.context.getVar('COLUMNS'), 10))
            || 80;
        const rows = (this.stdout && this.stdout.rows)
            || (this.stdinStream && this.stdinStream.rows)
            || (this.context && typeof this.context.getVar === 'function' && parseInt(this.context.getVar('LINES'), 10))
            || 24;
        if (typeof this.sandbox.setTerminalSize === 'function') {
            this.sandbox.setTerminalSize(cols, rows);
        }

        if (Array.isArray(this.arguments)) {
            this.arguments.forEach((arg, i) =>
                this.sandbox.context.setVar(String(i + 1), arg));
            this.sandbox.context.setVar('#', String(this.arguments.length));
            this.sandbox.context.setVar('@', this.arguments.join(' '));
            this.sandbox.context.setVar('*', this.arguments.join(' '));
        }

        // Remove default Command.js parsed keystroke listener so raw TTY chunks pass cleanly
        // to interactive WASM/TUI child commands without double-firing onInput
        if (this._onStdinStreamData && this.stdinStream && typeof this.stdinStream.off === 'function') {
            this.stdinStream.off('data', this._onStdinStreamData);
        }

        const onParentStdin = (chunk) => {
            if (!this.sandbox || !this.sandbox.runningCommand) return;
            const child = this.sandbox.runningCommand;
            const childIsRaw = Boolean(child.isRaw || (child.stdinStream && child.stdinStream.isRaw));
            const isCtrlC = (typeof chunk === 'string' && chunk === '\x03')
                || (chunk instanceof Uint8Array && chunk.length === 1 && chunk[0] === 3)
                || ((typeof Buffer !== 'undefined' && Buffer.isBuffer(chunk)) && chunk.length === 1 && chunk[0] === 3);
            if (isCtrlC && !childIsRaw) {
                this.kill('SIGINT');
                return;
            }
            const hasStreamListeners = hasCustomStdinListener(child);
            if (child.interactive || child._inAltScreen || hasStreamListeners) {
                if (child.stdinStream) {
                    child.stdinStream.pushData(chunk);
                }
                return;
            }
            if (child.captureInput && typeof child.onInput === 'function') {
                for (const k of parseVtKeys(chunk)) {
                    if (k === '^C' && !childIsRaw) {
                        this.kill('SIGINT');
                        return;
                    }
                    if (!childIsRaw) {
                        if (k === 'Enter') this.stdout.write('\r\n');
                        else if (k === 'Backspace') this.stdout.write('\b \b');
                        else if (k.length === 1) this.stdout.write(k);
                    }
                    child.onInput(k);
                }
            }
        };

        const forwardResize = (cols, rows) => {
            if (this.sandbox && typeof this.sandbox.setTerminalSize === 'function') {
                const cur = this.sandbox._terminalSize;
                if (!cur || cur.cols !== cols || cur.rows !== rows) {
                    this.sandbox.setTerminalSize(cols, rows);
                }
            }
        };

        const onParentStdinResize = () => {
            if (this.stdinStream) {
                forwardResize(this.stdinStream.columns, this.stdinStream.rows);
            }
        };

        const onParentStdoutResize = () => {
            if (this.stdout) {
                forwardResize(this.stdout.columns, this.stdout.rows);
            }
        };

        const cleanupListeners = () => {
            if (this.stdinStream && typeof this.stdinStream.off === 'function') {
                this.stdinStream.off('data', onParentStdin);
                this.stdinStream.off('resize', onParentStdinResize);
            }
            if (this.stdout && typeof this.stdout.off === 'function') {
                this.stdout.off('resize', onParentStdoutResize);
            }
        };

        if (this.stdinStream && typeof this.stdinStream.on === 'function') {
            this.stdinStream.on('data', onParentStdin);
            this.stdinStream.on('resize', onParentStdinResize);
        }
        if (this.stdout && this.stdout !== this.stdinStream && typeof this.stdout.on === 'function') {
            this.stdout.on('resize', onParentStdoutResize);
        }

        this.sandbox.on('stdOut', data => { this.stdOut = data; this.flush(); });
        this.sandbox.on('stdErr', data => { this.stdErr = data; this.flush(); });
        if (this.sandbox.stdout && typeof this.sandbox.stdout.on === 'function') {
            this.sandbox.stdout.on('data', chunk => {
                if (this.stdout && typeof this.stdout.write === 'function') {
                    this.stdout.write(chunk);
                }
            });
        }
        if (this.sandbox.stderr && typeof this.sandbox.stderr.on === 'function') {
            this.sandbox.stderr.on('data', chunk => {
                if (this.stderr && typeof this.stderr.write === 'function') {
                    this.stderr.write(chunk);
                }
            });
        }

        this._scriptFunctions = {};

        const lines = this.script.split(/\r?\n/);

        if (!isKnownInterpreter(lines[0])) {
            const interpreter = lines[0].startsWith('#!')
                ? lines[0].slice(2).split(/\s/)[0]
                : lines[0];
            cleanupListeners();
            return Promise.reject(`${interpreter}: bad interpreter: No such file or directory`);
        }

        const nodes = this._parseLines(lines.slice(1));
        return this._executeNodes(nodes)
            .catch(e => {
                if (e && e.__type === 'return') {
                    this.sandbox.lastCode = e.code;
                } else if (e && e.__type === 'errexit') {
                    this.sandbox.lastCode = e.code;
                } else if (e && (e.__type === 'break' || e.__type === 'continue')) {
                    this.stdErr = `${e.__type}: only meaningful in a for or while loop`;
                    this.sandbox.lastCode = 1;
                } else {
                    return Promise.reject(e);
                }
            })
            .finally(() => {
                cleanupListeners();
            })
            .then(() => {
                this.exitCode = this.sandbox.lastCode;
                if(this.source) {
                    this.context.source(this.sandbox.context);
                }
            });
    }

    /**
     * POSIX sh requires logical lines to span multiple physical lines when quotes
     * (' or ") remain unclosed or when a line ends with an unescaped backslash
     * line continuation. This accumulates the raw script lines into complete
     * logical lines before block parsing and tokenization occur.
     */
    _accumulateLines(lines) {
        const accumulated = [];
        let current = null;
        let inSingle = false;
        let inDouble = false;
        let lastWasContinuation = false;

        for (let i = 0; i < lines.length; i++) {
            const rawLine = lines[i];

            if (current === null) {
                current = rawLine;
            } else {
                if (lastWasContinuation) {
                    current += rawLine;
                } else if (inSingle || inDouble) {
                    current += '\n' + rawLine;
                } else {
                    current += rawLine;
                }
            }

            let j = 0;
            let isContinuation = false;
            let isComment = false;

            while (j < rawLine.length) {
                const ch = rawLine[j];
                if (inSingle) {
                    if (ch === "'") {
                        inSingle = false;
                    }
                    j++;
                } else if (inDouble) {
                    if (ch === '\\' && j + 1 < rawLine.length) {
                        j += 2;
                    } else if (ch === '\\' && j + 1 === rawLine.length) {
                        isContinuation = true;
                        j++;
                    } else if (ch === '"') {
                        inDouble = false;
                        j++;
                    } else {
                        j++;
                    }
                } else {
                    if (ch === '#' && (j === 0 || /\s/.test(rawLine[j - 1]))) {
                        isComment = true;
                        break;
                    }
                    if (ch === '\\' && j + 1 < rawLine.length) {
                        j += 2;
                    } else if (ch === '\\' && j + 1 === rawLine.length) {
                        isContinuation = true;
                        j++;
                    } else if (ch === "'") {
                        inSingle = true;
                        j++;
                    } else if (ch === '"') {
                        inDouble = true;
                        j++;
                    } else {
                        j++;
                    }
                }
            }

            if (!inSingle && !isContinuation && !isComment) {
                const match = rawLine.match(/(\\+)\s*$/);
                if (match && match[1].length % 2 === 1) {
                    isContinuation = true;
                }
            }

            lastWasContinuation = isContinuation;

            if (isContinuation) {
                current = current.replace(/\\\s*$/, '');
            }

            if (!inSingle && !inDouble && !isContinuation) {
                accumulated.push(current);
                current = null;
                lastWasContinuation = false;
            }
        }

        if (current !== null) {
            accumulated.push(current);
        }

        return accumulated;
    }

    //the block parser wants then/else/do/fi on their own lines, so break one-liners
    //like `if x; then y; elif z; then w; else v; fi` apart first. case blocks and
    //function definitions are left alone, their bodies have their own ; rules.
    _splitKeywordLines(lines) {
        const keyword = /^(?:then|elif|else|fi|do|done)(?=\s|$)/;
        const keywordWithRest = /^(?:then|else|do)\s+\S/;
        const out = [];
        let caseDepth = 0;

        lines.forEach(line => {
            const trimmed = line.trim();

            //one-line case and function definitions get laid out the way their parsers expect
            const oneLineCase = /^case\s+(.+?)\s+in\s+([\s\S]*?)\s*;*\s*esac$/.exec(trimmed);
            if(oneLineCase) {
                out.push(`case ${oneLineCase[1]} in`);
                splitStatements(oneLineCase[2], ';;').forEach(clause => out.push(`${clause};;`));
                out.push('esac');
                return;
            }
            const oneLineFunc = /^((?:function\s+\w+|\w+\s*\(\s*\))\s*)\{\s*(\S[\s\S]*?)\s*;?\s*\}$/.exec(trimmed);
            if(oneLineFunc) {
                out.push(`${oneLineFunc[1].trim()} {`, ...splitStatements(oneLineFunc[2]), '}');
                return;
            }

            const isCase = /^case(?=\s|$)/.test(trimmed);
            if(caseDepth > 0 || isCase || /^(?:function\s+[\w]+|[\w]+\s*\(\s*\))/.test(trimmed)) {
                if(isCase && !/\besac\b/.test(trimmed)) {
                    caseDepth++;
                } else if(caseDepth > 0 && /^esac(?=\s|$)/.test(trimmed)) {
                    caseDepth--;
                }
                out.push(line);
                return;
            }

            const statements = splitStatements(trimmed);
            if(statements.length < 2 && !statements.some(st => keywordWithRest.test(st))) {
                out.push(line);
                return;
            }

            statements.forEach(st => {
                const word = keyword.exec(st);
                if(word && keywordWithRest.test(st)) {
                    out.push(word[0], st.slice(word[0].length).trim());
                } else {
                    out.push(st);
                }
            });
        });
        return out;
    }

    _parseLines(lines) {
        lines = this._splitKeywordLines(this._accumulateLines(lines));
        const nodes = [];
        let i = 0;
        while (i < lines.length) {
            const line = lines[i].trim();
            if (!line || line.startsWith('#')) { i++; continue; }

            if (line.startsWith('if ') || line === 'if') {
                const result = this._parseIf(lines, i);
                nodes.push(result.node);
                i += result.consumed;
                continue;
            }
            if (line.startsWith('while ')) {
                const result = this._parseWhile(lines, i);
                nodes.push(result.node);
                i += result.consumed;
                continue;
            }
            if (line.startsWith('for ')) {
                const result = this._parseFor(lines, i);
                nodes.push(result.node);
                i += result.consumed;
                continue;
            }
            if (line.startsWith('case ') || line === 'case') {
                const result = this._parseCase(lines, i);
                nodes.push(result.node);
                i += result.consumed;
                continue;
            }
            if (/^(?:function\s+[\w\d_]+|[\w\d_]+\s*\(\s*\))\s*(?:\{.*)?$/.test(line)) {
                const result = this._parseFunction(lines, i);
                nodes.push(result.node);
                i += result.consumed;
                continue;
            }
            nodes.push({ type: 'command', line });
            i++;
        }
        return nodes;
    }

    _parseIf(lines, start) {
        const parseCondition = str => str
            .replace(/^(?:if|elif)\s+/, '')
            .replace(/\s*;\s*then\s*$/, '')
            .replace(/\s+then\s*$/, '')
            .trim();

        const clauses = [{ condition: parseCondition(lines[start].trim()), bodyLines: [] }];
        const elseLines = [];
        let currentClause = clauses[0];
        let inElse = false;
        let depth = 1;

        let i = start + 1;
        if (i < lines.length && lines[i].trim() === 'then') i++;

        while (i < lines.length) {
            const line = lines[i].trim();

            if (line.startsWith('if ') || line === 'if') depth++;

            if (line === 'fi') {
                depth--;
                if (depth === 0) { i++; break; }
            }

            if (depth === 1 && line.startsWith('elif ')) {
                const newClause = { condition: parseCondition(line), bodyLines: [] };
                clauses.push(newClause);
                currentClause = newClause;
                i++;
                if (i < lines.length && lines[i].trim() === 'then') i++;
                continue;
            }

            if (depth === 1 && line === 'else') {
                inElse = true;
                i++; continue;
            }

            if (inElse) elseLines.push(lines[i]);
            else currentClause.bodyLines.push(lines[i]);
            i++;
        }

        return { node: { type: 'if', clauses, elseLines }, consumed: i - start };
    }

    _parseWhile(lines, start) {
        let condition = lines[start].trim()
            .replace(/^while\s+/, '')
            .replace(/\s*;\s*do\s*$/, '')
            .replace(/\s+do\s*$/, '')
            .trim();

        let i = start + 1;
        if (i < lines.length && lines[i].trim() === 'do') i++;

        const bodyLines = [];
        let depth = 1;

        while (i < lines.length) {
            const line = lines[i].trim();
            if (line.startsWith('while ') || line.startsWith('for ')) depth++;
            if (line === 'done') {
                depth--;
                if (depth === 0) { i++; break; }
            }
            bodyLines.push(lines[i]);
            i++;
        }

        return { node: { type: 'while', condition, bodyLines }, consumed: i - start };
    }

    _parseFor(lines, start) {
        const firstLine = lines[start].trim()
            .replace(/\s*;\s*do\s*$/, '')
            .replace(/\s+do\s*$/, '');
        const match = firstLine.match(/^for\s+(\w+)\s+in\s+(.+)$/);
        const variable = match ? match[1] : '';
        const list = match ? match[2].trim() : '';

        let i = start + 1;
        if (i < lines.length && lines[i].trim() === 'do') i++;

        const bodyLines = [];
        let depth = 1;

        while (i < lines.length) {
            const line = lines[i].trim();
            if (line.startsWith('while ') || line.startsWith('for ')) depth++;
            if (line === 'done') {
                depth--;
                if (depth === 0) { i++; break; }
            }
            bodyLines.push(lines[i]);
            i++;
        }

        return { node: { type: 'for', variable, list, bodyLines }, consumed: i - start };
    }

    async _executeNodes(nodes) {
        for (const node of nodes) {
            if (this._killed || (this.sandbox && this.sandbox.destroyed)) break;
            await this._executeNode(node);
        }
    }

    _executeNode(node) {
        if (this._killed || (this.sandbox && this.sandbox.destroyed)) {
            return Promise.resolve();
        }
        if (node.type === 'function') {
            const funcName = node.name;
            const funcBody = node.bodyLines;
            const self = this;
            const LocalCmdBase = require('./local/LocalCommand');
            const FuncCmd = class extends LocalCmdBase {
                static get name() { return funcName; }
                run() {
                    // Set positional parameters ($1, $2, ..., $#, $@, $*) from call arguments
                    const prevCount = parseInt(self.sandbox.context.getVar('#') || '0', 10) || 0;
                    const maxCount = Math.max(prevCount, this.arguments.length);
                    const saved = [];
                    for (let i = 1; i <= maxCount; i++) {
                        const key = String(i);
                        saved.push({ key, prev: self.sandbox.context.getVar(key) });
                        if (i <= this.arguments.length) {
                            self.sandbox.context.setVar(key, this.arguments[i - 1]);
                        } else {
                            self.sandbox.context.unsetVar(key);
                        }
                    }
                    for (const key of ['#', '@', '*']) {
                        saved.push({ key, prev: self.sandbox.context.getVar(key) });
                    }
                    self.sandbox.context.setVar('#', String(this.arguments.length));
                    self.sandbox.context.setVar('@', this.arguments.join(' '));
                    self.sandbox.context.setVar('*', this.arguments.join(' '));
                    //each call gets a frame for `local`, restored when the function ends
                    const ctx = self.sandbox.context;
                    const frame = {};
                    ctx.localFrames.push(frame);
                    const restoreLocals = () => {
                        Object.entries(frame).forEach(([name, {had, value}]) =>
                            had ? ctx.vars[name] = value : delete ctx.vars[name]);
                        ctx.localFrames.splice(ctx.localFrames.indexOf(frame), 1);
                    };
                    const restore = () => {
                        restoreLocals();
                        saved.forEach(({ key, prev }) =>
                            prev ? self.sandbox.context.setVar(key, prev)
                                 : self.sandbox.context.unsetVar(key));
                    };
                    return self._executeFunctionBody(funcBody)
                        .then(() => { restore(); })
                        .catch(e => {
                            restore();
                            if (e && e.__type === 'return') {
                                this.exitCode = e.code;
                                return;
                            }
                            return Promise.reject(e);
                        });
                }
            };
            this.sandbox.context.setCommand(FuncCmd);
            return Promise.resolve();
        }
        if (node.type === 'command') {
            // Intercept 'return [n]' before it reaches the sandbox
            if (/^return(\s+\d+)?\s*$/.test(node.line.trim())) {
                const match = node.line.trim().match(/^return\s+(\d+)/);
                const code = match ? parseInt(match[1], 10) : 0;
                return Promise.reject({ __type: 'return', code });
            }
            // Intercept 'break [n]' and 'continue [n]' loop control signals
            if (/^break(\s+\d+)?\s*$/.test(node.line.trim())) {
                const match = node.line.trim().match(/^break\s+(\d+)/);
                const count = match ? parseInt(match[1], 10) : 1;
                return Promise.reject({ __type: 'break', count });
            }
            if (/^continue(\s+\d+)?\s*$/.test(node.line.trim())) {
                const match = node.line.trim().match(/^continue\s+(\d+)/);
                const count = match ? parseInt(match[1], 10) : 1;
                return Promise.reject({ __type: 'continue', count });
            }
            // xtrace (-x): print each command to stderr before executing
            const flags = this.sandbox.context.getVar('-') || '';
            if (flags.includes('x')) {
                if (this.inline) {
                    this.sandbox.emit('stdErr', `+ ${node.line.trim()}`);
                } else {
                    this.stdErr = `+ ${node.line.trim()}`;
                    this.flush();
                }
            }
            return this.sandbox.onCommand(node.line, false).then(() => {
                // errexit (-e): abort script on non-zero exit
                const currentFlags = this.sandbox.context.getVar('-') || '';
                if (currentFlags.includes('e') && this.sandbox.lastCode !== 0) {
                    return Promise.reject({ __type: 'errexit', code: this.sandbox.lastCode });
                }
            });
        }
        if (node.type === 'if') return this._executeIf(node);
        if (node.type === 'while') return this._executeWhile(node);
        if (node.type === 'for') return this._executeFor(node);
        if (node.type === 'case') return this._executeCase(node);
        return Promise.resolve();
    }

    async _executeIf(node) {
        for (const clause of node.clauses) {
            if (this._killed || (this.sandbox && this.sandbox.destroyed)) return;
            await this.sandbox.onCommand(clause.condition, false);
            if (this._killed || (this.sandbox && this.sandbox.destroyed)) return;
            if (this.sandbox.lastCode === 0) {
                return this._executeNodes(this._parseLines(clause.bodyLines));
            }
        }
        if (node.elseLines.length > 0 && !this._killed && !(this.sandbox && this.sandbox.destroyed)) {
            return this._executeNodes(this._parseLines(node.elseLines));
        }
    }

    //loops only ever await promises, which never lets timers or input run. hand the
    //event loop back every so often so a runaway loop can still be interrupted
    async _yieldToEventLoop() {
        const now = Date.now();
        if (now - (this._lastYield || now) < 20) {
            this._lastYield = this._lastYield || now;
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 0));
        this._lastYield = Date.now();
    }

    async _executeWhile(node) {
        while (!this._killed && !(this.sandbox && this.sandbox.destroyed)) {
            await this._yieldToEventLoop();
            await this.sandbox.onCommand(node.condition, false);
            if (this._killed || (this.sandbox && this.sandbox.destroyed)) break;
            if (this.sandbox.lastCode !== 0) break;
            try {
                await this._executeNodes(this._parseLines(node.bodyLines));
            } catch (e) {
                if (e && e.__type === 'break') {
                    if (e.count <= 1) break;
                    throw { __type: 'break', count: e.count - 1 };
                }
                if (e && e.__type === 'continue') {
                    if (e.count <= 1) continue;
                    throw { __type: 'continue', count: e.count - 1 };
                }
                throw e;
            }
        }
    }

    async _executeFor(node) {
        let items;
        if (node.list.trim() === '"$@"') {
            const count = parseInt(this.sandbox.context.getVar('#') || '0', 10);
            items = [];
            for (let idx = 1; idx <= count; idx++) {
                items.push(this.sandbox.context.getVar(String(idx)) || '');
            }
        } else {
            const expanded = await this.sandbox._replaceVariables(node.list);
            items = expanded.split(/\s+/).filter(Boolean);
        }
        for (const value of items) {
            await this._yieldToEventLoop();
            if (this._killed || (this.sandbox && this.sandbox.destroyed)) break;
            this.sandbox.context.setVar(node.variable, value);
            try {
                await this._executeNodes(this._parseLines(node.bodyLines));
            } catch (e) {
                if (e && e.__type === 'break') {
                    if (e.count <= 1) break;
                    throw { __type: 'break', count: e.count - 1 };
                }
                if (e && e.__type === 'continue') {
                    if (e.count <= 1) continue;
                    throw { __type: 'continue', count: e.count - 1 };
                }
                throw e;
            }
        }
    }

    _parseFunction(lines, start) {
        const line = lines[start].trim();
        const nameMatch = line.match(/^function\s+([\w\d_]+)/)
            || line.match(/^([\w\d_]+)\s*\(/);
        const name = nameMatch ? nameMatch[1] : '';

        let i = start + 1;
        // If opening brace not on the definition line, find it
        if (!line.includes('{')) {
            while (i < lines.length && !lines[i].includes('{')) i++;
            i++; // skip the { line
        }

        const bodyLines = [];
        let depth = 1;
        while (i < lines.length) {
            const trimmed = lines[i].trim();
            if (trimmed === '}') { i++; break; }
            // Track nested brace depth
            const opens = (lines[i].match(/\{/g) || []).length;
            const closes = (lines[i].match(/\}/g) || []).length;
            depth += opens - closes;
            if (depth <= 0) { i++; break; }
            bodyLines.push(lines[i]);
            i++;
        }

        return { node: { type: 'function', name, bodyLines }, consumed: i - start };
    }

    _parseCase(lines, start) {
        const firstLine = lines[start].trim();
        const match = firstLine.match(/^case\s+(.+?)\s+in\s*$/);
        const word = match ? match[1] : '';

        let i = start + 1;
        const clauses = [];
        let currentPattern = null;
        let currentBody = [];

        while (i < lines.length) {
            const raw = lines[i];
            const line = raw.trim();
            i++;

            if (!line || line.startsWith('#')) continue;
            if (line === 'esac') break;

            if (currentPattern === null) {
                // Pattern line: "pattern) rest" or "pattern)"
                const patMatch = line.match(/^(.+?)\)\s*(.*)$/);
                if (patMatch) {
                    currentPattern = patMatch[1].trim();
                    const rest = patMatch[2].trim();
                    if (rest === ';;') {
                        clauses.push({ pattern: currentPattern, bodyLines: [] });
                        currentPattern = null;
                    } else if (rest.endsWith(';;')) {
                        const body = rest.slice(0, -2).trim();
                        clauses.push({ pattern: currentPattern, bodyLines: body ? [body] : [] });
                        currentPattern = null;
                    } else if (rest) {
                        currentBody = [rest];
                    } else {
                        currentBody = [];
                    }
                }
            } else if (line === ';;') {
                clauses.push({ pattern: currentPattern, bodyLines: currentBody });
                currentPattern = null;
                currentBody = [];
            } else if (line.endsWith(';;')) {
                currentBody.push(line.slice(0, -2).trim());
                clauses.push({ pattern: currentPattern, bodyLines: currentBody });
                currentPattern = null;
                currentBody = [];
            } else {
                currentBody.push(raw);
            }
        }

        // Handle an unclosed final clause
        if (currentPattern !== null) {
            clauses.push({ pattern: currentPattern, bodyLines: currentBody });
        }

        return { node: { type: 'case', word, clauses }, consumed: i - start };
    }

    _executeFunctionBody(bodyLines) {
        return this._executeNodes(this._parseLines(bodyLines));
    }

    async _executeCase(node) {
        const expanded = await this.sandbox._replaceVariables(node.word);
        // Strip outer quotes produced by variable expansion
        const value = ((expanded.startsWith('"') && expanded.endsWith('"'))
            || (expanded.startsWith("'") && expanded.endsWith("'")))
            ? expanded.slice(1, -1) : expanded;

        for (const clause of node.clauses) {
            const cleaned = clause.pattern.replace(/^\(\s*/, '');
            const alternatives = cleaned.split('|').map(p => p.trim());
            if (alternatives.some(alt => this._matchPattern(alt, value))) {
                return this._executeNodes(this._parseLines(clause.bodyLines));
            }
        }
    }

    _matchPattern(pattern, value) {
        let regexStr = '';
        let i = 0;
        //a quoted or backslash escaped char matches itself instead of acting as a glob
        const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        while (i < pattern.length) {
            const ch = pattern[i];
            if (ch === '\\' && i + 1 < pattern.length) {
                regexStr += literal(pattern[i + 1]);
                i += 2;
            } else if ((ch === '"' || ch === "'") && pattern.indexOf(ch, i + 1) !== -1) {
                const end = pattern.indexOf(ch, i + 1);
                regexStr += literal(pattern.slice(i + 1, end));
                i = end + 1;
            } else if (ch === '[') {
                const end = pattern.indexOf(']', i + 1);
                if (end !== -1) {
                    regexStr += pattern.slice(i, end + 1);
                    i = end + 1;
                } else {
                    regexStr += '\\[';
                    i++;
                }
            } else if (ch === '*') {
                regexStr += '.*';
                i++;
            } else if (ch === '?') {
                regexStr += '.';
                i++;
            } else if (/[.+^${}()|\\]/.test(ch)) {
                regexStr += '\\' + ch;
                i++;
            } else {
                regexStr += ch;
                i++;
            }
        }
        try {
            return new RegExp('^' + regexStr + '$').test(value);
        } catch (_) {
            return false;
        }
    }
}

module.exports = ScriptCommand;
module.exports.isKnownInterpreter = isKnownInterpreter;
