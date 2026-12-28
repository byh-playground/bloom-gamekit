import { WIDTH, HEIGHT, parseComposition, escapeHtml, compositionSvg, compositionCopy } from './composition.js';

class StoryboardFormat {
    static emptyShot() {
        return { beat: '', strokes: [] };
    }

    static blankBoard() {
        return { format: VERSION, title: '', shots: [StoryboardFormat.emptyShot()] };
    }

    static readText(value, limit) {
        if (typeof value !== 'string' || value.length > limit) {
            throw new Error('메모 형식을 확인해 주세요.');
        }
        return value;
    }

    static readPoint(value) {
        if (
            !Array.isArray(value) ||
            value.length !== 2 ||
            !value.every((n) => Number.isInteger(n) && n >= 0) ||
            value[0] > WIDTH ||
            value[1] > HEIGHT
        ) {
            throw new Error('스케치 좌표가 올바르지 않아요.');
        }
        return value;
    }

    static readMemo(shot) {
        const MEMO = StoryboardFormat.readText(shot.beat, 6000);
        const TITLE = StoryboardFormat.readText(shot.title ?? '', 100);
        const CAMERA = StoryboardFormat.readText(shot.camera ?? '', 200);
        const DIALOGUE = StoryboardFormat.readText(shot.dialogue ?? '', 2000);
        const COMBINED = [
            TITLE.trim() ? `컷 이름: ${TITLE}` : '',
            CAMERA.trim() ? `시점 · 카메라: ${CAMERA}` : '',
            MEMO,
            DIALOGUE.trim() ? `대사: ${DIALOGUE}` : '',
        ]
            .filter(Boolean)
            .join('\n');
        return StoryboardFormat.readText(COMBINED, 6000);
    }

    static parseBoard(raw) {
        const DATA = JSON.parse(EMBED.exec(raw)?.[1] ?? raw);
        if (
            DATA?.format !== VERSION ||
            !Array.isArray(DATA.shots) ||
            !DATA.shots.length ||
            DATA.shots.length > MAX_SHOTS
        ) {
            throw new Error('컷노트에서 내보낸 형식이 아니에요.');
        }
        return {
            format: VERSION,
            title: StoryboardFormat.readText(DATA.title, 100),
            shots: DATA.shots.map((shot) => {
                if (!Array.isArray(shot?.strokes) || shot.strokes.length > MAX_STROKES) {
                    throw new Error('스케치 개수를 확인해 주세요.');
                }
                return {
                    beat: StoryboardFormat.readMemo(shot),
                    composition: parseComposition(shot.composition),
                    strokes: shot.strokes.map((stroke) => {
                        if (
                            !['pen', 'arrow'].includes(stroke?.tool) ||
                            !Number.isInteger(stroke.color) ||
                            !COLORS[stroke.color] ||
                            !Array.isArray(stroke.points) ||
                            !stroke.points.length ||
                            stroke.points.length > MAX_POINTS
                        ) {
                            throw new Error('획 형식을 확인해 주세요.');
                        }
                        return {
                            tool: stroke.tool,
                            color: stroke.color,
                            points: stroke.points.map(StoryboardFormat.readPoint),
                        };
                    }),
                };
            }),
        };
    }

    static trace(stroke) {
        const POINTS = stroke.points;
        const FIRST = POINTS[0];
        const LAST = POINTS.at(-1);
        if (stroke.tool !== 'arrow' || Math.hypot(LAST[0] - FIRST[0], LAST[1] - FIRST[1]) < 8) {
            return [POINTS.length === 1 ? [FIRST, [FIRST[0] + 0.1, FIRST[1]]] : POINTS];
        }
        const ANGLE = Math.atan2(LAST[1] - FIRST[1], LAST[0] - FIRST[0]);
        const HEAD = (delta) => [
            Math.round(LAST[0] - 19 * Math.cos(ANGLE + delta)),
            Math.round(LAST[1] - 19 * Math.sin(ANGLE + delta)),
        ];
        return [
            [FIRST, LAST],
            [HEAD(-0.55), LAST, HEAD(0.55)],
        ];
    }

    static sketchSvg(strokes, composition) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="컷 구도 스케치">${compositionSvg(composition)}${strokes
            .map((stroke) =>
                StoryboardFormat.trace(stroke)
                    .map(
                        (path) =>
                            `<polyline points="${path.map((pair) => pair.join(',')).join(' ')}" stroke="${COLORS[stroke.color]}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
                    )
                    .join(''),
            )
            .join('')}</svg>`;
    }

    static handoffHtml(board) {
        const CLEAN = StoryboardFormat.parseBoard(JSON.stringify(board));
        const TITLE = escapeHtml(CLEAN.title.trim() || '제목 없는 스토리보드');
        const DATA = JSON.stringify({
            ...CLEAN,
            shots: CLEAN.shots.map((shot) => ({ title: '', camera: '', dialogue: '', ...shot })),
        }).replaceAll('<', '\\u003c');
        const SHOTS = CLEAN.shots
            .map(
                (shot, ix) =>
                    `<section><h2>컷 ${String(ix + 1).padStart(2, '0')}</h2>${StoryboardFormat.sketchSvg(shot.strokes, shot.composition)}<dl>${compositionCopy(shot.composition)}<dt>장면 메모</dt><dd>${escapeHtml(shot.beat || '미지정')}</dd></dl></section>`,
            )
            .join('');
        return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${TITLE}</title><style>body{font:16px/1.55 system-ui,sans-serif;background:#f3f2e9;color:#20342b;margin:0}main{max-width:850px;margin:auto;padding:18px}section{background:#fffdf5;border:1px solid #b8c1b1;border-radius:10px;margin:16px 0;padding:12px;break-inside:avoid}svg{display:block;width:100%;height:auto;border:1px solid #c6ccbd}dt{font-weight:800}dd{margin:3px 0 9px;white-space:pre-wrap;overflow-wrap:anywhere}@media print{body{background:white}}</style><main><h1>${TITLE}</h1><p>컷노트 · 컷 순서대로 스케치와 설명을 함께 보세요. 이 파일을 컷노트에서 다시 열면 편집할 수 있습니다.</p>${SHOTS}</main>${DATA_TAG}${DATA}</script></html>`;
    }
}
const EMPTY_SHOT = StoryboardFormat.emptyShot;
const BLANK_BOARD = StoryboardFormat.blankBoard;
const PARSE_BOARD = StoryboardFormat.parseBoard;
const TRACE = StoryboardFormat.trace;
const SKETCH_SVG = StoryboardFormat.sketchSvg;
const HANDOFF_HTML = StoryboardFormat.handoffHtml;
export {
    EMPTY_SHOT as emptyShot,
    BLANK_BOARD as blankBoard,
    PARSE_BOARD as parseBoard,
    TRACE as trace,
    SKETCH_SVG as sketchSvg,
    HANDOFF_HTML as handoffHtml,
};
export { WIDTH, HEIGHT };
export const COLORS = ['#23392e', '#c34829', '#235ba0'];
export const MAX_FILE = 12 * 1024 * 1024;
export const MAX_SHOTS = 48;
export const MAX_STROKES = 240;
export const MAX_POINTS = 640;
const VERSION = 'bloom-storyboard/1';
// HTMLPreview rewrites raw opening script tags, even inside JavaScript source.
const DATA_TAG = String.fromCharCode(60) + 'script type="application/json" id="bloom-storyboard">';
const EMBED = new RegExp(DATA_TAG + String.raw`([\s\S]*?)<\/script>`, 'u');
