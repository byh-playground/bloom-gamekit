import { WIDTH, HEIGHT, parseComposition, escapeHtml, compositionSvg, compositionCopy } from './composition.js';
export { WIDTH, HEIGHT };
export const COLORS = ['#23392e', '#c34829', '#235ba0'];
export const MAX_FILE = 12 * 1024 * 1024;
export const MAX_SHOTS = 48;
export const MAX_STROKES = 240;
export const MAX_POINTS = 640;
const VERSION = 'bloom-storyboard/1';
const EMBED = /<script type="application\/json" id="bloom-storyboard">([\s\S]*?)<\/script>/u;
export function emptyShot() {
    return { title: '', camera: '', beat: '', dialogue: '', strokes: [] };
}
export function blankBoard() {
    return { format: VERSION, title: '', shots: [emptyShot()] };
}
function readText(value, limit) {
    if (typeof value !== 'string' || value.length > limit) {
        throw new Error('메모 형식을 확인해 주세요.');
    }
    return value;
}
function readPoint(value) {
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
export function parseBoard(raw) {
    const DATA = JSON.parse(EMBED.exec(raw)?.[1] ?? raw);
    if (DATA?.format !== VERSION || !Array.isArray(DATA.shots) || !DATA.shots.length || DATA.shots.length > MAX_SHOTS) {
        throw new Error('컷노트에서 내보낸 형식이 아니에요.');
    }
    return {
        format: VERSION,
        title: readText(DATA.title, 100),
        shots: DATA.shots.map((shot) => {
            if (!Array.isArray(shot?.strokes) || shot.strokes.length > MAX_STROKES) {
                throw new Error('스케치 개수를 확인해 주세요.');
            }
            return {
                title: readText(shot.title, 100),
                camera: readText(shot.camera, 200),
                beat: readText(shot.beat, 2000),
                dialogue: readText(shot.dialogue, 2000),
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
                    return { tool: stroke.tool, color: stroke.color, points: stroke.points.map(readPoint) };
                }),
            };
        }),
    };
}
export function trace(stroke) {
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
export function sketchSvg(strokes, composition) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="컷 구도 스케치">${compositionSvg(composition)}${strokes
        .map((stroke) =>
            trace(stroke)
                .map(
                    (path) =>
                        `<polyline points="${path.map((pair) => pair.join(',')).join(' ')}" stroke="${COLORS[stroke.color]}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
                )
                .join(''),
        )
        .join('')}</svg>`;
}
export function handoffHtml(board) {
    const CLEAN = parseBoard(JSON.stringify(board));
    const TITLE = escapeHtml(CLEAN.title.trim() || '제목 없는 스토리보드');
    const DATA = JSON.stringify(CLEAN).replaceAll('<', '\\u003c');
    const SHOTS = CLEAN.shots
        .map(
            (shot, ix) =>
                `<section><h2>컷 ${String(ix + 1).padStart(2, '0')} · ${escapeHtml(shot.title || '이름 없음')}</h2>${sketchSvg(shot.strokes, shot.composition)}<dl>${compositionCopy(shot.composition)}<dt>시점 · 카메라</dt><dd>${escapeHtml(shot.camera || '미지정')}</dd><dt>장면 설명</dt><dd>${escapeHtml(shot.beat || '미지정')}</dd><dt>대사</dt><dd>${escapeHtml(shot.dialogue || '없음')}</dd></dl></section>`,
        )
        .join('');
    return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${TITLE}</title><style>body{font:16px/1.55 system-ui,sans-serif;background:#f3f2e9;color:#20342b;margin:0}main{max-width:850px;margin:auto;padding:18px}section{background:#fffdf5;border:1px solid #b8c1b1;border-radius:10px;margin:16px 0;padding:12px;break-inside:avoid}svg{display:block;width:100%;height:auto;border:1px solid #c6ccbd}dt{font-weight:800}dd{margin:3px 0 9px;white-space:pre-wrap;overflow-wrap:anywhere}@media print{body{background:white}}</style><main><h1>${TITLE}</h1><p>컷노트 · 컷 순서대로 스케치와 설명을 함께 보세요. 이 파일을 컷노트에서 다시 열면 편집할 수 있습니다.</p>${SHOTS}</main><script type="application/json" id="bloom-storyboard">${DATA}</script></html>`;
}
