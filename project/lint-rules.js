class LintRules {
    // Visit binding identifiers only: property names and default values are APIs,
    // not declarations. This also handles nested destructuring and rest bindings.
    static visitBindings(pattern, visit) {
        if (!pattern) {
            return;
        }
        switch (pattern.type) {
            case 'Identifier':
                visit(pattern);
                break;
            case 'AssignmentPattern':
                LintRules.visitBindings(pattern.left, visit);
                break;
            case 'RestElement':
                LintRules.visitBindings(pattern.argument, visit);
                break;
            case 'ArrayPattern':
                for (const ELEMENT of pattern.elements) {
                    LintRules.visitBindings(ELEMENT, visit);
                }
                break;
            case 'ObjectPattern':
                for (const PROPERTY of pattern.properties) {
                    LintRules.visitBindings(
                        PROPERTY.type === 'RestElement' ? PROPERTY.argument : PROPERTY.value,
                        visit,
                    );
                }
                break;
        }
    }
}

const CONSTANT_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u;
const VARIABLE_NAME = /^[a-z][A-Za-z0-9]*$/u;
const PARAMETER_NAME = /^(?:_*[a-z][A-Za-z0-9]*|_+)$/u;
const CLASS_NAME = /^[A-Z][A-Za-z0-9]*$/u;

const BINDING_NAMES = {
    meta: {
        type: 'suggestion',
        docs: { description: 'Apply the project naming convention to declared bindings.' },
        schema: [],
        messages: {
            constant: 'Const binding "{{name}}" must use UPPER_SNAKE_CASE, including local values and functions.',
            variable: 'Let binding "{{name}}" must use camelCase.',
            parameter: 'Parameter "{{name}}" must use camelCase; an unused parameter may have an underscore prefix.',
            function: 'Function declaration "{{name}}" must use lowerCamelCase.',
            class: 'Class declaration "{{name}}" must use PascalCase.',
        },
    },
    create(context) {
        function checkName(identifier, pattern, messageId) {
            if (identifier && !pattern.test(identifier.name)) {
                context.report({ node: identifier, messageId, data: { name: identifier.name } });
            }
        }

        return {
            VariableDeclarator(node) {
                const KIND = node.parent.kind;
                if (KIND === 'const' || KIND === 'let') {
                    LintRules.visitBindings(node.id, (identifier) => {
                        checkName(
                            identifier,
                            KIND === 'const' ? CONSTANT_NAME : VARIABLE_NAME,
                            KIND === 'const' ? 'constant' : 'variable',
                        );
                    });
                }
            },
            ':function'(node) {
                for (const PARAMETER of node.params) {
                    LintRules.visitBindings(PARAMETER, (identifier) =>
                        checkName(identifier, PARAMETER_NAME, 'parameter'),
                    );
                }
                if (node.type === 'FunctionDeclaration') {
                    checkName(node.id, VARIABLE_NAME, 'function');
                }
            },
            ClassDeclaration(node) {
                checkName(node.id, CLASS_NAME, 'class');
            },
        };
    },
};

// GameKit 고정은 버전 태그(`0.69.2`)로만 한다. 커밋 해시로 고정하면
// 몇 버전인지 읽을 수 없어, jsDelivr GitHub URL의 해시 고정을 막는다.
const HASH_PIN = /(?:cdn\.jsdelivr\.net\/gh\/[^\s'"@]+|bloom-gamekit)@([0-9a-f]{7,40})\b/gu;
const NO_HASH_PIN = {
    meta: {
        type: 'problem',
        docs: { description: 'Pin GameKit by version tag, never by commit hash.' },
        schema: [],
        messages: {
            hashPin:
                'GameKit을 커밋 해시({{hash}})로 고정하지 마세요. 버전 태그(예: @0.69.2)로 고정하세요. 생성: node project/gamekit-pin.mjs <버전> <모듈...>',
        },
    },
    create(context) {
        function check(node, text) {
            for (const MATCH of String(text).matchAll(HASH_PIN)) {
                context.report({ node, messageId: 'hashPin', data: { hash: MATCH[1] } });
            }
        }
        return {
            Literal(node) {
                if (typeof node.value === 'string') {
                    check(node, node.value);
                }
            },
            TemplateLiteral(node) {
                for (const QUASI of node.quasis) {
                    check(QUASI, QUASI.value.cooked ?? '');
                }
            },
        };
    },
};

// Keep inline example/test modules under the same rules as external sources.
// Padding retains their original HTML line/column locations in diagnostics.
const INLINE_SCRIPTS = {
    meta: { name: 'gamekit-inline-scripts', version: '1' },
    preprocess(text) {
        const BLOCKS = [];
        for (const MATCH of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)) {
            if (/\bsrc\s*=/iu.test(MATCH[1]) || MATCH[2].trim() === '') {
                continue;
            }
            const TYPE = MATCH[1].match(/\btype\s*=\s*["']([^"']+)["']/iu)?.[1];
            if (TYPE && !['module', 'text/javascript', 'application/javascript'].includes(TYPE.toLowerCase())) {
                continue;
            }
            const START = MATCH.index + MATCH[0].indexOf('>') + 1;
            BLOCKS.push({
                text: text.slice(0, START).replace(/[^\r\n]/gu, ' ') + MATCH[2],
                filename: `inline-${BLOCKS.length}.js`,
            });
        }
        return BLOCKS;
    },
    postprocess(messages) {
        return messages.flat();
    },
};

// DEV-003. A public SDK factory may construct its owner, but cannot keep its state.
class DomainOwnership {
    static boundary(node, file) {
        const NAME = node.id?.name;
        // These entry points are serialized as source, installed by a Worker, or expose
        // a callable/frozen API. Inspect their implementation in the PR as well.
        if (
            (file.endsWith('/modules/pwa/build.js') && NAME === 'serviceWorker') ||
            (file.endsWith('/modules/transport/worker-websocket.js') && NAME === 'runWorker') ||
            (file.endsWith('/modules/simulation-host/runtime.js') && NAME === 'installSimulationWorker') ||
            (file.endsWith('/modules/motion-matching/index.js') && NAME === 'createMotionNetwork') ||
            (file.endsWith('/modules/simulation-host/packet-transport.js') &&
                ['createSimulationPacketTransport', 'bindSimulationPacketTransport'].includes(NAME))
        ) {
            return true;
        }
        const [FIRST] = node.body.body;
        if (node.body.body.length !== 1 || FIRST.type !== 'ReturnStatement') {
            return false;
        }
        const VALUE = FIRST.argument;
        return (
            VALUE?.type === 'NewExpression' ||
            (VALUE?.type === 'CallExpression' &&
                VALUE.callee.type === 'MemberExpression' &&
                VALUE.callee.object.type === 'NewExpression' &&
                VALUE.callee.property.name === 'open')
        );
    }

    static check(context, program) {
        const FILE = context.filename.replaceAll('\\', '/');
        for (const ITEM of program.body) {
            const NODE = ITEM.declaration ?? ITEM;
            if (NODE.type === 'FunctionDeclaration' && !DomainOwnership.boundary(NODE, FILE)) {
                context.report({ node: NODE, messageId: 'owner' });
            }
            if (NODE.type === 'VariableDeclaration') {
                for (const DECL of NODE.declarations) {
                    if (['ArrowFunctionExpression', 'FunctionExpression'].includes(DECL.init?.type)) {
                        context.report({ node: DECL, messageId: 'owner' });
                    }
                }
            }
            if (
                ITEM.type === 'ExportDefaultDeclaration' &&
                ['ArrowFunctionExpression', 'FunctionExpression'].includes(NODE.type)
            ) {
                context.report({ node: NODE, messageId: 'owner' });
            }
        }
    }
}

const DOMAIN_OWNERSHIP = {
    meta: {
        type: 'problem',
        schema: [],
        messages: {
            owner: 'DEV-003: 도메인 함수는 상태 소유자의 instance method 또는 해당 책임의 static method로 구현하세요. 공개 함수 계약은 소유자에 연결하세요.',
        },
    },
    create(context) {
        return { Program: (node) => DomainOwnership.check(context, node) };
    },
};

export default {
    rules: { 'domain-ownership': DOMAIN_OWNERSHIP, 'binding-names': BINDING_NAMES, 'no-hash-pin': NO_HASH_PIN },
    processors: { 'inline-scripts': INLINE_SCRIPTS },
};
