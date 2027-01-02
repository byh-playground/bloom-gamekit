import { parse } from 'acorn';
import process from 'node:process';
import console from 'node:console';
import { readFileSync, readdirSync, realpathSync, statSync, existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx'];
const SDK_AUTHORITY = new Set([
    'simulation-host',
    'simulation-host-worker',
    'rollback',
    'multiplayer',
    'region-sync',
    'transport',
    'game-server',
    'game-server-cloudflare',
]);
const MODES = new Set(['local', 'online']);
const RULES = new Set([
    'authority-import',
    'authority-render',
    'worker-access',
    'raw-message',
    'dynamic-import',
    'raw-render',
    'unlisted-render',
]);
const MODULE = '<module>';

class Contract {
    static require(condition, message) {
        if (!condition) {
            throw new Error(message);
        }
    }
    static text(value) {
        return typeof value === 'string' && value.trim().length > 0;
    }
    static keys(value, required, optional = []) {
        return (
            value &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            required.every((key) => Object.hasOwn(value, key)) &&
            Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
        );
    }
    static path(value, directory = false) {
        Contract.require(
            Contract.text(value) &&
                !isAbsolute(value) &&
                !value.includes('\\') &&
                value
                    .split('/')
                    .every(
                        (part, index, all) =>
                            (part && part !== '.' && part !== '..') ||
                            (directory && index === all.length - 1 && part === ''),
                    ),
            'Use explicit project-relative source paths: ' + value,
        );
        return value;
    }
    static pathList(paths, label, directory = false) {
        Contract.require(Array.isArray(paths) && paths.length > 0, label + ' must name at least one path');
        for (const PATH of paths) {
            Contract.path(PATH, directory);
        }
    }
    static verify(contract) {
        Contract.require(
            Contract.keys(contract, ['schemaVersion', 'pipelines'], ['sdkPath']) &&
                contract.schemaVersion === 1 &&
                Array.isArray(contract.pipelines) &&
                contract.pipelines.length > 0,
            'Invalid presentation contract schemaVersion/fields',
        );
        if (contract.sdkPath !== undefined) {
            Contract.path(contract.sdkPath, true);
            Contract.require(contract.sdkPath.endsWith('/'), 'sdkPath must be a directory ending in /');
        }
        const IDS = new Set();
        for (const PIPELINE of contract.pipelines) {
            Contract.require(
                Contract.keys(
                    PIPELINE,
                    ['id', 'viewPaths', 'authorityPaths', 'boundary', 'ingress', 'render'],
                    ['exceptions'],
                ) &&
                    Contract.text(PIPELINE.id) &&
                    !IDS.has(PIPELINE.id),
                'Duplicate or invalid pipeline',
            );
            IDS.add(PIPELINE.id);
            Contract.pathList(PIPELINE.viewPaths, 'viewPaths', true);
            Contract.pathList(PIPELINE.authorityPaths, 'authorityPaths', true);
            for (const VIEW of PIPELINE.viewPaths) {
                for (const AUTHORITY of PIPELINE.authorityPaths) {
                    Contract.require(
                        !Contract.includes(VIEW, AUTHORITY) && !Contract.includes(AUTHORITY, VIEW),
                        'View/authority paths overlap: ' + VIEW + ' / ' + AUTHORITY,
                    );
                }
            }
            const BOUNDARY = PIPELINE.boundary;
            Contract.require(
                Contract.keys(BOUNDARY, ['file', 'class', 'session', 'ingest', 'sample']) &&
                    Object.values(BOUNDARY).every(Contract.text),
                PIPELINE.id + ': invalid boundary',
            );
            Contract.path(BOUNDARY.file);
            Contract.require(
                Array.isArray(PIPELINE.ingress) &&
                    PIPELINE.ingress.length > 0 &&
                    Array.isArray(PIPELINE.render) &&
                    PIPELINE.render.length > 0,
                PIPELINE.id + ': ingress/render required',
            );
            const COVERED = new Set();
            for (const ENTRY of PIPELINE.ingress) {
                Contract.require(
                    Contract.keys(ENTRY, ['file', 'symbol', 'receiver', 'modes']) &&
                        [ENTRY.file, ENTRY.symbol, ENTRY.receiver].every(Contract.text) &&
                        Array.isArray(ENTRY.modes) &&
                        ENTRY.modes.length > 0 &&
                        ENTRY.modes.every((mode) => MODES.has(mode)),
                    PIPELINE.id + ': invalid ingress',
                );
                Contract.path(ENTRY.file);
                for (const MODE of ENTRY.modes) {
                    COVERED.add(MODE);
                }
            }
            Contract.require(
                [...MODES].every((mode) => COVERED.has(mode)),
                PIPELINE.id + ': declare both local and online ingress',
            );
            for (const ENTRY of PIPELINE.render) {
                Contract.require(
                    Contract.keys(ENTRY, ['file', 'symbol', 'receiver', 'sinks']) &&
                        [ENTRY.file, ENTRY.symbol, ENTRY.receiver].every(Contract.text) &&
                        Array.isArray(ENTRY.sinks) &&
                        ENTRY.sinks.length > 0,
                    PIPELINE.id + ': invalid render declaration',
                );
                Contract.path(ENTRY.file);
                Contract.require(
                    PIPELINE.ingress.some(
                        (ingress) => ingress.file === ENTRY.file && ingress.receiver === ENTRY.receiver,
                    ),
                    PIPELINE.id + ': renderer receiver must also be a declared ingress receiver: ' + ENTRY.receiver,
                );
                for (const SINK of ENTRY.sinks) {
                    Contract.require(
                        Contract.keys(SINK, ['target', 'argument'], ['returnsPose']) &&
                            (SINK.returnsPose === undefined || typeof SINK.returnsPose === 'boolean') &&
                            Contract.text(SINK.target) &&
                            Number.isSafeInteger(SINK.argument) &&
                            SINK.argument >= 0,
                        PIPELINE.id + ': invalid draw sink',
                    );
                }
            }
            Contract.require(
                PIPELINE.exceptions === undefined || Array.isArray(PIPELINE.exceptions),
                'Invalid exceptions',
            );
            const UNIQUE = new Set();
            for (const EXCEPTION of PIPELINE.exceptions ?? []) {
                Contract.require(
                    Contract.keys(EXCEPTION, ['file', 'symbol', 'rule', 'target', 'reason'], ['source']) &&
                        Object.values(EXCEPTION).every(Contract.text) &&
                        RULES.has(EXCEPTION.rule) &&
                        (EXCEPTION.rule !== 'raw-render' || (EXCEPTION.source && !EXCEPTION.source.startsWith('<'))),
                    PIPELINE.id +
                        ': exception must identify exact file, symbol, rule, target, reason (raw-render additionally source)',
                );
                Contract.path(EXCEPTION.file);
                Contract.require(
                    !Object.values(EXCEPTION).some((value) => value === '*'),
                    'Wildcard exception forbidden',
                );
                const KEY = Contract.exceptionKey(EXCEPTION);
                Contract.require(!UNIQUE.has(KEY), 'Duplicate exception: ' + KEY);
                UNIQUE.add(KEY);
            }
        }
    }
    static includes(pattern, path) {
        return pattern.endsWith('/') ? path.startsWith(pattern) : path === pattern;
    }
    static exceptionKey({ file, symbol, rule, target, source }) {
        return JSON.stringify([file, symbol, rule, target, source ?? null]);
    }
}

class Syntax {
    static key(node) {
        if (node?.type === 'Identifier') {
            return node.name;
        }
        if (node?.type === 'PrivateIdentifier') {
            return '#' + node.name;
        }
        if (node?.type === 'Literal' && typeof node.value === 'string') {
            return node.value;
        }
        return null;
    }
    static path(node) {
        if (node?.type === 'ChainExpression') {
            return Syntax.path(node.expression);
        }
        if (node?.type === 'ThisExpression') {
            return 'this';
        }
        if (node?.type === 'Super') {
            return 'super';
        }
        if (node?.type === 'MemberExpression') {
            const OBJECT = Syntax.path(node.object);
            const KEY = node.computed && node.property.type !== 'Literal' ? null : Syntax.key(node.property);
            return OBJECT && KEY ? OBJECT + '.' + KEY : null;
        }
        return Syntax.key(node);
    }
    static context(node, parent, context) {
        let { owner, className } = context;
        if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
            className = node.id?.name ?? Syntax.path(parent?.id) ?? className;
        }
        if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)) {
            if (parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') {
                owner = [className, Syntax.key(parent.key)].filter(Boolean).join('.');
            } else if (parent?.type === 'AssignmentExpression') {
                owner = Syntax.path(parent.left) ?? owner;
            } else if (parent?.type === 'Property') {
                const KEY = Syntax.key(parent.key);
                if (KEY) {
                    owner = owner === MODULE ? KEY : owner + '.' + KEY;
                }
            } else {
                const NAME = node.id?.name ?? (parent?.type === 'VariableDeclarator' ? Syntax.path(parent.id) : null);
                if (NAME) {
                    owner = owner === MODULE ? NAME : owner + '.' + NAME;
                }
            }
        }
        return { owner, className };
    }
    static walk(node, visit, parent = null, context = { owner: MODULE, className: null }) {
        if (!node || typeof node.type !== 'string') {
            return;
        }
        const CONTEXT = Syntax.context(node, parent, context);
        visit(node, parent, CONTEXT);
        for (const [KEY, VALUE] of Object.entries(node)) {
            if (KEY === 'loc' || KEY === 'parent') {
                continue;
            }
            if (Array.isArray(VALUE)) {
                for (const CHILD of VALUE) {
                    Syntax.walk(CHILD, visit, node, CONTEXT);
                }
            } else if (VALUE?.type) {
                Syntax.walk(VALUE, visit, node, CONTEXT);
            }
        }
    }
    static bindings(pattern, visit) {
        if (!pattern) {
            return;
        }
        switch (pattern.type) {
            case 'Identifier':
                visit(pattern.name);
                break;
            case 'ObjectPattern':
                for (const PROPERTY of pattern.properties) {
                    Syntax.bindings(PROPERTY.type === 'RestElement' ? PROPERTY.argument : PROPERTY.value, visit);
                }
                break;
            case 'ArrayPattern':
                for (const ELEMENT of pattern.elements) {
                    Syntax.bindings(ELEMENT, visit);
                }
                break;
            case 'AssignmentPattern':
                Syntax.bindings(pattern.left, visit);
                break;
            case 'RestElement':
                Syntax.bindings(pattern.argument, visit);
                break;
        }
    }
}

class Source {
    constructor(file, text) {
        this.file = file;
        const EXTENSION = extname(file);
        Contract.require(
            !['.tsx', '.jsx'].includes(EXTENSION),
            'JSX/TSX source unsupported; declare the plain JS/TS presentation boundary: ' + file,
        );
        const JAVASCRIPT = ['.ts', '.mts', '.cts'].includes(EXTENSION)
            ? stripTypeScriptTypes(text, { mode: 'strip' })
            : text;
        this.ast = parse(JAVASCRIPT, {
            ecmaVersion: 'latest',
            sourceType: 'module',
            locations: true,
            allowHashBang: true,
        });
        this.records = [];
        this.functions = new Set();
        Syntax.walk(this.ast, (node, parent, context) => {
            this.records.push({ node, parent, ...context });
            if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)) {
                this.functions.add(context.owner);
            }
        });
    }
    calls(owner, target) {
        return this.records.filter(
            ({ node, owner: scope }) =>
                scope === owner && node.type === 'CallExpression' && Syntax.path(node.callee) === target,
        );
    }
    imports() {
        return this.records.flatMap((record) => {
            const { node: NODE } = record;
            if (
                ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(NODE.type) &&
                NODE.source
            ) {
                return [{ ...record, target: NODE.source.value }];
            }
            if (
                NODE.type === 'ImportExpression' ||
                (NODE.type === 'CallExpression' && Syntax.path(NODE.callee) === 'require')
            ) {
                const SOURCE = NODE.source ?? NODE.arguments?.[0];
                return [
                    {
                        ...record,
                        target: SOURCE?.type === 'Literal' && typeof SOURCE.value === 'string' ? SOURCE.value : null,
                    },
                ];
            }
            return [];
        });
    }
    constructorBindings(receiver, owner) {
        const CLASS_NAME = owner.includes('.') ? owner.split('.')[0] : null;
        const IS_FIELD = receiver.startsWith('this.');
        const VALUES = [];
        for (const RECORD of this.records) {
            const { node: NODE, className: CLASS_SCOPE } = RECORD;
            if (IS_FIELD && CLASS_SCOPE !== CLASS_NAME) {
                continue;
            }
            let path;
            let value;
            if (NODE.type === 'VariableDeclarator') {
                path = Syntax.path(NODE.id);
                value = NODE.init;
            } else if (NODE.type === 'AssignmentExpression') {
                path = Syntax.path(NODE.left);
                value = NODE.right;
            } else if (NODE.type === 'PropertyDefinition') {
                path = 'this.' + Syntax.key(NODE.key);
                value = NODE.value;
            }
            if (path === receiver && value && value.type !== 'Literal') {
                VALUES.push(value);
            }
        }
        return VALUES;
    }
    importedBinding(local, exported, allowDefault = false) {
        for (const { node: NODE } of this.records) {
            if (NODE.type !== 'ImportDeclaration') {
                continue;
            }
            for (const SPECIFIER of NODE.specifiers) {
                if (
                    SPECIFIER.local?.name === local &&
                    (Syntax.key(SPECIFIER.imported) === exported ||
                        (allowDefault && SPECIFIER.type === 'ImportDefaultSpecifier'))
                ) {
                    return NODE.source.value;
                }
            }
        }
        return null;
    }
    writes(owner) {
        const WRITES = new Map();
        function add(name, value) {
            if (!WRITES.has(name)) {
                WRITES.set(name, []);
            }
            if (value) {
                WRITES.get(name).push(value);
            }
        }
        for (const { node: NODE, owner: SCOPE } of this.records) {
            if (SCOPE !== owner) {
                continue;
            }
            if (NODE.type === 'VariableDeclarator') {
                Syntax.bindings(NODE.id, (name) => add(name, NODE.init));
            } else if (NODE.type === 'AssignmentExpression') {
                if (NODE.left.type === 'MemberExpression') {
                    const PATH = Syntax.path(NODE.left);
                    const ROOT = PATH?.startsWith('this.')
                        ? PATH.split('.').slice(0, 2).join('.')
                        : PATH?.split('.')[0];
                    if (ROOT) {
                        add(ROOT, NODE.operator === '=' ? NODE.right : NODE);
                    }
                } else {
                    Syntax.bindings(NODE.left, (name) => add(name, NODE.operator === '=' ? NODE.right : NODE));
                }
            } else if (NODE.type === 'UpdateExpression') {
                Syntax.bindings(NODE.argument, (name) => add(name, NODE));
            }
        }
        return WRITES;
    }
}

class Repository {
    constructor(root, sdkPath) {
        this.root = realpathSync(root);
        this.sdkPath = sdkPath ?? 'sdk/';
        this.sources = new Map();
    }
    absolute(file) {
        const PATH = realpathSync(resolve(this.root, file));
        const RELATIVE = relative(this.root, PATH);
        Contract.require(
            RELATIVE !== '' && !RELATIVE.startsWith('..' + sep) && RELATIVE !== '..' && !isAbsolute(RELATIVE),
            'Path escapes project: ' + file,
        );
        return PATH;
    }
    source(file) {
        if (!this.sources.has(file)) {
            this.sources.set(file, new Source(file, readFileSync(this.absolute(file), 'utf8')));
        }
        return this.sources.get(file);
    }
    resolveImport(file, target) {
        if (!target?.startsWith('.')) {
            return null;
        }
        const BASE = resolve(this.root, dirname(file), target);
        const CANDIDATES = [
            BASE,
            ...SOURCE_EXTENSIONS.map((ext) => BASE + ext),
            ...SOURCE_EXTENSIONS.map((ext) => resolve(BASE, 'index' + ext)),
        ];
        if (BASE.endsWith('.js')) {
            CANDIDATES.push(BASE.slice(0, -3) + '.ts');
        }
        for (const CANDIDATE of CANDIDATES) {
            if (existsSync(CANDIDATE) && statSync(CANDIDATE).isFile()) {
                const RELATIVE = relative(this.root, CANDIDATE).split(sep).join('/');
                this.absolute(RELATIVE);
                return RELATIVE;
            }
        }
        throw new Error('Unresolved local import ' + file + ' -> ' + target);
    }
    expand(path) {
        const ABSOLUTE = this.absolute(path);
        if (statSync(ABSOLUTE).isFile()) {
            Contract.require(SOURCE_EXTENSIONS.includes(extname(path)), 'View path is not JS/TS: ' + path);
            return [path];
        }
        Contract.require(path.endsWith('/'), 'Directory scope must end in /: ' + path);
        const FILES = [];
        for (const ENTRY of readdirSync(ABSOLUTE, { withFileTypes: true })) {
            if (ENTRY.isDirectory() && !['node_modules', 'dist'].includes(ENTRY.name)) {
                FILES.push(...this.expand(path + ENTRY.name + '/'));
            } else if (ENTRY.isFile() && SOURCE_EXTENSIONS.includes(extname(ENTRY.name))) {
                FILES.push(path + ENTRY.name);
            }
        }
        Contract.require(FILES.length > 0, 'No source files in ' + path);
        return FILES;
    }
    sdkModule(file, target) {
        const RESOLVED = this.resolveImport(file, target);
        const URL_MATCH = target?.match(/(?:bloom-gamekit(?:@[^/]+)?|bloom-gamekit)\/(?:dist\/)?([\w-]+)\.(?:m?js)$/);
        if (RESOLVED?.startsWith(this.sdkPath)) {
            return RESOLVED.slice(this.sdkPath.length).replace(/\.(?:m?js)$/, '');
        }
        return URL_MATCH?.[1] ?? null;
    }
    constructed(source, owner, receiver, exported, boundaryFile = null) {
        const VALUES = source.constructorBindings(receiver, owner);
        return (
            VALUES.length > 0 &&
            VALUES.every((value) => {
                if (value.type !== 'NewExpression' || value.callee.type !== 'Identifier') {
                    return false;
                }
                const NAME = value.callee.name;
                const TARGET = source.importedBinding(NAME, exported, !!boundaryFile);
                return boundaryFile
                    ? (source.file === boundaryFile && NAME === exported) ||
                          (TARGET && this.resolveImport(source.file, TARGET) === boundaryFile)
                    : !!(TARGET && this.sdkModule(source.file, TARGET) === 'interpolation');
            })
        );
    }
}

class Flow {
    constructor(source, owner, sampleTarget, sinks) {
        this.writes = source.writes(owner);
        this.sampleTarget = sampleTarget;
        this.transforms = new Map(sinks.filter((sink) => sink.returnsPose).map((sink) => [sink.target, sink.argument]));
        this.requireNames = new Set(
            source.records.flatMap(({ node }) =>
                node.type === 'ImportDeclaration' && node.source.value.endsWith('/interpolation.js')
                    ? node.specifiers
                          .filter((specifier) => Syntax.key(specifier.imported) === 'PresentationFrame')
                          .map((specifier) => specifier.local.name + '.require')
                    : [],
            ),
        );
    }
    static merge(...traces) {
        return {
            sampled: traces.some((trace) => trace.sampled),
            raw: new Set(traces.flatMap((trace) => [...trace.raw])),
        };
    }
    static raw(source) {
        return { sampled: false, raw: new Set([source ?? '<unknown>']) };
    }
    static neutral() {
        return { sampled: false, raw: new Set() };
    }
    traceBinding(name, seen) {
        const WRITES = this.writes.get(name);
        if (!WRITES?.length || seen.has(name)) {
            return Flow.raw(name);
        }
        const NEXT = new Set(seen).add(name);
        return Flow.merge(...WRITES.map((value) => this.trace(value, NEXT)));
    }
    trace(node, seen = new Set()) {
        if (!node) {
            return Flow.raw('<missing>');
        }
        switch (node.type) {
            case 'Literal':
                return Flow.neutral();
            case 'Identifier':
                return this.traceBinding(node.name, seen);
            case 'ChainExpression':
                return this.trace(node.expression, seen);
            case 'MemberExpression': {
                const OBJECT = this.trace(node.object, seen);
                if (node.object.type === 'ThisExpression') {
                    return this.traceBinding(Syntax.path(node), seen);
                }
                return OBJECT;
            }
            case 'BinaryExpression':
                return Flow.merge(this.trace(node.left, seen), this.trace(node.right, seen));
            case 'UnaryExpression':
                return this.trace(node.argument, seen);
            case 'ConditionalExpression':
                return Flow.merge(this.trace(node.consequent, seen), this.trace(node.alternate, seen));
            case 'LogicalExpression':
                return Flow.merge(this.trace(node.left, seen), this.trace(node.right, seen));
            case 'ArrayExpression':
                return Flow.merge(...node.elements.filter(Boolean).map((value) => this.trace(value, seen)));
            case 'ObjectExpression':
                return Flow.merge(
                    ...node.properties.map((property) =>
                        this.trace(property.type === 'SpreadElement' ? property.argument : property.value, seen),
                    ),
                );
            case 'SpreadElement':
                return this.trace(node.argument, seen);
            case 'CallExpression': {
                const TARGET = Syntax.path(node.callee);
                if (TARGET === this.sampleTarget) {
                    return { sampled: true, raw: new Set() };
                }
                if (node.callee.type === 'MemberExpression' && Syntax.key(node.callee.property) === 'require') {
                    const RECEIVER = this.trace(node.callee.object, seen);
                    if (RECEIVER.sampled && RECEIVER.raw.size === 0) {
                        return RECEIVER;
                    }
                }
                if (this.transforms.has(TARGET)) {
                    return this.trace(node.arguments[this.transforms.get(TARGET)], seen);
                }
                if (this.requireNames.has(TARGET)) {
                    return this.trace(node.arguments[0], seen);
                }
                return Flow.raw(TARGET);
            }
            case 'AssignmentExpression':
                return node.operator === '=' ? this.trace(node.right, seen) : Flow.raw(Syntax.path(node.left));
            default:
                return Flow.raw(Syntax.path(node));
        }
    }
}

export class PresentationArchitecture {
    constructor(root, contract) {
        Contract.verify(contract);
        this.repo = new Repository(root, contract.sdkPath);
        this.contract = contract;
        this.errors = [];
    }
    report(pipeline, rule, file, symbol, target, source, record, detail) {
        this.errors.push({
            pipeline: pipeline.id,
            rule,
            file,
            symbol,
            target,
            ...(source ? { source } : {}),
            line: record?.node?.loc?.start?.line ?? null,
            detail,
        });
    }
    boundary(pipeline) {
        const BOUNDARY = pipeline.boundary;
        const SOURCE = this.repo.source(BOUNDARY.file);
        const INGEST = BOUNDARY.class + '.' + BOUNDARY.ingest;
        const SAMPLE = BOUNDARY.class + '.' + BOUNDARY.sample;
        Contract.require(
            SOURCE.functions.has(INGEST) && SOURCE.functions.has(SAMPLE),
            pipeline.id + ': boundary methods not found',
        );
        Contract.require(
            this.repo.constructed(SOURCE, INGEST, BOUNDARY.session, 'PresentationSession'),
            pipeline.id + ': boundary session must construct the imported SDK PresentationSession',
        );
        Contract.require(
            SOURCE.calls(INGEST, BOUNDARY.session + '.capture').length > 0,
            pipeline.id + ': boundary ingest must call session.capture',
        );
        Contract.require(
            SOURCE.calls(SAMPLE, BOUNDARY.session + '.frame').length +
                SOURCE.calls(SAMPLE, BOUNDARY.session + '.present').length >
                0,
            pipeline.id + ': boundary sample must call session.frame/present',
        );
    }
    entries(pipeline) {
        for (const ENTRY of pipeline.ingress) {
            const SOURCE = this.repo.source(ENTRY.file);
            Contract.require(SOURCE.functions.has(ENTRY.symbol), pipeline.id + ': missing ingress ' + ENTRY.symbol);
            Contract.require(
                this.repo.constructed(
                    SOURCE,
                    ENTRY.symbol,
                    ENTRY.receiver,
                    pipeline.boundary.class,
                    pipeline.boundary.file,
                ),
                pipeline.id + ': ingress receiver must construct declared common boundary: ' + ENTRY.receiver,
            );
            Contract.require(
                SOURCE.calls(ENTRY.symbol, ENTRY.receiver + '.' + pipeline.boundary.ingest).length > 0,
                pipeline.id + ': ingress must call boundary ingest: ' + ENTRY.symbol,
            );
        }
        for (const ENTRY of pipeline.render) {
            const SOURCE = this.repo.source(ENTRY.file);
            Contract.require(SOURCE.functions.has(ENTRY.symbol), pipeline.id + ': missing render ' + ENTRY.symbol);
            Contract.require(
                this.repo.constructed(
                    SOURCE,
                    ENTRY.symbol,
                    ENTRY.receiver,
                    pipeline.boundary.class,
                    pipeline.boundary.file,
                ),
                pipeline.id + ': renderer receiver must construct declared common boundary: ' + ENTRY.receiver,
            );
            const TARGET = ENTRY.receiver + '.' + pipeline.boundary.sample;
            Contract.require(
                SOURCE.calls(ENTRY.symbol, TARGET).length > 0,
                pipeline.id + ': render must sample boundary: ' + ENTRY.symbol,
            );
            this.renderIsolation(pipeline, SOURCE, ENTRY.symbol);
            const FLOW = new Flow(SOURCE, ENTRY.symbol, TARGET, ENTRY.sinks);
            for (const SINK of ENTRY.sinks) {
                const LABEL = SINK.target + ':' + SINK.argument;
                const CALLS = SOURCE.calls(ENTRY.symbol, SINK.target);
                Contract.require(
                    CALLS.length > 0,
                    pipeline.id + ': draw sink absent: ' + ENTRY.symbol + ' -> ' + LABEL,
                );
                for (const CALL of CALLS) {
                    const TRACE = FLOW.trace(CALL.node.arguments[SINK.argument]);
                    if (!TRACE.sampled) {
                        TRACE.raw.add('<unsampled>');
                    }
                    for (const RAW of TRACE.raw) {
                        this.report(
                            pipeline,
                            'raw-render',
                            ENTRY.file,
                            ENTRY.symbol,
                            LABEL,
                            RAW,
                            CALL,
                            'Draw argument does not exclusively originate from the declared sample',
                        );
                    }
                }
                for (const RECORD of SOURCE.records) {
                    if (RECORD.node.type !== 'CallExpression' || Syntax.path(RECORD.node.callee) !== SINK.target) {
                        continue;
                    }
                    if (
                        !pipeline.render.some(
                            (entry) =>
                                entry.file === ENTRY.file &&
                                entry.symbol === RECORD.owner &&
                                entry.sinks.some(
                                    (sink) => sink.target === SINK.target && sink.argument === SINK.argument,
                                ),
                        )
                    ) {
                        const DUPLICATE = this.errors.some(
                            (error) =>
                                error.pipeline === pipeline.id &&
                                error.rule === 'unlisted-render' &&
                                error.file === ENTRY.file &&
                                error.symbol === RECORD.owner &&
                                error.target === LABEL &&
                                error.line === RECORD.node.loc.start.line,
                        );
                        if (!DUPLICATE) {
                            this.report(
                                pipeline,
                                'unlisted-render',
                                ENTRY.file,
                                RECORD.owner,
                                LABEL,
                                null,
                                RECORD,
                                'Known draw sink called outside declared sampled render',
                            );
                        }
                    }
                }
            }
        }
    }
    renderIsolation(pipeline, source, owner) {
        const RECORDS = source.records.filter((record) => record.owner === owner);
        this.workerIsolation(pipeline, source.file, RECORDS);
        const AUTHORITY_BINDINGS = new Map();
        for (const IMPORT of source.imports()) {
            if (IMPORT.node.type !== 'ImportDeclaration') {
                continue;
            }
            const RESOLVED = this.repo.resolveImport(source.file, IMPORT.target);
            const SDK = this.repo.sdkModule(source.file, IMPORT.target);
            if (
                SDK_AUTHORITY.has(SDK) ||
                (RESOLVED && pipeline.authorityPaths.some((path) => Contract.includes(path, RESOLVED)))
            ) {
                for (const SPECIFIER of IMPORT.node.specifiers) {
                    AUTHORITY_BINDINGS.set(SPECIFIER.local.name, IMPORT.target);
                }
            }
        }
        for (const RECORD of RECORDS) {
            const { node: NODE, parent: PARENT } = RECORD;
            if (NODE.type !== 'Identifier' || !AUTHORITY_BINDINGS.has(NODE.name)) {
                continue;
            }
            if (PARENT?.type === 'MemberExpression' && PARENT.property === NODE && !PARENT.computed) {
                continue;
            }
            if (PARENT?.type === 'Property' && PARENT.key === NODE && !PARENT.computed && !PARENT.shorthand) {
                continue;
            }
            this.report(
                pipeline,
                'authority-render',
                source.file,
                owner,
                AUTHORITY_BINDINGS.get(NODE.name),
                NODE.name,
                RECORD,
                'Render entry uses authority import rather than sampled pose',
            );
        }
    }
    workerIsolation(pipeline, file, records) {
        for (const RECORD of records) {
            const { node: NODE, owner: OWNER } = RECORD;
            const CALLEE = Syntax.path(NODE.callee);
            if (
                (NODE.type === 'NewExpression' &&
                    [
                        'Worker',
                        'SharedWorker',
                        'window.Worker',
                        'globalThis.Worker',
                        'window.SharedWorker',
                        'globalThis.SharedWorker',
                    ].includes(CALLEE)) ||
                (NODE.type === 'VariableDeclarator' &&
                    ['Worker', 'SharedWorker', 'window.Worker', 'globalThis.Worker'].includes(Syntax.path(NODE.init)))
            ) {
                this.report(
                    pipeline,
                    'worker-access',
                    file,
                    OWNER,
                    CALLEE ?? Syntax.path(NODE.init),
                    null,
                    RECORD,
                    'View must not own a worker',
                );
            }
            if (
                (NODE.type === 'AssignmentExpression' && Syntax.path(NODE.left)?.endsWith('.onmessage')) ||
                (NODE.type === 'CallExpression' &&
                    CALLEE?.endsWith('.addEventListener') &&
                    NODE.arguments[0]?.value === 'message') ||
                (NODE.type === 'CallExpression' &&
                    CALLEE === 'addEventListener' &&
                    NODE.arguments[0]?.value === 'message')
            ) {
                this.report(
                    pipeline,
                    'raw-message',
                    file,
                    OWNER,
                    CALLEE ?? Syntax.path(NODE.left),
                    null,
                    RECORD,
                    'View must not receive raw messages',
                );
            }
        }
    }
    viewGraph(pipeline) {
        const QUEUE = pipeline.viewPaths.flatMap((path) => this.repo.expand(path));
        const VISITED = new Set();
        for (let i = 0; i < QUEUE.length; i++) {
            const FILE = QUEUE[i];
            if (VISITED.has(FILE)) {
                continue;
            }
            VISITED.add(FILE);
            const SOURCE = this.repo.source(FILE);
            for (const IMPORT of SOURCE.imports()) {
                if (!IMPORT.target) {
                    this.report(
                        pipeline,
                        'dynamic-import',
                        FILE,
                        IMPORT.owner,
                        '<dynamic>',
                        null,
                        IMPORT,
                        'Computed import cannot prove a view boundary',
                    );
                    continue;
                }
                const RESOLVED = this.repo.resolveImport(FILE, IMPORT.target);
                const SDK = this.repo.sdkModule(FILE, IMPORT.target);
                if (
                    SDK_AUTHORITY.has(SDK) ||
                    (RESOLVED && pipeline.authorityPaths.some((path) => Contract.includes(path, RESOLVED)))
                ) {
                    const BINDINGS = IMPORT.node.specifiers
                        ?.map((specifier) =>
                            specifier.type === 'ImportNamespaceSpecifier'
                                ? '*'
                                : (Syntax.key(specifier.imported ?? specifier.local) ?? specifier.type),
                        )
                        ?.sort();
                    this.report(
                        pipeline,
                        'authority-import',
                        FILE,
                        IMPORT.owner,
                        IMPORT.target,
                        BINDINGS?.length ? BINDINGS.join(',') : null,
                        IMPORT,
                        'View depends on authority/transport',
                    );
                } else if (RESOLVED && !SDK && SOURCE_EXTENSIONS.includes(extname(RESOLVED))) {
                    QUEUE.push(RESOLVED);
                }
            }
            this.workerIsolation(pipeline, FILE, SOURCE.records);
        }
    }
    exceptions(pipeline) {
        const EXCEPTIONS = new Map(
            (pipeline.exceptions ?? []).map((exception) => [Contract.exceptionKey(exception), { exception, count: 0 }]),
        );
        this.errors = this.errors.filter((error) => {
            if (error.pipeline !== pipeline.id) {
                return true;
            }
            const ENTRY = EXCEPTIONS.get(Contract.exceptionKey(error));
            if (!ENTRY) {
                return true;
            }
            ENTRY.count++;
            return ENTRY.count > 1;
        });
        for (const { exception: EXCEPTION, count: COUNT } of EXCEPTIONS.values()) {
            if (COUNT !== 1) {
                this.report(
                    pipeline,
                    'invalid-exception',
                    EXCEPTION.file,
                    EXCEPTION.symbol,
                    EXCEPTION.target,
                    EXCEPTION.source,
                    null,
                    COUNT === 0 ? 'Unused exception (remove it)' : 'Exception matches multiple sites (narrow it)',
                );
            }
        }
    }
    check() {
        for (const PIPELINE of this.contract.pipelines) {
            try {
                for (const PATH of PIPELINE.authorityPaths) {
                    this.repo.absolute(PATH);
                }
                this.boundary(PIPELINE);
                this.entries(PIPELINE);
                this.viewGraph(PIPELINE);
                this.exceptions(PIPELINE);
            } catch (error) {
                this.report(
                    PIPELINE,
                    'contract',
                    PIPELINE.boundary.file,
                    MODULE,
                    'schema/source',
                    null,
                    null,
                    error.message,
                );
            }
        }
        return {
            status: this.errors.length ? 'fail' : 'pass',
            pipelines: this.contract.pipelines.map((pipeline) => pipeline.id),
            diagnostics: this.errors,
        };
    }
    static run(root, contract) {
        return new PresentationArchitecture(root, contract).check();
    }
    static main(args) {
        try {
            Contract.require(
                args.length === 2 && args[0] === '--contract',
                'Usage: node sdk/presentation-check.mjs --contract <json> (from project root)',
            );
            const CONTRACT = JSON.parse(readFileSync(resolve(args[1]), 'utf8'));
            const REPORT = PresentationArchitecture.run(process.cwd(), CONTRACT);
            console.log(JSON.stringify(REPORT, null, 2));
            return REPORT.status === 'pass' ? 0 : 1;
        } catch (error) {
            console.error(error.message);
            return 2;
        }
    }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    process.exitCode = PresentationArchitecture.main(process.argv.slice(2));
}
