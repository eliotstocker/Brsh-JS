import { describe, it, expect, beforeEach } from 'vitest';
import { createShell, run } from './helpers.js';

describe('export', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('sets an environment variable', async () => {
        await shell.onCommand('export MYVAR=hello');
        expect(shell.context.getVar('MYVAR')).toBe('hello');
    });

    it('allows reading the variable via echo', async () => {
        await shell.onCommand('export GREETING=hi');
        const { output } = await run(shell, 'echo $GREETING');
        expect(output).toContain('hi');
    });

    it('errors without an argument', async () => {
        const { exitCode } = await run(shell, 'export');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('alias', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('creates an alias that executes the mapped command', async () => {
        // Use quotes so the full "echo hello" is treated as the alias value
        await shell.onCommand("alias 'greet=echo hello'");
        const { output } = await run(shell, 'greet');
        expect(output).toContain('hello');
    });

    it('errors without a key=value pair', async () => {
        const { exitCode } = await run(shell, 'alias noequals');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('cd', () => {
    let shell;
    beforeEach(async () => {
        shell = await createShell({
            filesystem: { home: { user: {} } }
        });
    });

    it('changes to an absolute directory', async () => {
        await shell.onCommand('cd /home');
        expect(shell.context.fs.cwd).toBe('/home/');
    });

    it('changes to a nested directory', async () => {
        await shell.onCommand('cd /home/user');
        expect(shell.context.fs.cwd).toBe('/home/user/');
    });

    it('navigates up with ..', async () => {
        await shell.onCommand('cd /home/user');
        await shell.onCommand('cd ..');
        expect(shell.context.fs.cwd).toBe('/home/');
    });

    it('errors on a non-existent directory', async () => {
        const { errors, exitCode } = await run(shell, 'cd /does/not/exist');
        expect(errors.length).toBeGreaterThan(0);
        expect(exitCode).toBeGreaterThan(0);
    });

    it('errors when target is a file not a directory', async () => {
        const s = await createShell({ filesystem: { home: { 'file.txt': 'data' } } });
        const { errors, exitCode } = await run(s, 'cd /home/file.txt');
        expect(errors.length).toBeGreaterThan(0);
        expect(exitCode).toBeGreaterThan(0);
    });

    it('errors without an argument', async () => {
        const { exitCode } = await run(shell, 'cd');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('clear', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('emits a clear event', () => {
        return new Promise((resolve) => {
            shell.once('clear', resolve);
            shell.onCommand('clear');
        });
    });

    it('errors with unexpected arguments', async () => {
        const { exitCode } = await run(shell, 'clear extra');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('exit', () => {
    it('destroys the shell and emits exit with code 0', async () => {
        const shell = await createShell();
        return new Promise((resolve) => {
            shell.once('exit', (code) => {
                expect(code).toBe(0);
                resolve();
            });
            shell.onCommand('exit');
        });
    });

    it('exits with a specific code', async () => {
        const shell = await createShell();
        return new Promise((resolve) => {
            shell.once('exit', (code) => {
                expect(code).toBe(42);
                resolve();
            });
            shell.onCommand('exit 42');
        });
    });
});

describe('which', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('finds a built-in command and returns exit code 0', async () => {
        const { exitCode } = await run(shell, 'which echo');
        expect(exitCode).toBe(0);
    });

    it('outputs the full path for a found command', async () => {
        const { output } = await run(shell, 'which echo');
        expect(output.join(' ')).toMatch(/\/bin\/echo/);
    });

    it('returns non-zero for an unknown command', async () => {
        const { exitCode } = await run(shell, 'which nothinghere');
        expect(exitCode).toBeGreaterThan(0);
    });

    it('errors without an argument', async () => {
        const { exitCode } = await run(shell, 'which');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('read', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('streams a prompt before waiting for input', () => {
        return new Promise((resolve, reject) => {
            const tid = setTimeout(() => reject(new Error('prompt not received')), 500);
            shell.once('stdErr', (line) => {
                clearTimeout(tid);
                expect(line).toBe('enter value: ');
                shell.onInput('a');
                shell.onInput('b');
                shell.onInput('c');
                resolve();
            });
            shell.onCommand('read -p "enter value: " -n 3 INPUT');
        });
    });

    it('stores received characters in the named variable', async () => {
        const p = shell.onCommand('read -n 1 -t 1 CHAR');
        // _runCommand is async so drain all microtasks before sending input
        await new Promise(resolve => setImmediate(resolve));
        shell.onInput('x');
        await p;
        expect(shell.context.getVar('CHAR')).toBe('x');
    });

    const feed = async (cmd, text) => {
        const p = shell.onCommand(cmd);
        await new Promise(resolve => setImmediate(resolve));
        [...text].forEach(c => shell.onInput(c));
        shell.onInput('Enter');
        await p;
    };

    it('splits input across multiple names, last takes the remainder', async () => {
        await feed('read -t 1 A B C', '  one two  three four  ');
        expect(shell.context.getVar('A')).toBe('one');
        expect(shell.context.getVar('B')).toBe('two');
        expect(shell.context.getVar('C')).toBe('three four');
    });

    it('respects IFS', async () => {
        await shell.onCommand('export IFS=:');
        await feed('read -t 1 A B', 'x:y:z');
        expect(shell.context.getVar('A')).toBe('x');
        expect(shell.context.getVar('B')).toBe('y:z');
    });

    it('trims surrounding IFS whitespace with a single name', async () => {
        await feed('read -t 1 V', '   padded value  ');
        expect(shell.context.getVar('V')).toBe('padded value');
    });

    it('leaves extra names empty when input has fewer fields', async () => {
        await feed('read -t 1 A B C', 'only');
        expect(shell.context.getVar('A')).toBe('only');
        expect(shell.context.getVar('B')).toBe('');
        expect(shell.context.getVar('C')).toBe('');
    });

    it('handles whitespace around non-whitespace IFS separators', async () => {
        await shell.onCommand('export IFS=" :"');
        await feed('read -t 1 A B C', 'x : y z');
        expect(shell.context.getVar('A')).toBe('x');
        expect(shell.context.getVar('B')).toBe('y');
        expect(shell.context.getVar('C')).toBe('z');
    });

    it('treats an escaped backslash as a literal backslash without -r', async () => {
        await feed('read -t 1 V', 'a\\\\b');
        expect(shell.context.getVar('V')).toBe('a\\b');
    });

    it('continues the line on backslash-newline without -r', async () => {
        const p = shell.onCommand('read -t 1 V');
        await new Promise(resolve => setImmediate(resolve));
        ['a', '\\', 'Enter', 'b', 'Enter'].forEach(k => shell.onInput(k));
        await p;
        expect(shell.context.getVar('V')).toBe('ab');
    });

    it('ends the line on backslash-newline with -r', async () => {
        const p = shell.onCommand('read -r -t 1 V');
        await new Promise(resolve => setImmediate(resolve));
        ['a', '\\', 'Enter'].forEach(k => shell.onInput(k));
        await p;
        expect(shell.context.getVar('V')).toBe('a\\');
    });

    it('accepts -r combined with -n', async () => {
        const p = shell.onCommand('read -r -n 3 -t 1 V');
        await new Promise(resolve => setImmediate(resolve));
        [...'a\\bcd'].forEach(c => shell.onInput(c));
        await p;
        expect(shell.context.getVar('V')).toBe('a\\b');
    });

    it('mentions -r in usage', async () => {
        const { output } = await run(shell, 'read -h');
        expect(output.join(' ')).toContain('-r');
    });

    it('strips backslashes without -r', async () => {
        await feed('read -t 1 V', 'a\\bc');
        expect(shell.context.getVar('V')).toBe('abc');
    });

    it('keeps backslashes with -r', async () => {
        await feed('read -r -t 1 V', 'a\\bc');
        expect(shell.context.getVar('V')).toBe('a\\bc');
    });

    it('shows help with -h', async () => {
        const { output } = await run(shell, 'read -h');
        expect(output.join(' ')).toMatch(/usage/i);
    });
});

describe('source', () => {
    it('executes a script and merges exported variables into the current context', async () => {
        const shell = await createShell({
            filesystem: {
                scripts: { 'setup.sh': '#!/sh.js\nexport LOADED=yes' }
            }
        });
        await shell.onCommand('source /scripts/setup.sh');
        expect(shell.context.getVar('LOADED')).toBe('yes');
    });

    it('sourced aliases are available in the current context', async () => {
        const shell = await createShell({
            filesystem: {
                scripts: { 'aliases.sh': "#!/sh.js\nalias 'greet=echo hi'" }
            }
        });
        await shell.onCommand('source /scripts/aliases.sh');
        const { output } = await run(shell, 'greet');
        expect(output).toContain('hi');
    });

    it('errors on a non-existent file', async () => {
        const shell = await createShell();
        const { errors, exitCode } = await run(shell, 'source /nope.sh');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.length).toBeGreaterThan(0);
    });

    it('errors when the target has no shebang', async () => {
        const shell = await createShell({
            filesystem: {
                scripts: { 'plain.sh': 'just text, no shebang' }
            }
        });
        const { exitCode } = await run(shell, 'source /scripts/plain.sh');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('chmod', () => {
    let shell;
    beforeEach(async () => {
        shell = await createShell({
            filesystem: {
                home: {
                    'script.sh': '#!/bin/sh\necho hello',
                    'readme.txt': 'just text'
                }
            },
            cwd: '/home'
        });
    });

    it('sets octal mode on a file', async () => {
        await shell.onCommand('chmod 755 /home/script.sh');
        expect(shell.context.fs.getMode('/home/script.sh')).toBe(0o755);
    });

    it('sets a 3-digit octal mode', async () => {
        await shell.onCommand('chmod 644 /home/script.sh');
        expect(shell.context.fs.getMode('/home/script.sh')).toBe(0o644);
    });

    it('adds execute bit with +x', async () => {
        await shell.onCommand('chmod 644 /home/script.sh');
        await shell.onCommand('chmod +x /home/script.sh');
        const mode = shell.context.fs.getMode('/home/script.sh');
        expect(mode & 0o100).toBeTruthy();
    });

    it('removes execute bit with -x', async () => {
        await shell.onCommand('chmod 755 /home/script.sh');
        await shell.onCommand('chmod -x /home/script.sh');
        const mode = shell.context.fs.getMode('/home/script.sh');
        expect(mode & 0o111).toBe(0);
    });

    it('adds read bit with u+r', async () => {
        await shell.onCommand('chmod 000 /home/readme.txt');
        await shell.onCommand('chmod u+r /home/readme.txt');
        const mode = shell.context.fs.getMode('/home/readme.txt');
        expect(mode & 0o400).toBeTruthy();
    });

    it('errors on invalid mode', async () => {
        const { errors, exitCode } = await run(shell, 'chmod badmode /home/script.sh');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/invalid mode/i);
    });

    it('errors when file does not exist', async () => {
        const { errors, exitCode } = await run(shell, 'chmod 755 /home/nope.sh');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/No such file/i);
    });

    it('errors with no arguments', async () => {
        const { errors, exitCode } = await run(shell, 'chmod');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/usage/i);
    });

    it('allows running a script after chmod +x', async () => {
        const { output, exitCode } = await run(shell, './script.sh');
        expect(exitCode).toBeGreaterThan(0);

        await shell.onCommand('chmod +x /home/script.sh');
        const { output: out2, exitCode: code2 } = await run(shell, './script.sh');
        expect(code2).toBe(0);
        expect(out2).toContain('hello');
    });

    it('blocks execution of a script without execute permission', async () => {
        const { errors, exitCode } = await run(shell, './script.sh');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/permission denied/i);
    });
});

describe('pwd', () => {
    it('prints the current working directory', async () => {
        const shell = await createShell({ cwd: '/home' });
        const { output } = await run(shell, 'pwd');
        expect(output).toContain('/home');
    });

    it('prints / at root', async () => {
        const shell = await createShell({ cwd: '/' });
        const { output } = await run(shell, 'pwd');
        expect(output).toContain('/');
    });

    it('reflects cd changes', async () => {
        const shell = await createShell({
            filesystem: { home: { user: {} } },
            cwd: '/'
        });
        await shell.onCommand('cd /home/user');
        const { output } = await run(shell, 'pwd');
        expect(output).toContain('/home/user');
    });
});

describe('mkdir', () => {
    let shell;
    beforeEach(async () => {
        shell = await createShell({ filesystem: { home: {} }, cwd: '/home' });
    });

    it('creates a new directory', async () => {
        await run(shell, 'mkdir /home/newdir');
        const dir = shell.context.fs.getFileByPath('/home/newdir');
        expect(dir).toBeDefined();
        expect(dir.constructor).toBe(Object);
    });

    it('-p creates parent directories', async () => {
        await run(shell, 'mkdir -p /home/a/b/c');
        const dir = shell.context.fs.getFileByPath('/home/a/b/c');
        expect(dir).toBeDefined();
    });

    it('-p does not error if directory already exists', async () => {
        const { exitCode } = await run(shell, 'mkdir -p /home');
        expect(exitCode).toBe(0);
    });

    it('errors if directory exists without -p', async () => {
        const { exitCode, errors } = await run(shell, 'mkdir /home');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/File exists/i);
    });

    it('errors with no arguments', async () => {
        const { exitCode } = await run(shell, 'mkdir');
        expect(exitCode).toBeGreaterThan(0);
    });

    it('errors when parent directory is not writable', async () => {
        const shell = await createShell({
            filesystem: { protected: {} },
            permissions: { '/protected': 0o555 }
        });
        const { exitCode, errors } = await run(shell, 'mkdir /protected/newdir');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/permission denied/i);
        expect(shell.context.fs.getFileByPath('/protected/newdir')).toBeNull();
    });
});

describe('rm', () => {
    let shell;
    beforeEach(async () => {
        shell = await createShell({
            filesystem: {
                home: {
                    'file.txt': 'hello',
                    subdir: { 'inner.txt': 'inner' }
                }
            }
        });
    });

    it('removes a file', async () => {
        await run(shell, 'rm /home/file.txt');
        expect(shell.context.fs.getFileByPath('/home/file.txt')).toBeNull();
    });

    it('errors when removing a directory without -r', async () => {
        const { exitCode, errors } = await run(shell, 'rm /home/subdir');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/Is a directory/i);
    });

    it('-r removes a directory recursively', async () => {
        await run(shell, 'rm -r /home/subdir');
        expect(shell.context.fs.getFileByPath('/home/subdir')).toBeNull();
    });

    it('-f does not error on missing file', async () => {
        const { exitCode } = await run(shell, 'rm -f /home/nope.txt');
        expect(exitCode).toBe(0);
    });

    it('errors on missing file without -f', async () => {
        const { exitCode } = await run(shell, 'rm /home/nope.txt');
        expect(exitCode).toBeGreaterThan(0);
    });

    it('fires onChange after deleting a file', async () => {
        const changes = [];
        const shell2 = await createShell({
            filesystem: { home: { 'file.txt': 'hello' } },
            onFsChange: (fs) => changes.push(Object.keys(fs.home || {}))
        });
        await run(shell2, 'rm /home/file.txt');
        // Wait for microtask to fire
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(changes.length).toBeGreaterThan(0);
        expect(changes[changes.length - 1]).not.toContain('file.txt');
    });
});

describe('mv', () => {
    let shell;
    beforeEach(async () => {
        shell = await createShell({
            filesystem: { home: { 'file.txt': 'hello', dest: {} } }
        });
    });

    it('renames a file', async () => {
        await run(shell, 'mv /home/file.txt /home/renamed.txt');
        expect(shell.context.fs.getFileByPath('/home/renamed.txt')).toBe('hello');
        expect(shell.context.fs.getFileByPath('/home/file.txt')).toBeNull();
    });

    it('moves a file into a directory', async () => {
        await run(shell, 'mv /home/file.txt /home/dest');
        expect(shell.context.fs.getFileByPath('/home/dest/file.txt')).toBe('hello');
        expect(shell.context.fs.getFileByPath('/home/file.txt')).toBeNull();
    });

    it('errors on missing source', async () => {
        const { exitCode } = await run(shell, 'mv /home/nope.txt /home/dest');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('cp', () => {
    let shell;
    beforeEach(async () => {
        shell = await createShell({
            filesystem: {
                home: {
                    'file.txt': 'hello',
                    subdir: { 'inner.txt': 'inner' },
                    dest: {}
                }
            }
        });
    });

    it('copies a file', async () => {
        await run(shell, 'cp /home/file.txt /home/copy.txt');
        expect(shell.context.fs.getFileByPath('/home/copy.txt')).toBe('hello');
        expect(shell.context.fs.getFileByPath('/home/file.txt')).toBe('hello');
    });

    it('copies a file into a directory', async () => {
        await run(shell, 'cp /home/file.txt /home/dest');
        expect(shell.context.fs.getFileByPath('/home/dest/file.txt')).toBe('hello');
    });

    it('-r copies a directory recursively', async () => {
        await run(shell, 'cp -r /home/subdir /home/subdircopy');
        expect(shell.context.fs.getFileByPath('/home/subdircopy/inner.txt')).toBe('inner');
    });

    it('errors when copying directory without -r', async () => {
        const { exitCode, errors } = await run(shell, 'cp /home/subdir /home/dest2');
        expect(exitCode).toBeGreaterThan(0);
        expect(errors.join(' ')).toMatch(/omitting directory/i);
    });

    it('errors on missing source', async () => {
        const { exitCode } = await run(shell, 'cp /home/nope.txt /home/dest');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('onFsChange callback', () => {
    it('fires when a file is created via mkdir', async () => {
        const calls = [];
        const shell = await createShell({
            filesystem: { home: {} },
            onFsChange: (fs) => calls.push(fs)
        });
        await run(shell, 'mkdir /home/newdir');
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(calls.length).toBeGreaterThan(0);
        const last = calls[calls.length - 1];
        expect(last.home.newdir).toBeDefined();
    });

    it('fires with updated permissions after chmod', async () => {
        const calls = [];
        const shell = await createShell({
            filesystem: { home: { 'f.txt': 'x' } },
            onFsChange: (fs, perms) => calls.push(perms)
        });
        await run(shell, 'chmod 755 /home/f.txt');
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(calls.length).toBeGreaterThan(0);
        expect(calls[calls.length - 1]['/home/f.txt']).toBe(0o755);
    });

    it('does not fire in subshells (command substitution)', async () => {
        const calls = [];
        const shell = await createShell({
            onFsChange: () => calls.push(1)
        });
        // Command substitution runs in a subshell — should not trigger parent callback
        const beforeLen = calls.length;
        await run(shell, 'echo $(echo hello)');
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(calls.length).toBe(beforeLen);
    });
});

describe('jsfunction', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('defines and calls a no-arg function', async () => {
        await shell.onCommand("jsfunction hi 'args => \"hello world\"'");
        const { output, exitCode } = await run(shell, 'hi');
        expect(output).toContain('hello world');
        expect(exitCode).toBe(0);
    });

    it('passes arguments to the function', async () => {
        await shell.onCommand("jsfunction greet 'args => \"Hello \" + args[0]'");
        const { output } = await run(shell, 'greet Alice');
        expect(output).toContain('Hello Alice');
    });

    it('returning undefined produces no output and exits 0', async () => {
        await shell.onCommand("jsfunction noop 'args => undefined'");
        const { output, exitCode } = await run(shell, 'noop');
        expect(output.length).toBe(0);
        expect(exitCode).toBe(0);
    });

    it('invalid JS body gives stderr and exit code 1', async () => {
        const { errors, exitCode } = await run(shell, 'jsfunction bad "{{{"');
        expect(errors.length).toBeGreaterThan(0);
        expect(exitCode).toBe(1);
    });

    it('non-function expression gives stderr and exit code 1', async () => {
        const { errors, exitCode } = await run(shell, 'jsfunction notfn \'"hello"\'');
        expect(errors.length).toBeGreaterThan(0);
        expect(exitCode).toBe(1);
    });

    it('runtime error in function gives stderr and exit code 1', async () => {
        await shell.onCommand("jsfunction boom 'args => { throw new Error(\"boom\"); }'");
        const { errors, exitCode } = await run(shell, 'boom');
        expect(errors.join(' ')).toMatch(/boom/);
        expect(exitCode).toBe(1);
    });

    it('missing arguments gives usage error', async () => {
        const { errors, exitCode } = await run(shell, 'jsfunction');
        expect(errors.length).toBeGreaterThan(0);
        expect(exitCode).toBe(1);
    });

    it('async function return value is captured', async () => {
        await shell.onCommand("jsfunction asynchi 'args => Promise.resolve(\"async result\")'");
        const { output, exitCode } = await run(shell, 'asynchi');
        expect(output).toContain('async result');
        expect(exitCode).toBe(0);
    });

    it('can be defined and used within a script', async () => {
        const scriptShell = await createShell({
            filesystem: {
                scripts: {
                    'fn.sh': '#!/sh.js\njsfunction double \'args => String(Number(args[0]) * 2)\'\necho $(double 5)'
                }
            },
            permissions: { '/scripts/fn.sh': 0o755 }
        });
        const { output } = await run(scriptShell, '/scripts/fn.sh');
        expect(output).toContain('10');
    });
});

describe('set', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('prints all variables with no arguments', async () => {
        await shell.onCommand('export TESTVAR=hello');
        const { output } = await run(shell, 'set');
        expect(output.join('\n')).toMatch(/TESTVAR=hello/);
    });

    it('sets a flag with -e', async () => {
        await shell.onCommand('set -e');
        expect(shell.context.getVar('-')).toContain('e');
    });

    it('clears a flag with +e', async () => {
        await shell.onCommand('set -e');
        await shell.onCommand('set +e');
        expect(shell.context.getVar('-')).not.toContain('e');
    });

    it('sets multiple flags at once', async () => {
        await shell.onCommand('set -ex');
        const flags = shell.context.getVar('-');
        expect(flags).toContain('e');
        expect(flags).toContain('x');
    });

    it('set -- replaces positional parameters', async () => {
        await shell.onCommand('set -- alpha beta gamma');
        expect(shell.context.getVar('1')).toBe('alpha');
        expect(shell.context.getVar('2')).toBe('beta');
        expect(shell.context.getVar('3')).toBe('gamma');
        expect(shell.context.getVar('#')).toBe('3');
    });

    it('set -- with no args clears positional parameters', async () => {
        await shell.onCommand('set -- alpha beta');
        await shell.onCommand('set --');
        expect(shell.context.getVar('1')).toBe('');
        expect(shell.context.getVar('#')).toBe('0');
    });

    it('-e in a script stops execution after a failing command', async () => {
        const scriptShell = await createShell({
            filesystem: { scripts: { 'errexit.sh': '#!/sh.js\nset -e\necho before\nfalse\necho after' } },
            permissions: { '/scripts/errexit.sh': 0o755 }
        });
        const { output } = await run(scriptShell, '/scripts/errexit.sh');
        expect(output).toContain('before');
        expect(output).not.toContain('after');
    });

    it('-x in a script traces commands to stderr', async () => {
        const scriptShell = await createShell({
            filesystem: { scripts: { 'xtrace.sh': '#!/sh.js\nset -x\necho hello' } },
            permissions: { '/scripts/xtrace.sh': 0o755 }
        });
        const { errors, output } = await run(scriptShell, '/scripts/xtrace.sh');
        expect(errors.join('\n')).toContain('+ echo hello');
        expect(output).toContain('hello');
    });
});

describe('shift', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('drops the first positional parameter', async () => {
        await shell.onCommand('set -- a b c');
        await shell.onCommand('shift');
        expect(shell.context.getVar('1')).toBe('b');
        expect(shell.context.getVar('2')).toBe('c');
        expect(shell.context.getVar('3')).toBe('');
        expect(shell.context.getVar('#')).toBe('2');
    });

    it('shift N drops N parameters', async () => {
        await shell.onCommand('set -- a b c d');
        await shell.onCommand('shift 3');
        expect(shell.context.getVar('1')).toBe('d');
        expect(shell.context.getVar('#')).toBe('1');
    });

    it('errors when the count is out of range', async () => {
        await shell.onCommand('set -- a');
        const { errors, exitCode } = await run(shell, 'shift 2');
        expect(errors.join(' ')).toMatch(/out of range/);
        expect(exitCode).toBeGreaterThan(0);
        expect(shell.context.getVar('1')).toBe('a');
    });

    it('errors on a non-numeric count', async () => {
        const { errors, exitCode } = await run(shell, 'shift abc');
        expect(errors.join(' ')).toMatch(/numeric argument required/);
        expect(exitCode).toBeGreaterThan(0);
    });

    it('errors with no parameters', async () => {
        const { exitCode } = await run(shell, 'shift');
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('unset', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('removes a variable', async () => {
        await shell.onCommand('export FOO=bar');
        await shell.onCommand('unset FOO');
        expect(shell.context.getVar('FOO')).toBe('');
        expect('FOO' in shell.context.vars).toBe(false);
    });

    it('accepts -v and several names', async () => {
        await shell.onCommand('export A=1');
        await shell.onCommand('export B=2');
        await shell.onCommand('unset -v A B');
        expect(shell.context.getVar('A')).toBe('');
        expect(shell.context.getVar('B')).toBe('');
    });

    it('succeeds for a variable that is not set', async () => {
        const { exitCode, errors } = await run(shell, 'unset NOPE');
        expect(exitCode).toBe(0);
        expect(errors).toEqual([]);
    });

    it('errors on an invalid identifier', async () => {
        const { errors, exitCode } = await run(shell, 'unset 1bad-name');
        expect(errors.join(' ')).toMatch(/not a valid identifier/);
        expect(exitCode).toBeGreaterThan(0);
    });

    it('errors on unsupported options', async () => {
        const { errors, exitCode } = await run(shell, 'unset -f foo');
        expect(errors.join(' ')).toMatch(/only -v/);
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe(':', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    it('does nothing and exits 0', async () => {
        const { exitCode, output, errors } = await run(shell, ': whatever');
        expect(exitCode).toBe(0);
        expect(output).toEqual([]);
        expect(errors).toEqual([]);
    });

    it('still performs expansions in its arguments', async () => {
        await shell.onCommand(': ${NEWVAR:=assigned}');
        expect(shell.context.getVar('NEWVAR')).toBe('assigned');
    });

    it('resets the exit code after a failure', async () => {
        await shell.onCommand('false');
        const { exitCode } = await run(shell, ':');
        expect(exitCode).toBe(0);
    });
});

describe('local outside a function', () => {
    it('errors', async () => {
        const shell = await createShell();
        const { errors, exitCode } = await run(shell, 'local X=1');
        expect(errors.join(' ')).toMatch(/can only be used in a function/);
        expect(exitCode).toBeGreaterThan(0);
    });
});

describe('getopts', () => {
    let shell;
    beforeEach(async () => { shell = await createShell(); });

    const vars = (...names) => Object.fromEntries(names.map(n => [n, shell.context.getVar(n)]));
    const step = async cmd => {
        const res = await run(shell, cmd);
        return {...res, ...vars('opt', 'OPTARG', 'OPTIND')};
    };

    it('returns each option in turn and then reports the end', async () => {
        await shell.onCommand('set -- -a -b');
        const first = await step('getopts ab opt');
        expect(first).toMatchObject({exitCode: 0, opt: 'a', OPTIND: '2'});
        const second = await step('getopts ab opt');
        expect(second).toMatchObject({exitCode: 0, opt: 'b', OPTIND: '3'});
        const end = await step('getopts ab opt');
        expect(end).toMatchObject({exitCode: 1, opt: '?', OPTIND: '3'});
    });

    it('options without an argument leave OPTARG unset', async () => {
        shell.context.setVar('OPTARG', 'stale');
        await shell.onCommand('set -- -a');
        const res = await step('getopts a opt');
        expect(res.OPTARG).toBe('');
        expect('OPTARG' in shell.context.vars).toBe(false);
    });

    it('reads an option argument from the next word', async () => {
        await shell.onCommand('set -- -f file.txt rest');
        expect(await step('getopts f: opt')).toMatchObject({exitCode: 0, opt: 'f', OPTARG: 'file.txt', OPTIND: '3'});
        expect(await step('getopts f: opt')).toMatchObject({exitCode: 1, OPTIND: '3'});
    });

    it('reads an option argument attached to the option', async () => {
        await shell.onCommand('set -- -ffile.txt');
        expect(await step('getopts f: opt')).toMatchObject({exitCode: 0, opt: 'f', OPTARG: 'file.txt', OPTIND: '2'});
    });

    it('walks a cluster of options one at a time', async () => {
        await shell.onCommand('set -- -abc rest');
        expect(await step('getopts abc opt')).toMatchObject({opt: 'a', OPTIND: '1'});
        expect(await step('getopts abc opt')).toMatchObject({opt: 'b', OPTIND: '1'});
        expect(await step('getopts abc opt')).toMatchObject({opt: 'c', OPTIND: '2'});
        expect(await step('getopts abc opt')).toMatchObject({exitCode: 1, OPTIND: '2'});
    });

    it('lets the last option in a cluster take the rest of the word as its argument', async () => {
        await shell.onCommand('set -- -abvalue');
        expect(await step('getopts ab: opt')).toMatchObject({opt: 'a', OPTIND: '1'});
        expect(await step('getopts ab: opt')).toMatchObject({opt: 'b', OPTARG: 'value', OPTIND: '2'});
    });

    it('takes the next word as the argument for the last option in a cluster', async () => {
        await shell.onCommand('set -- -ab value');
        await step('getopts ab: opt');
        expect(await step('getopts ab: opt')).toMatchObject({opt: 'b', OPTARG: 'value', OPTIND: '3'});
    });

    it('reports an unknown option with a message, as ? with OPTARG unset', async () => {
        await shell.onCommand('set -- -z');
        const res = await step('getopts ab opt');
        expect(res).toMatchObject({exitCode: 0, opt: '?', OPTARG: '', OPTIND: '2'});
        expect(res.errors.join(' ')).toMatch(/illegal option -- z/);
    });

    it('in silent mode an unknown option is ? with the letter in OPTARG and no message', async () => {
        await shell.onCommand('set -- -z');
        const res = await step('getopts :ab opt');
        expect(res).toMatchObject({exitCode: 0, opt: '?', OPTARG: 'z'});
        expect(res.errors).toEqual([]);
    });

    it('reports a missing argument with a message, as ?', async () => {
        await shell.onCommand('set -- -f');
        const res = await step('getopts f: opt');
        expect(res).toMatchObject({exitCode: 0, opt: '?', OPTARG: '', OPTIND: '2'});
        expect(res.errors.join(' ')).toMatch(/option requires an argument -- f/);
    });

    it('in silent mode a missing argument is : with the letter in OPTARG and no message', async () => {
        await shell.onCommand('set -- -f');
        const res = await step('getopts :f: opt');
        expect(res).toMatchObject({exitCode: 0, opt: ':', OPTARG: 'f'});
        expect(res.errors).toEqual([]);
    });

    it('-- ends the options and is consumed', async () => {
        await shell.onCommand('set -- -a -- -b');
        await step('getopts ab opt');
        expect(await step('getopts ab opt')).toMatchObject({exitCode: 1, opt: '?', OPTIND: '3'});
    });

    it('stops at the first non-option word', async () => {
        await shell.onCommand('set -- file -a');
        expect(await step('getopts a opt')).toMatchObject({exitCode: 1, OPTIND: '1'});
    });

    it('treats a lone - as a non-option', async () => {
        await shell.onCommand('set -- - -a');
        expect(await step('getopts a opt')).toMatchObject({exitCode: 1, OPTIND: '1'});
    });

    it('parses the given words instead of the positional parameters', async () => {
        await shell.onCommand('set -- -z');
        expect(await step('getopts a opt -a')).toMatchObject({exitCode: 0, opt: 'a', OPTIND: '2'});
    });

    it('starts again when OPTIND is set back to 1', async () => {
        await shell.onCommand('set -- -a');
        await step('getopts a opt');
        expect((await step('getopts a opt')).exitCode).toBe(1);
        await shell.onCommand('OPTIND=1');
        expect(await step('getopts a opt')).toMatchObject({exitCode: 0, opt: 'a', OPTIND: '2'});
    });

    it('starts with OPTIND at 1', async () => {
        expect(shell.context.getVar('OPTIND')).toBe('1');
    });

    it('ends cleanly with no arguments at all', async () => {
        expect(await step('getopts a opt')).toMatchObject({exitCode: 1, opt: '?', OPTIND: '1'});
    });

    it('needs an optstring and a name', async () => {
        const res = await run(shell, 'getopts a');
        expect(res.exitCode).toBe(2);
        expect(res.errors.join(' ')).toMatch(/usage: getopts/);
        expect((await run(shell, 'getopts')).exitCode).toBe(2);
    });

    it('rejects an invalid variable name', async () => {
        const res = await run(shell, 'getopts a 1bad');
        expect(res.exitCode).toBe(1);
        expect(res.errors.join(' ')).toMatch(/not a valid identifier/);
    });

    it('does not treat a colon option letter as valid', async () => {
        await shell.onCommand('set -- -:');
        const res = await step('getopts ab opt');
        expect(res.opt).toBe('?');
    });
});
