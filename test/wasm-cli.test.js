import { describe, it, expect } from 'vitest';
import Shell from '../index.js';
import { run } from './helpers.js';

// Minimal valid WASM binary that exports _start and exits with 0:
const MINIMAL_WASM_BYTES = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d,
    0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x0a, 0x01, 0x06, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x00, 0x00,
    0x0a, 0x04, 0x01, 0x02, 0x00, 0x0b
]);

describe('Running .wasm files directly as CLI tools in base shell', () => {
    it('refuses to execute a .wasm file without execute permissions (permission denied)', async () => {
        const shell = new Shell({
            filesystem: {
                home: {
                    'mytool.wasm': MINIMAL_WASM_BYTES
                }
            },
            cwd: '/home'
        });

        // Default mode is 0o644 -> not executable
        const res = await run(shell, './mytool.wasm');
        expect(res.exitCode).toBe(1);
        expect(res.errors.join('')).toContain('permission denied');
    });

    it('executes a .wasm file via ./mytool.wasm after chmod +x', async () => {
        const shell = new Shell({
            filesystem: {
                home: {
                    'mytool.wasm': MINIMAL_WASM_BYTES
                }
            },
            cwd: '/home'
        });

        await run(shell, 'chmod +x mytool.wasm');
        const res = await run(shell, './mytool.wasm');
        expect(res.exitCode).toBe(0);
    });

    it('refuses to run a file in cwd by bare name without path (standard PATH behavior)', async () => {
        const shell = new Shell({
            filesystem: {
                home: {
                    'mytool.wasm': MINIMAL_WASM_BYTES
                }
            },
            permissions: {
                '/home/mytool.wasm': 0o755
            },
            cwd: '/home'
        });

        const res = await run(shell, 'mytool.wasm');
        expect(res.exitCode).toBe(1);
        expect(res.errors.join('')).toContain('Command not found');
    });

    it('executes an executable .wasm file placed in /bin by bare name without .wasm extension', async () => {
        const shell = new Shell({
            filesystem: {
                bin: {
                    'cowsay.wasm': MINIMAL_WASM_BYTES
                }
            },
            permissions: {
                '/bin/cowsay.wasm': 0o755
            }
        });

        const res = await run(shell, 'cowsay');
        expect(res.exitCode).toBe(0);
    });

    it('supports --help and --version automatically on raw .wasm binaries', async () => {
        const shell = new Shell({
            filesystem: {
                home: {
                    'mytool.wasm': MINIMAL_WASM_BYTES
                }
            },
            permissions: {
                '/home/mytool.wasm': 0o755
            },
            cwd: '/home'
        });

        const helpRes = await run(shell, './mytool.wasm --help');
        expect(helpRes.exitCode).toBe(0);
        const helpText = helpRes.output.join('\n');
        expect(helpText).toContain('Usage: mytool.wasm');
        expect(helpText).toContain('-h, --help');
        expect(helpText).toContain('-V, --version');
        expect(helpText).toContain('WASM Exports: _start');

        const verRes = await run(shell, './mytool.wasm --version');
        expect(verRes.exitCode).toBe(0);
        expect(verRes.output.join('\n')).toContain('mytool.wasm');
    });

    it('supports piping stdin into .wasm binaries and redirecting stdout to files', async () => {
        const shell = new Shell({
            filesystem: {
                bin: {
                    'mytool.wasm': MINIMAL_WASM_BYTES
                }
            },
            permissions: {
                '/bin/mytool.wasm': 0o755
            }
        });

        const pipeRes = await run(shell, 'echo "input data" | mytool');
        expect(pipeRes.exitCode).toBe(0);

        const redirRes = await run(shell, 'mytool --help > /help.txt');
        expect(redirRes.exitCode).toBe(0);
        expect(shell.context.fs.exists('/help.txt')).toBe(true);
        expect(shell.context.fs.getFileByPath('/help.txt')).toContain('Usage: mytool.wasm');
    });

    it('supports WASI fd_fdstat_set_flags, fd_fdstat_get, and non-blocking fd_read (ERRNO_AGAIN)', async () => {
        const NONBLOCK_WASM_BYTES = Buffer.from(
            'AGFzbQEAAAABFgRgAn9/AX9gAX8AYAR/f39/AX9gAAACmQEEFndhc2lfc25hcHNob3RfcHJldmlldzETZmRfZmRzdGF0X3NldF9mbGFncwAAFndhc2lfc25hcHNob3RfcHJldmlldzEJcHJvY19leGl0AAEWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQ1mZF9mZHN0YXRfZ2V0AAAWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQdmZF9yZWFkAAIDAgEDBQMBAAIGCAF/AUGQigQLBxMCBm1lbW9yeQIABl9zdGFydAAECt4BAdsBAQF/I4CAgIAAQRBrIgAkgICAgAACQEEAQQQQgICAgABFDQBBChCBgICAAAsCQEEAQZCIgIAAEIKAgIAARQ0AQQsQgYCAgAALAkBBAC8BkoiAgABBBEYNAEEMEIGAgIAACyAAQQApA4CIgIAANwMIIABBADYCBAJAQQAgAEEIakEBIABBBGoQg4CAgABBBkYNAEENEIGAgIAACwJAQQJBBBCAgICAAEUNAEEOEIGAgIAAC0ECIABBCGpBASAAQQRqEIOAgIAAGkEAEIGAgIAAIABBEGokgICAgAALCw8BAEGACAsIMAQAABAAAAAAaARuYW1lAUEFABNmZF9mZHN0YXRfc2V0X2ZsYWdzAQlwcm9jX2V4aXQCDWZkX2Zkc3RhdF9nZXQDB2ZkX3JlYWQEBl9zdGFydAcSAQAPX19zdGFja19wb2ludGVyCQoBAAcucm9kYXRhAC0JcHJvZHVjZXJzAQxwcm9jZXNzZWQtYnkBDERlYmlhbiBjbGFuZwYxNC4wLjY=',
            'base64'
        );

        const shell = new Shell({
            filesystem: {
                bin: {
                    'nonblock.wasm': NONBLOCK_WASM_BYTES
                }
            },
            permissions: {
                '/bin/nonblock.wasm': 0o755
            }
        });

        const res = await run(shell, 'nonblock');
        expect(res.exitCode).toBe(0);
    });

    it('supports WASI poll_oneoff clock subscriptions and timers', async () => {
        const POLL_WASM_BYTES = Buffer.from(
            'AGFzbQEAAAABEANgBH9/f38Bf2ABfwBgAAACSQIWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQtwb2xsX29uZW9mZgAAFndhc2lfc25hcHNob3RfcHJldmlldzEJcHJvY19leGl0AAEDAgECBQMBAAIGCAF/AUGAiAQLBxMCBm1lbW9yeQIABl9zdGFydAACCtABAc0BAQN/I4CAgIAAQeAAayIAJICAgIAAIABB2ABqIgFCADcDACAAQTBqQRBqIgJCADcDACAAQdAAakIANwMAIAFBADsBACACQQA2AgAgAEIANwM4IABCgK3iBDcDSCAAQrngADcDMCAAQShqQgA3AwAgAEEQakEQakIANwMAIABBGGpCADcDACAAQgA3AxAgAEEANgIMAkAgAEEwaiAAQRBqQQEgAEEMahCAgICAAEUNAEEUEIGAgIAAC0EAEIGAgIAAIABB4ABqJICAgIAACwA8BG5hbWUBIQMAC3BvbGxfb25lb2ZmAQlwcm9jX2V4aXQCBl9zdGFydAcSAQAPX19zdGFja19wb2ludGVyAC0JcHJvZHVjZXJzAQxwcm9jZXNzZWQtYnkBDERlYmlhbiBjbGFuZwYxNC4wLjY=',
            'base64'
        );

        const shell = new Shell({
            filesystem: {
                bin: {
                    'poll.wasm': POLL_WASM_BYTES
                }
            },
            permissions: {
                '/bin/poll.wasm': 0o755
            }
        });

        const res = await run(shell, 'poll');
        expect(res.exitCode).toBe(0);
    });

    it('supports opening /dev/null, /dev/zero, and exporting set_terminal_size for dynamic sizing', async () => {
        const DEV_WASM_BYTES = Buffer.from(
            'AGFzbQEAAAABKwdgCX9/f39/fn5/fwF/YAF/AGAEf39/fwF/YAF/AX9gAn9/AGAAAX9gAAACrAEFFndhc2lfc25hcHNob3RfcHJldmlldzEJcGF0aF9vcGVuAAAWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQlwcm9jX2V4aXQAARZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX3dyaXRlAAIWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQdmZF9yZWFkAAIWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQhmZF9jbG9zZQADAwUEBAUFBgQFAXABAQEFAwEAAgYIAX8BQbCIBAsHPQUGbWVtb3J5AgARc2V0X3Rlcm1pbmFsX3NpemUABQhnZXRfY29scwAGCGdldF9yb3dzAAcGX3N0YXJ0AAgKgwQEGABBACABNgKkiICAAEEAIAA2AqCIgIAACwsAQQAoAqCIgIAACwsAQQAoAqSIgIAAC88DAQF/I4CAgIAAQfAAayIAJICAgIAAIABB6ABqQQAvAJKIgIAAOwEAIABBACkAioiAgAA3A2ACQEEDQQAgAEHgAGpBCUEAQgBCAEEAIABB7ABqEICAgIAARQ0AQQoQgYCAgAALIABBACgAm4iAgAA2AFcgAEEAKQCUiICAADcDUCAAQQo2AkwgACAAQdAAajYCSCAAQQA2AkQCQAJAIAAoAmwgAEHIAGpBASAAQcQAahCCgICAAA0AIAAoAkRBCkYNAQtBCxCBgICAAAsgAEEgNgIcIAAgAEEgajYCGCAAQeMANgIUAkACQCAAKAJsIABBGGpBASAAQRRqEIOAgIAADQAgACgCFEUNAQtBDBCBgICAAAsgACgCbBCEgICAABogAEEIakEALwCIiICAADsBACAAQQApAICIgIAANwMAAkBBA0EAIABBCUEAQgBCAEEAIABBEGoQgICAgABFDQBBDRCBgICAAAsgAEHV1AI7ASACQAJAIAAoAhAgAEEYakEBIABBFGoQg4CAgAANACAALQAgQf8BcQ0AIAAtACFB/wFxRQ0BC0EOEIGAgIAACyAAKAIQEISAgIAAGkEAEIGAgIAAIABB8ABqJICAgIAACwsmAQBBgAgLHy9kZXYvemVybwAvZGV2L251bGwAaGVsbG8gbnVsbAAArgEEbmFtZQGGAQkAEF9fd2FzaV9wYXRoX29wZW4BEF9fd2FzaV9wcm9jX2V4aXQCD19fd2FzaV9mZF93cml0ZQMOX193YXNpX2ZkX3JlYWQED19fd2FzaV9mZF9jbG9zZQURc2V0X3Rlcm1pbmFsX3NpemUGCGdldF9jb2xzBwhnZXRfcm93cwgGX3N0YXJ0BxIBAA9fX3N0YWNrX3BvaW50ZXIJCgEABy5yb2RhdGEALQlwcm9kdWNlcnMBDHByb2Nlc3NlZC1ieQEMRGViaWFuIGNsYW5nBjE0LjAuNg==',
            'base64'
        );

        const shell = new Shell({
            filesystem: {
                bin: {
                    'devtool.wasm': DEV_WASM_BYTES
                }
            },
            permissions: {
                '/bin/devtool.wasm': 0o755
            }
        });

        const res = await run(shell, 'devtool');
        expect(res.exitCode).toBe(0);
    });

    it('passes live stdout COLUMNS and LINES to WASI environ_get over stale context vars', async () => {
        // WASI binary that reads environ_sizes_get + environ_get and writes the environment block to stdout
        const ENV_DUMP_WASM_BYTES = Buffer.from(
            'AGFzbQEAAAABEgNgAn9/AX9gBH9/f38Bf2AAAAJzAxZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxEWVudmlyb25fc2l6ZXNfZ2V0AAAWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQtlbnZpcm9uX2dldAAAFndhc2lfc25hcHNob3RfcHJldmlldzEIZmRfd3JpdGUAAQMCAQIFAwEAAQcTAgZtZW1vcnkCAAZfc3RhcnQAAwowAS4AQQBBBBAAGkEQQYAEEAEaQQhBgAQ2AgBBDEEEKAIANgIAQQFBCEEBQQAQAhoL',
            'base64'
        );

        const shell = new Shell({
            filesystem: {
                bin: { 'envdump.wasm': ENV_DUMP_WASM_BYTES }
            },
            permissions: {
                '/bin/envdump.wasm': 0o755
            }
        });

        // Simulate stale 80x24 context vars while live stream dimensions are 132x42
        shell.context.setVar('COLUMNS', '80');
        shell.context.setVar('LINES', '24');
        shell.stdout.columns = 132;
        shell.stdout.rows = 42;
        shell.stdin.columns = 132;
        shell.stdin.rows = 42;

        const res = await run(shell, 'envdump');
        expect(res.exitCode).toBe(0);
        const rawEnv = res.output.join('\n').replace(/\0/g, '\n');
        expect(rawEnv).toContain('COLUMNS=132');
        expect(rawEnv).toContain('LINES=42');
        expect(rawEnv).not.toContain('COLUMNS=80');
        expect(rawEnv).not.toContain('LINES=24');
    });

    it('delivers stdin via hasCustomStdinListener and distinguishes poll_oneoff timeout from FD_READ', async () => {
        // Asyncify WASI binary polling FD_READ (type=1) + CLOCK 35ms (type=0) and printing "<nevents>:<event0.type>\n"
        const ASYNC_POLL_WASM_BYTES = Buffer.from(
            'AGFzbQEAAAABFARgBH9/f38Bf2ABfwBgAABgAAF/AkgCFndhc2lfc25hcHNob3RfcHJldmlldzELcG9sbF9vbmVvZmYAABZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCGZkX3dyaXRlAAADBwYBAgECAwIFAwEAAgYGAX8BQQALB4YBBwZtZW1vcnkCABVhc3luY2lmeV9zdGFydF91bndpbmQAAhRhc3luY2lmeV9zdG9wX3Vud2luZAADFWFzeW5jaWZ5X3N0YXJ0X3Jld2luZAAEFGFzeW5jaWZ5X3N0b3BfcmV3aW5kAAUSYXN5bmNpZnlfZ2V0X3N0YXRlAAYGX3N0YXJ0AAcK1AEGBgBBASQACwYAQQAkAAsGAEECJAALBgBBACQACwQAIwALsAEAQcAAQgs3AwBByABBAToAAEHQAEEANgIAQfAAQhY3AwBB+ABBADoAAEGAAUEBNgIAQYgBQsCd2BA3AwBBmAFBADsBAEHKAUEJOgAAQcAAQcABQQJBmAIQABojAEEBRgRADwtBrAJBMEGYAigCAGo6AABBrQJBOjoAAEGuAkEwQcoBLQAAajoAAEGvAkEKOgAAQcACQawCNgIAQcQCQQQ2AgBBAUHAAkEBQcgCEAEaCw==',
            'base64'
        );

        const shell = new Shell({
            filesystem: {
                bin: { 'asyncpoll.wasm': ASYNC_POLL_WASM_BYTES }
            },
            permissions: {
                '/bin/asyncpoll.wasm': 0o755
            }
        });

        // 1. No input sent -> clock timeout fires ONLY clock event ("1:0"), NOT false FD_READ
        const rawOut1 = [];
        const onRaw1 = (chunk) => rawOut1.push(String(chunk));
        shell.stdout.on('data', onRaw1);
        const timeoutRes = await run(shell, 'asyncpoll');
        shell.stdout.off('data', onRaw1);
        expect(timeoutRes.exitCode).toBe(0);
        const text1 = rawOut1.join('') + timeoutRes.output.join('');
        expect(text1).toContain('1:0');
        expect(text1).not.toContain('1:1');

        // 2. Input written while WASM is polling -> delivered via hasCustomStdinListener, wakes FD_READ ("1:1")
        const rawOut2 = [];
        const onRaw2 = (chunk) => rawOut2.push(String(chunk));
        shell.stdout.on('data', onRaw2);
        const cmdPromise = shell.onCommand('asyncpoll');
        await new Promise(r => setTimeout(r, 10));
        shell.write('k');
        await cmdPromise;
        shell.stdout.off('data', onRaw2);
        expect(shell.lastCode).toBe(0);
        const text2 = rawOut2.join('');
        expect(text2).toContain('1:1');
        expect(text2).not.toContain('1:0');
    });
});

function uleb(n) {
    const out = [];
    do {
        let b = n & 0x7f;
        n >>>= 7;
        if (n !== 0) b |= 0x80;
        out.push(b);
    } while (n !== 0);
    return out;
}

function sleb(n) {
    const out = [];
    let v = BigInt(n);
    while (true) {
        let b = Number(v & 0x7fn);
        v >>= 7n;
        const done = (v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0);
        if (!done) b |= 0x80;
        out.push(b);
        if (done) break;
    }
    return out;
}

function wasmStr(s) {
    const b = new TextEncoder().encode(s);
    return [...uleb(b.length), ...b];
}

function wasmSec(id, body) {
    return [id, ...uleb(body.length), ...body];
}

function buildWasiTestModule({ types, imports, locals = [], code, data = [] }) {
    const startTypeIdx = types.length;
    const allTypes = [...types, [[], []]];
    const typeBody = [
        ...uleb(allTypes.length),
        ...allTypes.flatMap(([params, res]) => [0x60, ...uleb(params.length), ...params, ...uleb(res.length), ...res])
    ];
    const impBody = [
        ...uleb(imports.length),
        ...imports.flatMap(([mod, name, typeIdx]) => [...wasmStr(mod), ...wasmStr(name), 0x00, ...uleb(typeIdx)])
    ];
    const funcBody = [...uleb(1), ...uleb(startTypeIdx)];
    const memBody = [...uleb(1), 0x00, 0x01];
    const expBody = [
        ...uleb(2),
        ...wasmStr('memory'), 0x02, 0x00,
        ...wasmStr('_start'), 0x00, ...uleb(imports.length)
    ];
    const localDecls = locals.length
        ? [...uleb(locals.length), ...locals.flatMap(([cnt, t]) => [...uleb(cnt), t])]
        : [0x00];
    const fnBytes = [...localDecls, ...code, 0x0b];
    const codeBody = [...uleb(1), ...uleb(fnBytes.length), ...fnBytes];
    const dataBody = data.length
        ? [...uleb(data.length), ...data.flatMap(([off, bytes]) => [0x00, 0x41, ...sleb(off), 0x0b, ...uleb(bytes.length), ...bytes])]
        : null;

    return new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
        ...wasmSec(1, typeBody),
        ...wasmSec(2, impBody),
        ...wasmSec(3, funcBody),
        ...wasmSec(5, memBody),
        ...wasmSec(7, expBody),
        ...wasmSec(10, codeBody),
        ...(dataBody ? wasmSec(11, dataBody) : [])
    ]);
}

describe('WASI syscalls (fd_filestat_set_size, fd_readdir, path_symlink, default HOME)', () => {
    const I32 = 0x7f;
    const I64 = 0x7e;

    it('truncates files cleanly with fd_filestat_set_size without leaving trailing bytes', async () => {
        const truncWasm = buildWasiTestModule({
            types: [
                [[I32, I32, I32, I32, I32, I64, I64, I32, I32], [I32]], // path_open
                [[I32, I64], [I32]], // fd_filestat_set_size
                [[I32], [I32]] // fd_close
            ],
            imports: [
                ['wasi_snapshot_preview1', 'path_open', 0],
                ['wasi_snapshot_preview1', 'fd_filestat_set_size', 1],
                ['wasi_snapshot_preview1', 'fd_close', 2]
            ],
            code: [
                0x41, 4, 0x41, 1, 0x41, 0, 0x41, 8, 0x41, 0, 0x42, 0, 0x42, 0, 0x41, 0, 0x41, ...sleb(64), 0x10, 0, 0x1a,
                0x41, ...sleb(64), 0x28, 0x02, 0x00, 0x42, 5, 0x10, 1, 0x1a,
                0x41, ...sleb(64), 0x28, 0x02, 0x00, 0x10, 2, 0x1a
            ],
            data: [[0, [...new TextEncoder().encode('data.txt')]]]
        });

        const shell = new Shell({
            filesystem: {
                home: {
                    'data.txt': 'Hello, World!',
                    'trunc.wasm': truncWasm
                }
            },
            permissions: { '/home/trunc.wasm': 0o755 },
            cwd: '/home'
        });
        await shell.ready;

        const res = await run(shell, './trunc.wasm');
        expect(res.exitCode).toBe(0);
        expect(shell.context.fs.getFileByPath('/home/data.txt')).toBe('Hello');
    });

    it('reads directory entries via fd_readdir including ., .., and files without memory out-of-bounds', async () => {
        const readdirWasm = buildWasiTestModule({
            types: [
                [[I32, I32, I32, I64, I32], [I32]], // fd_readdir
                [[I32, I32, I32, I32], [I32]] // fd_write
            ],
            imports: [
                ['wasi_snapshot_preview1', 'fd_readdir', 0],
                ['wasi_snapshot_preview1', 'fd_write', 1]
            ],
            locals: [[3, I32]], // 0: pos, 1: end, 2: namlen
            code: [
                // Read with a small 28-byte buffer at cookie=0 to verify partial record fills buf_len without OOB
                0x41, 4, 0x41, ...sleb(1024), 0x41, 28, 0x42, 0, 0x41, 20, 0x10, 0, 0x1a,
                // Read full directory into [256..768] from cookie=0
                0x41, 4, 0x41, ...sleb(256), 0x41, ...sleb(512), 0x42, 0, 0x41, 16, 0x10, 0, 0x1a,
                0x41, ...sleb(256), 0x21, 0,
                0x41, ...sleb(256), 0x41, 16, 0x28, 0x02, 0x00, 0x6a, 0x21, 1,
                0x02, 0x40, 0x03, 0x40,
                    0x20, 0, 0x41, 24, 0x6a, 0x20, 1, 0x4b, 0x0d, 1,
                    0x20, 0, 0x28, 0x02, 16, 0x21, 2,
                    0x20, 0, 0x41, 24, 0x6a, 0x20, 2, 0x6a, 0x20, 1, 0x4b, 0x0d, 1,
                    0x41, 0, 0x20, 0, 0x41, 24, 0x6a, 0x36, 0x02, 0,
                    0x41, 4, 0x20, 2, 0x36, 0x02, 0,
                    0x41, 8, 0x41, 32, 0x36, 0x02, 0,
                    0x41, 12, 0x41, 1, 0x36, 0x02, 0,
                    0x41, 1, 0x41, 0, 0x41, 2, 0x41, 24, 0x10, 1, 0x1a,
                    0x20, 0, 0x41, 24, 0x6a, 0x20, 2, 0x6a, 0x21, 0,
                    0x0c, 0,
                0x0b, 0x0b
            ],
            data: [[32, [0x0a]]]
        });

        const shell = new Shell({
            filesystem: {
                home: {
                    'alpha.txt': 'a',
                    'beta.txt': 'b',
                    'readdir.wasm': readdirWasm
                }
            },
            permissions: { '/home/readdir.wasm': 0o755 },
            cwd: '/home'
        });
        await shell.ready;

        const res = await run(shell, './readdir.wasm');
        expect(res.exitCode).toBe(0);
        expect(res.errors).toEqual([]);
        expect(res.output).toEqual(['.', '..', 'alpha.txt', 'beta.txt', 'readdir.wasm']);
    });

    it('creates symlinks with path_symlink and returns ERRNO_EXIST when destination exists', async () => {
        const symlinkWasm = buildWasiTestModule({
            types: [
                [[I32, I32, I32, I32, I32], [I32]], // path_symlink
                [[I32, I32, I32, I32], [I32]] // fd_write
            ],
            imports: [
                ['wasi_snapshot_preview1', 'path_symlink', 0],
                ['wasi_snapshot_preview1', 'fd_write', 1]
            ],
            code: [
                // 1st path_symlink('/home/target.txt', cwd=4, 'link.txt') -> errno 0 ('0')
                0x41, ...sleb(64),
                0x41, 0, 0x41, 16, 0x41, 4, 0x41, 16, 0x41, 8, 0x10, 0,
                0x41, 48, 0x6a, 0x3a, 0x00, 0x00,
                // 2nd path_symlink to existing 'link.txt' -> ERRNO_EXIST (20 -> 'A' + 20 = 'U')
                0x41, ...sleb(65),
                0x41, 0, 0x41, 16, 0x41, 4, 0x41, 16, 0x41, 8, 0x10, 0,
                0x41, ...sleb(65), 0x6a, 0x3a, 0x00, 0x00,
                // newline at addr 66
                0x41, ...sleb(66), 0x41, 10, 0x3a, 0x00, 0x00,
                // iovec at 80: { ptr: 64, len: 3 }
                0x41, ...sleb(80), 0x41, ...sleb(64), 0x36, 0x02, 0x00,
                0x41, ...sleb(84), 0x41, 3, 0x36, 0x02, 0x00,
                0x41, 1, 0x41, ...sleb(80), 0x41, 1, 0x41, ...sleb(96), 0x10, 1, 0x1a
            ],
            data: [
                [0, [...new TextEncoder().encode('/home/target.txt')]],
                [16, [...new TextEncoder().encode('link.txt')]]
            ]
        });

        const shell = new Shell({
            filesystem: {
                home: {
                    'target.txt': 'linked content',
                    'mklink.wasm': symlinkWasm
                }
            },
            permissions: { '/home/mklink.wasm': 0o755 },
            cwd: '/home'
        });
        await shell.ready;

        const res = await run(shell, './mklink.wasm');
        expect(res.exitCode).toBe(0);
        expect(res.output).toEqual(['0U']);
        expect(shell.context.fs.isSymlink('/home/link.txt')).toBe(true);
        expect(shell.context.fs.readSymlink('/home/link.txt')).toBe('/home/target.txt');
        expect(shell.context.fs.getFileByPath('/home/link.txt')).toBe('linked content');
    });

    it('injects default HOME environment variable and respects explicit HOME override', async () => {
        const envWasm = buildWasiTestModule({
            types: [
                [[I32, I32], [I32]], // environ_sizes_get, environ_get
                [[I32, I32, I32, I32], [I32]] // fd_write
            ],
            imports: [
                ['wasi_snapshot_preview1', 'environ_sizes_get', 0],
                ['wasi_snapshot_preview1', 'environ_get', 0],
                ['wasi_snapshot_preview1', 'fd_write', 1]
            ],
            code: [
                0x41, 0, 0x41, 4, 0x10, 0, 0x1a,
                0x41, ...sleb(64), 0x41, ...sleb(512), 0x10, 1, 0x1a,
                0x41, 16, 0x41, ...sleb(512), 0x36, 0x02, 0,
                0x41, 20, 0x41, 4, 0x28, 0x02, 0, 0x36, 0x02, 0,
                0x41, 1, 0x41, 16, 0x41, 1, 0x41, 24, 0x10, 2, 0x1a
            ]
        });

        const shellHome = new Shell({
            filesystem: { home: { 'env.wasm': envWasm } },
            permissions: { '/home/env.wasm': 0o755 },
            cwd: '/home'
        });
        await shellHome.ready;

        const defaultRes = await run(shellHome, './env.wasm');
        expect(defaultRes.exitCode).toBe(0);
        expect(defaultRes.output.join('\n')).toContain('HOME=/home');

        await run(shellHome, 'export HOME=/custom/user');
        const overrideRes = await run(shellHome, './env.wasm');
        expect(overrideRes.exitCode).toBe(0);
        expect(overrideRes.output.join('\n')).toContain('HOME=/custom/user');

        const shellRoot = new Shell({
            filesystem: { root: { 'env.wasm': envWasm }, home: {} },
            permissions: { '/root/env.wasm': 0o755 },
            cwd: '/root'
        });
        await shellRoot.ready;

        const rootRes = await run(shellRoot, './env.wasm');
        expect(rootRes.exitCode).toBe(0);
        expect(rootRes.output.join('\n')).toContain('HOME=/root');
    });

    it('forwards runtime interactive promotion to Shell when a WASI binary emits alt-screen sequences', async () => {
        const msg = '\x1b[?1049hHI\x1b[?1049l';
        const msgBytes = [...new TextEncoder().encode(msg)];
        const tuiWasm = buildWasiTestModule({
            types: [
                [[I32, I32, I32, I32], [I32]] // fd_write
            ],
            imports: [
                ['wasi_snapshot_preview1', 'fd_write', 0]
            ],
            code: [
                0x41, 16, 0x41, ...sleb(64), 0x36, 0x02, 0,
                0x41, 20, 0x41, msgBytes.length, 0x36, 0x02, 0,
                0x41, 1, 0x41, 16, 0x41, 1, 0x41, 24, 0x10, 0, 0x1a
            ],
            data: [[64, msgBytes]]
        });

        const shell = new Shell({
            filesystem: { bin: { 'tui.wasm': tuiWasm } },
            permissions: { '/bin/tui.wasm': 0o755 }
        });
        await shell.ready;

        let interactiveCount = 0;
        const onInteractive = () => { interactiveCount++; };
        shell.on('interactive', onInteractive);

        const rawChunks = [];
        const onRaw = (chunk) => rawChunks.push(String(chunk));
        shell.stdout.on('data', onRaw);

        const res = await run(shell, 'tui');
        shell.stdout.off('data', onRaw);
        shell.removeListener('interactive', onInteractive);

        expect(res.exitCode).toBe(0);
        expect(interactiveCount).toBe(1);
        expect(rawChunks.join('')).toContain('\x1b[?1049hHI\x1b[?1049l');
        // Should not emit duplicate enterAltScreen sequence when promoted on \x1b[?1049h
        expect(rawChunks.join('').match(/\x1b\[\?1049h/g)).toHaveLength(1);
    });
});



