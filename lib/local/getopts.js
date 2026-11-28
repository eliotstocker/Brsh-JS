'use strict';

const LocalCommand = require('./LocalCommand');

//getopts optstring name [arg ...]
//OPTIND is the visible position. the offset inside a cluster like -abc is kept on the context
class Getopts extends LocalCommand {
    static get name() { return 'getopts'; }

    run() {
        const [optstring, name, ...explicit] = this.arguments;
        if(optstring === undefined || name === undefined) {
            return this._fail('usage: getopts optstring name [arg ...]', 2);
        }
        if(!/^[A-Za-z_]\w*$/.test(name)) {
            return this._fail(`'${name}': not a valid identifier`, 1);
        }

        const {context} = this;
        const silent = optstring.startsWith(':');
        const spec = silent ? optstring.slice(1) : optstring;
        const count = parseInt(context.getVar('#'), 10) || 0;
        const args = explicit.length > 0
            ? explicit
            : Array.from({length: count}, (_, i) => context.getVar(String(i + 1)));

        const optind = parseInt(context.getVar('OPTIND'), 10) || 1;
        //someone setting OPTIND themselves (usually back to 1) starts a fresh parse
        const state = context.getoptsState && context.getoptsState.optind === optind
            ? context.getoptsState
            : {optind, pos: 0};

        const finish = (nextOptind, nextPos) => {
            context.setVar('OPTIND', String(nextOptind));
            context.getoptsState = {optind: nextOptind, pos: nextPos};
        };
        const done = nextOptind => {
            finish(nextOptind, 0);
            context.setVar(name, '?');
            context.unsetVar('OPTARG');
            this.exitCode = 1;
            return Promise.resolve();
        };

        const arg = args[optind - 1];
        if(arg === undefined || arg === '-' || !arg.startsWith('-')) {
            return done(optind);
        }
        if(arg === '--') {
            return done(optind + 1);
        }

        const pos = state.pos || 1;
        const ch = arg[pos];
        const at = spec.indexOf(ch);
        const known = ch !== ':' && at > -1;
        const wantsArg = known && spec[at + 1] === ':';
        const clusterEnds = pos + 1 >= arg.length;

        let nextOptind = clusterEnds ? optind + 1 : optind;
        let nextPos = clusterEnds ? 0 : pos + 1;
        const me = context.getVar('0') || 'getopts';

        if(!known) {
            context.setVar(name, '?');
            if(silent) {
                context.setVar('OPTARG', ch);
            } else {
                context.unsetVar('OPTARG');
                this.stdErr = `${me}: illegal option -- ${ch}`;
            }
        } else if(wantsArg) {
            if(!clusterEnds) {
                //-bvalue, the rest of this word is the argument
                context.setVar(name, ch);
                context.setVar('OPTARG', arg.slice(pos + 1));
                nextOptind = optind + 1;
                nextPos = 0;
            } else if(args[optind] !== undefined) {
                context.setVar(name, ch);
                context.setVar('OPTARG', args[optind]);
                nextOptind = optind + 2;
                nextPos = 0;
            } else if(silent) {
                context.setVar(name, ':');
                context.setVar('OPTARG', ch);
            } else {
                context.setVar(name, '?');
                context.unsetVar('OPTARG');
                this.stdErr = `${me}: option requires an argument -- ${ch}`;
            }
        } else {
            context.setVar(name, ch);
            context.unsetVar('OPTARG');
        }

        finish(nextOptind, nextPos);
        return Promise.resolve();
    }

    _fail(message, code) {
        this.stdErr = `getopts: ${message}`;
        this.exitCode = code;
        return Promise.resolve();
    }
}

module.exports = Getopts;
