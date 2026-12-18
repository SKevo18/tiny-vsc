import { isAbsolute } from '../../lib/paths';

export type Severity = 'error' | 'warning' | 'info' | 'hint';

/** A `problemPattern` as tasks.json and `contributes.problemPatterns` write it. */
export interface PatternSpec {
    name?: string;
    regexp: string;
    kind?: 'file' | 'location';
    file?: number;
    location?: number;
    line?: number;
    column?: number;
    endLine?: number;
    endColumn?: number;
    severity?: number;
    code?: number;
    message?: number;
    loop?: boolean;
}

type PatternRef = string | PatternSpec | PatternSpec[];
type FileLocation = 'absolute' | 'relative' | 'autoDetect' | 'search' | [string, ...unknown[]];
type BackgroundRegExp = string | { regexp: string };

/** A `problemMatcher` as tasks.json and `contributes.problemMatchers` write it. */
export interface MatcherSpec {
    name?: string;
    base?: string;
    owner?: string;
    source?: string;
    severity?: string;
    fileLocation?: FileLocation;
    pattern?: PatternRef;
    background?: { activeBegin?: boolean; beginsPattern?: BackgroundRegExp; endsPattern?: BackgroundRegExp };
    watching?: { activeBegin?: boolean; beginsPattern?: BackgroundRegExp; endsPattern?: BackgroundRegExp };
}

interface Pattern {
    regexp: RegExp;
    kind: 'file' | 'location';
    file?: number;
    location?: number;
    line?: number;
    column?: number;
    endLine?: number;
    endColumn?: number;
    severity?: number;
    code?: number;
    message?: number;
    loop: boolean;
}

export interface Matcher {
    owner: string;
    source?: string;
    severity?: Severity;
    fileLocation: { kind: 'absolute' | 'relative' | 'autoDetect'; base?: string };
    patterns: Pattern[];
    background?: { activeBegin: boolean; begins?: RegExp; ends?: RegExp };
}

export interface Problem {
    owner: string;
    source?: string;
    /** Absolute path of the file. */
    file: string;
    severity: Severity;
    message: string;
    code?: string;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
}

const patterns = new Map<string, PatternSpec | PatternSpec[]>([
    ['tsc', { regexp: String.raw`^([^\s].*)[\(:](\d+)[,:](\d+)(?:\):\s+|\s+-\s+)(error|warning|info)\s+TS(\d+)\s*:\s*(.*)$`, file: 1, line: 2, column: 3, severity: 4, code: 5, message: 6 }],
    ['msCompile', { regexp: String.raw`^(?:\s*\d+>)?(\S.*)\((\d+|\d+,\d+|\d+,\d+,\d+,\d+)\)\s*:\s+((?:fatal +)?error|warning|info)\s+(\w+\d+)\s*:\s*(.*)$`, kind: 'location', file: 1, location: 2, severity: 3, code: 4, message: 5 }],
    ['lessCompile', { regexp: String.raw`^\s*(.*) in file (.*) line no. (\d+)$`, kind: 'location', message: 1, file: 2, line: 3 }],
    ['jshint', { regexp: String.raw`^(.*):\s+line\s+(\d+),\s+col\s+(\d+),\s(.+?)(?:\s+\((\w)(\d+)\))?$`, kind: 'location', file: 1, line: 2, column: 3, message: 4, severity: 5, code: 6 }],
    [
        'jshint-stylish',
        [
            { regexp: '^(.+)$', kind: 'location', file: 1 },
            { regexp: String.raw`^\s+line\s+(\d+)\s+col\s+(\d+)\s+(.+?)(?:\s+\((\w)(\d+)\))?$`, line: 1, column: 2, message: 3, severity: 4, code: 5, loop: true },
        ],
    ],
    ['eslint-compact', { regexp: String.raw`^(.+):\sline\s(\d+),\scol\s(\d+),\s(Error|Warning|Info)\s-\s(.+)\s\((.+)\)$`, kind: 'location', file: 1, line: 2, column: 3, severity: 4, message: 5, code: 6 }],
    [
        'eslint-stylish',
        [
            { regexp: String.raw`^((?:[a-zA-Z]:)*[./\\]+.*?)$`, kind: 'location', file: 1 },
            { regexp: String.raw`^\s+(\d+):(\d+)\s+(error|warning|info)\s+(.+?)(?:\s\s+(.*))?$`, line: 1, column: 2, severity: 3, message: 4, code: 5, loop: true },
        ],
    ],
    ['go', { regexp: String.raw`^([^:]*: )?((.:)?[^:]*):(\d+)(:(\d+))?: (.*)$`, kind: 'location', file: 2, line: 4, column: 6, message: 7 }],
    ['gcc', { regexp: String.raw`^(.*?):(\d+):(\d*):?\s+(?:fatal\s+)?(warning|error):\s+(.*)$`, kind: 'location', file: 1, line: 2, column: 3, severity: 4, message: 5 }],
]);

const TSC_BEGINS = String.raw`^\s*(?:message TS6032:|\[?\D*.{1,2}[:.].{1,2}[:.].{1,2}\D*(\u251C\D*\d{1,2}\D+\u2524)?(?:\]| -)) (Starting compilation in watch mode|File change detected\. Starting incremental compilation)\.\.\.`;
const TSC_ENDS = String.raw`^\s*(?:message TS6042:|\[?\D*.{1,2}[:.].{1,2}[:.].{1,2}\D*(\u251C\D*\d{1,2}\D+\u2524)?(?:\]| -)) (?:Compilation complete\.|Found \d+ errors?\.) Watching for file changes\.`;

const matchers = new Map<string, MatcherSpec>([
    ['tsc', { owner: 'typescript', source: 'ts', fileLocation: ['relative', '${cwd}'], pattern: '$tsc' }],
    ['tsc-watch', { owner: 'typescript', source: 'ts', fileLocation: ['relative', '${cwd}'], pattern: '$tsc', background: { activeBegin: true, beginsPattern: TSC_BEGINS, endsPattern: TSC_ENDS } }],
    ['msCompile', { owner: 'msCompile', source: 'cpp', fileLocation: 'absolute', pattern: '$msCompile' }],
    ['lessc', { owner: 'lessc', source: 'less', fileLocation: 'absolute', pattern: '$lessCompile' }],
    ['jshint', { owner: 'jshint', source: 'jshint', fileLocation: 'absolute', pattern: '$jshint' }],
    ['jshint-stylish', { owner: 'jshint', source: 'jshint', fileLocation: 'absolute', pattern: '$jshint-stylish' }],
    ['eslint-compact', { owner: 'eslint', source: 'eslint', fileLocation: ['relative', '${workspaceFolder}'], pattern: '$eslint-compact' }],
    ['eslint-stylish', { owner: 'eslint', source: 'eslint', fileLocation: 'absolute', pattern: '$eslint-stylish' }],
    ['go', { owner: 'go', source: 'go', fileLocation: ['relative', '${workspaceFolder}'], pattern: '$go' }],
    ['gcc', { owner: 'cpp', source: 'gcc', fileLocation: ['autoDetect', '${workspaceFolder}'], pattern: '$gcc' }],
]);

/** Adds a named pattern from an extension. Returns the function that removes it. */
export function registerNamedPattern(name: string, spec: PatternSpec | PatternSpec[]): () => void {
    patterns.set(name, spec);
    return () => patterns.delete(name);
}

/** Adds a named matcher from an extension. Returns the function that removes it. */
export function registerNamedMatcher(name: string, spec: MatcherSpec): () => void {
    matchers.set(name, spec);
    return () => matchers.delete(name);
}

const toRegExp = (source: string) => new RegExp(source);

/** A single pattern without groups gets VS Code's defaults, file 1, location 2 and the message after them. */
function withDefaults(p: PatternSpec): PatternSpec {
    const location = p.location ?? (p.line === undefined ? 2 : undefined);
    return { ...p, file: p.file ?? 1, location, message: p.message ?? (location === undefined ? 5 : 4) };
}

function toPatterns(ref: PatternRef | undefined): Pattern[] {
    if (ref === undefined) return [];
    const spec = typeof ref === 'string' ? patterns.get(ref.replace(/^\$/, '')) : ref;
    if (!spec) return [];
    const list = Array.isArray(spec) ? spec : [withDefaults(spec)];
    return list.map((p, index) => ({ ...p, regexp: toRegExp(p.regexp), kind: p.kind ?? 'location', loop: p.loop === true && index === list.length - 1 }));
}

function toFileLocation(value: FileLocation | undefined): Matcher['fileLocation'] {
    if (value === undefined) return { kind: 'relative', base: '${workspaceFolder}' };
    const [kind, base] = Array.isArray(value) ? [value[0], typeof value[1] === 'string' ? value[1] : undefined] : [value, undefined];
    if (kind === 'absolute') return { kind: 'absolute' };
    return { kind: kind === 'autoDetect' ? 'autoDetect' : 'relative', base: base ?? '${workspaceFolder}' };
}

const backgroundRegExp = (value: BackgroundRegExp | undefined) => (value === undefined ? undefined : toRegExp(typeof value === 'string' ? value : value.regexp));

const SEVERITIES: readonly Severity[] = ['error', 'warning', 'info', 'hint'];

/**
 * Turns a matcher reference from tasks.json or a Task into a matcher. Strings name a built-in or contributed
 * matcher with a leading `$`. Objects may extend one through `base`. Unknown names give undefined.
 */
export function resolveMatcher(ref: string | MatcherSpec): Matcher | undefined {
    const named = (name: string) => matchers.get(name.replace(/^\$/, ''));
    const spec = typeof ref === 'string' ? named(ref) : ref.base ? { ...named(ref.base), ...ref } : ref;
    if (!spec) return undefined;
    const pattern = spec.pattern ?? (typeof ref !== 'string' && ref.base ? named(ref.base)?.pattern : undefined);
    const list = toPatterns(pattern);
    if (list.length === 0) return undefined;
    const background = spec.background ?? spec.watching;
    const severity = spec.severity?.toLowerCase();
    return {
        owner: spec.owner ?? 'external',
        source: spec.source,
        severity: SEVERITIES.find((s) => s === severity),
        fileLocation: toFileLocation(spec.fileLocation),
        patterns: list,
        background: background && { activeBegin: background.activeBegin === true, begins: backgroundRegExp(background.beginsPattern), ends: backgroundRegExp(background.endsPattern) },
    };
}

function toSeverity(value: string | undefined, fallback: Severity | undefined): Severity {
    const text = value?.toLowerCase() ?? '';
    if (text.includes('error') || text === 'e') return 'error';
    if (text.startsWith('warn') || text === 'w') return 'warning';
    if (text.startsWith('info') || text === 'i') return 'info';
    if (text.startsWith('hint') || text === 'h') return 'hint';
    return fallback ?? 'error';
}

function joinPath(base: string, path: string): string {
    const parts = `${base.replace(/[\\/]+$/, '')}/${path.replace(/^\.[\\/]/, '')}`.split('/');
    const out: string[] = [];
    for (const part of parts) {
        if (part === '..' && out.length > 1) out.pop();
        else if (part !== '.') out.push(part);
    }
    return out.join('/');
}

type Fields = Partial<Record<'file' | 'line' | 'column' | 'endLine' | 'endColumn' | 'severity' | 'code' | 'message', string>>;

function readFields(pattern: Pattern, match: RegExpExecArray, into: Fields): void {
    const group = (index: number | undefined) => (index === undefined ? undefined : match[index]);
    for (const key of ['file', 'line', 'column', 'endLine', 'endColumn', 'severity', 'code', 'message'] as const) {
        const value = group(pattern[key]);
        if (value !== undefined && value !== '') into[key] = value;
    }
    const location = group(pattern.location)?.split(',');
    if (location) {
        into.line = location[0];
        if (location.length >= 2) into.column = location[1];
        if (location.length === 4) [into.endLine, into.endColumn] = [location[2], location[3]];
        else if (location.length === 3) into.endColumn = location[2];
    }
    if (pattern.kind === 'file' && into.line === undefined) into.line = '1';
}

/**
 * Reads task output line by line and reports the problems one matcher finds. Multi-line patterns match
 * consecutive lines, and a `loop` on the last one reports every following line it matches.
 */
export class ProblemCollector {
    readonly matcher: Matcher;
    readonly #resolve: (base: string) => string;
    readonly #report: (problem: Problem) => void;
    #index = 0;
    #fields: Fields = {};
    #looping = false;

    /** `resolve` fills `${workspaceFolder}` and the other variables in a `fileLocation` base. */
    constructor(matcher: Matcher, resolve: (base: string) => string, report: (problem: Problem) => void) {
        this.matcher = matcher;
        this.#resolve = resolve;
        this.#report = report;
    }

    #reset() {
        this.#index = 0;
        this.#fields = {};
        this.#looping = false;
    }

    #emit(fields: Fields) {
        if (!fields.file || (!fields.message && this.matcher.patterns.every((p) => p.message === undefined))) return;
        const { kind, base } = this.matcher.fileLocation;
        const name = fields.file.trim();
        const file = kind === 'absolute' || isAbsolute(name) ? name : joinPath(this.#resolve(base ?? '${workspaceFolder}'), name);
        const line = Number(fields.line ?? 1) || 1;
        const column = Number(fields.column ?? 1) || 1;
        this.#report({
            owner: this.matcher.owner,
            source: this.matcher.source,
            file,
            severity: toSeverity(fields.severity, this.matcher.severity),
            message: fields.message ?? '',
            code: fields.code,
            line,
            column,
            endLine: Number(fields.endLine ?? line) || line,
            endColumn: Number(fields.endColumn ?? (fields.column ? column : 1 << 30)) || column,
        });
    }

    /** Feeds one line of output, without its line break or terminal escape sequences. */
    line(text: string): void {
        const list = this.matcher.patterns;
        const last = list.at(-1) as Pattern;
        if (this.#looping) {
            const match = last.regexp.exec(text);
            if (match) {
                const fields = { ...this.#fields };
                readFields(last, match, fields);
                this.#emit(fields);
                return;
            }
            this.#reset();
        }
        const pattern = list[this.#index];
        const match = pattern.regexp.exec(text);
        if (!match) {
            if (this.#index > 0) {
                this.#reset();
                this.line(text);
            }
            return;
        }
        const before = { ...this.#fields };
        readFields(pattern, match, this.#fields);
        if (pattern !== last) {
            this.#index++;
            return;
        }
        this.#emit(this.#fields);
        if (pattern.loop) {
            this.#looping = true;
            this.#fields = before;
        } else {
            this.#reset();
        }
    }
}

const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]|\x1b[=>]/g;

/** Splits terminal output into lines without escape sequences. Keeps an incomplete last line for the next chunk. */
export class LineSplitter {
    #rest = '';

    push(chunk: string, onLine: (line: string) => void): void {
        const text = this.#rest + chunk;
        const lines = text.split(/\r?\n/);
        this.#rest = lines.pop() ?? '';
        for (const line of lines) onLine(line.replaceAll(ESCAPES, '').replace(/^.*\r(?!$)/, '').replace(/\r$/, ''));
    }

    flush(onLine: (line: string) => void): void {
        if (this.#rest) onLine(this.#rest.replaceAll(ESCAPES, ''));
        this.#rest = '';
    }
}
