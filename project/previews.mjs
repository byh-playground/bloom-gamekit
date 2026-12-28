import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    bundledAssetSource,
    bundledStyleExamplesSource,
    compileVectorAssetFile,
    compiledAssetModuleSource,
} from '../modules/vector-assets/compiler.js';
import { MATTER_URL } from '../modules/pixel-physics/dependencies.js';

// Every maintained example HTML entry. Test harnesses and provenance archives are not demos.

class Previews {
    static previewUrl(name) {
        return `https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/${name}.html`;
    }

    static async buildPreviews(root) {
        const OUTPUT = resolve(root, 'dist/previews');
        await mkdir(OUTPUT, {
            recursive: true,
        });
        for (const [NAME, SOURCE] of EXAMPLES) {
            const EXTERNAL_IMPORTS = SOURCE.startsWith('modules/pixel-physics/') ? [MATTER_URL] : [];
            let html = await readFile(resolve(root, SOURCE), 'utf8');
            const WORKER =
                NAME === 'motion-lab' || NAME === 'taekwondo'
                    ? (
                          await build({
                              absWorkingDir: root,
                              entryPoints: [resolve(root, dirname(SOURCE), 'worker.js')],
                              bundle: true,
                              format: 'iife',
                              target: 'es2022',
                              write: false,
                          })
                      ).outputFiles[0].text
                    : null;
            const SCRIPTS = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
            for (const [WHOLE, ATTRIBUTES, BODY] of SCRIPTS) {
                if (!/type=["']module["']/.test(ATTRIBUTES)) {
                    throw new Error(`Unclassified script: ${SOURCE}`);
                }
                const SRC = ATTRIBUTES.match(/src=["']([^"']+)["']/)?.[1];
                const RESULT = await build({
                    absWorkingDir: root,
                    define: WORKER ? { 'globalThis.__motionLabSource': JSON.stringify(WORKER) } : {},
                    stdin: {
                        contents: SRC ? `import ${JSON.stringify(SRC)};` : BODY,
                        resolveDir: resolve(root, dirname(SOURCE)),
                        sourcefile: SOURCE,
                    },
                    bundle: true,
                    format: 'iife',
                    platform: 'browser',
                    target: 'es2022',
                    charset: 'utf8',
                    write: false,
                    metafile: true,
                    plugins: [
                        {
                            // HTML Preview는 inline script의 type을 지우고 classic script로 다시 만들어 정적 import를 실행하지 못한다.
                            // 선언된 웹 URL은 번들에 넣지 않고, 실행 직전에 동적 import로 받은 default export를 전역에서 읽는다.
                            name: 'external-runtime-import',
                            setup(b) {
                                b.onResolve(
                                    {
                                        filter: /^https:\/\//,
                                    },
                                    (args) =>
                                        EXTERNAL_IMPORTS.includes(args.path)
                                            ? {
                                                  path: args.path,
                                                  namespace: 'external-runtime-import',
                                              }
                                            : null,
                                );
                                b.onLoad(
                                    {
                                        filter: /.*/,
                                        namespace: 'external-runtime-import',
                                    },
                                    (args) => ({
                                        contents: `export default globalThis.${EXTERNAL_GLOBAL}[${JSON.stringify(args.path)}].default;`,
                                        loader: 'js',
                                    }),
                                );
                            },
                        },
                        {
                            name: 'root-dist',
                            setup(b) {
                                b.onResolve(
                                    {
                                        filter: /^\/dist\//,
                                    },
                                    (args) => ({
                                        path: resolve(root, '.' + args.path),
                                    }),
                                );
                            },
                        },
                        {
                            name: 'vector-asset-example',
                            setup(b) {
                                b.onResolve({ filter: /^\.\.\/seed-scout-raster-comparison\.compiled\.js$/ }, (args) =>
                                    /[\\/]examples[\\/]raster-comparison\.js$/.test(args.importer)
                                        ? { path: 'seed-scout-raster-comparison', namespace: 'vector-asset-example' }
                                        : null,
                                );
                                b.onResolve(
                                    {
                                        filter: /^\.\.\/seed-scout\.compiled\.js$/,
                                    },
                                    (args) =>
                                        /(?:^|[\\/])modules[\\/]vector-assets[\\/]examples[\\/]seed-scout\.js$/.test(
                                            args.importer,
                                        )
                                            ? {
                                                  path: 'seed-scout',
                                                  namespace: 'vector-asset-example',
                                              }
                                            : null,
                                );
                                b.onResolve(
                                    {
                                        filter: /^\.\/styles\.compiled\.js$/,
                                    },
                                    (args) =>
                                        /(?:^|[\\/])modules[\\/]vector-assets[\\/]examples[\\/]style-samples\.js$/.test(
                                            args.importer,
                                        )
                                            ? {
                                                  path: 'style-samples',
                                                  namespace: 'vector-asset-example',
                                              }
                                            : null,
                                );
                                b.onLoad(
                                    {
                                        filter: /.*/,
                                        namespace: 'vector-asset-example',
                                    },
                                    async (args) => ({
                                        contents:
                                            args.path === 'seed-scout'
                                                ? await bundledAssetSource(root)
                                                : args.path === 'seed-scout-raster-comparison'
                                                  ? await (async () => {
                                                        const SVG_PATH = resolve(
                                                            root,
                                                            'modules/vector-assets/assets/seed-scout-raster-comparison.svg',
                                                        );
                                                        const [COMPILED, SOURCE] = await Promise.all([
                                                            compileVectorAssetFile(SVG_PATH),
                                                            readFile(SVG_PATH, 'utf8'),
                                                        ]);
                                                        return (
                                                            compiledAssetModuleSource(COMPILED, 'seedScout') +
                                                            `export const seedScoutSvg = ${JSON.stringify(SOURCE)};\n`
                                                        );
                                                    })()
                                                  : await bundledStyleExamplesSource(root),
                                        loader: 'js',
                                    }),
                                );
                            },
                        },
                    ],
                });
                if (
                    RESULT.outputFiles.length !== 1 ||
                    Object.values(RESULT.metafile.outputs).some((o) => o.imports.length)
                ) {
                    throw new Error(`Preview has undeclared external imports: ${SOURCE}`);
                }
                const BUNDLE = RESULT.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
                const SCRIPT = EXTERNAL_IMPORTS.length
                    ? `Promise.all([${EXTERNAL_IMPORTS.map((url) => `import(${JSON.stringify(url)})`).join(', ')}]).then((LOADED) => {\nglobalThis.${EXTERNAL_GLOBAL} = Object.fromEntries(${JSON.stringify(EXTERNAL_IMPORTS)}.map((url, index) => [url, LOADED[index]]));\n${BUNDLE}});`
                    : BUNDLE;
                html = html.replace(WHOLE, () => `<script>\n${SCRIPT}\n</script>`);
            }
            html = html.replace(/href=["'](\.[^"']*)["']/g, (_whole, target) => {
                const DESTINATION = resolve(root, dirname(SOURCE), target);
                const EXAMPLE = EXAMPLES.find(([, file]) => resolve(root, file) === DESTINATION);
                const URL_LOCAL = EXAMPLE
                    ? Previews.previewUrl(EXAMPLE[0])
                    : `https://github.com/byh-playground/bloom-gamekit/blob/main/${DESTINATION.slice(root.length + 1).replaceAll('\\', '/')}`;
                return `href="${URL_LOCAL}"`;
            });
            await writeFile(resolve(OUTPUT, `${NAME}.html`), html);
        }
        await writeFile(
            resolve(OUTPUT, 'index.html'),
            '<!doctype html><meta charset="utf-8"><title>GameKit examples</title><h1>GameKit HTML previews</h1><ul>' +
                EXAMPLES.map(([name]) => `<li><a href="${Previews.previewUrl(name)}">${name}</a></li>`).join('') +
                '</ul>',
        );
        console.log(`Built ${EXAMPLES.length} HTML previews`);
    }
}
const PREVIEW_URL = Previews.previewUrl;
const BUILD_PREVIEWS = Previews.buildPreviews;
export { BUILD_PREVIEWS as buildPreviews };
export const EXAMPLES = [
    ['motion-lab', 'modules/motion-matching/examples/index.html'],
    ['taekwondo', 'modules/motion-matching/examples/dojang/index.html'],
    ['pixel-physics', 'modules/pixel-physics/examples/index.html'],
    ['pixel-physics-open-world', 'modules/pixel-physics/examples/open-world.html'],
    ['pixel-physics-side-battle', 'modules/pixel-physics/examples/side-battle.html'],
    ['interpolation', 'modules/interpolation/examples/index.html'],
    ['interpolation-frame', 'modules/interpolation/examples/frame.html'],
    ['simloop-input-preview', 'modules/simloop/examples/input-preview/index.html'],
    ['work-scheduler', 'modules/work-scheduler/examples/index.html'],
    ['bm', 'modules/bm/examples/index.html'],
    ['audio', 'modules/audio/examples/index.html'],
    ['emotes', 'modules/emotes/examples/index.html'],
    ['juice', 'modules/juice/examples/index.html'],
    ['particles', 'modules/particles/examples/index.html'],
    ['camera-feel', 'modules/camera-feel/examples/index.html'],
    ['blob-shadow', 'modules/blob-shadow/examples/index.html'],
    ['navigation', 'modules/navigation/examples/index.html'],
    ['tech-tree', 'modules/tech-tree/examples/index.html'],
    ['rendering', 'modules/rendering/examples/index.html'],
    ['vector-assets', 'modules/vector-assets/examples/index.html'],
    ['vector-raster-comparison', 'modules/vector-assets/examples/raster-comparison.html'],
    ['rollback-availability', 'modules/rollback/examples/availability/index.html'],
    ['rollback-reference', 'modules/rollback/examples/reference/index.html'],
    ['scenario', 'modules/scenario/examples/index.html'],
    ['storyboard', 'modules/_storyboard/index.html'],
];
const EXTERNAL_GLOBAL = '__bloomPreviewImports';

export { PREVIEW_URL as previewURL };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    Previews.buildPreviews(fileURLToPath(new URL('../', import.meta.url))).catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}
