class Composition {
    static subject(x, y, scale, layer, name = '피사체 A') {
        return { x, y, scale, layer, name };
    }

    static escapeHtml(value) {
        return value.replace(
            /[&<>"']/gu,
            (token) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[token],
        );
    }

    static makeComposition(preset) {
        const TEMPLATE = SHOTS[preset];
        return { preset, showBackground: true, subjects: TEMPLATE.subjects.map((item) => ({ ...item })) };
    }

    static defaultSubject(index) {
        return Composition.subject(480, 420, 1, 'midground', `피사체 ${index + 1}`);
    }

    static parseComposition(value) {
        if (value === undefined) {
            return undefined;
        }
        if (
            !value ||
            !Object.hasOwn(SHOTS, value.preset) ||
            typeof value.showBackground !== 'boolean' ||
            !Array.isArray(value.subjects) ||
            value.subjects.length > MAX_SUBJECTS
        ) {
            throw new Error('숏 배치 형식을 확인해 주세요.');
        }
        return {
            preset: value.preset,
            showBackground: value.showBackground,
            subjects: value.subjects.map((item) => {
                if (
                    !item ||
                    typeof item.name !== 'string' ||
                    item.name.length > 24 ||
                    !Object.hasOwn(LAYERS, item.layer) ||
                    !Number.isInteger(item.x) ||
                    item.x < 0 ||
                    item.x > WIDTH ||
                    !Number.isInteger(item.y) ||
                    item.y < 0 ||
                    item.y > HEIGHT ||
                    !Number.isFinite(item.scale) ||
                    item.scale < 0.35 ||
                    item.scale > 3.2
                ) {
                    throw new Error('피사체의 이름 또는 배치가 올바르지 않아요.');
                }
                return Composition.subject(item.x, item.y, item.scale, item.layer, item.name);
            }),
        };
    }

    static dimensions(item, preset) {
        const HT = Math.round((preset === 'close' ? 153 : 113) * item.scale);
        // Draw the top face wider vertically when looking down; the low angle shows a base ellipse.
        const TOP = Math.round((preset === 'high' ? 17 : preset === 'low' ? 5 : 10) * item.scale);
        return { ht: HT, rx: Math.round((preset === 'close' ? 56 : 35) * item.scale), ry: TOP };
    }

    static order(composition) {
        return composition.subjects
            .map((item, index) => ({ item, index }))
            .sort((a, b) => LAYER_KEYS.indexOf(a.item.layer) - LAYER_KEYS.indexOf(b.item.layer) || a.item.y - b.item.y);
    }

    static hitSubject(composition, [x, y]) {
        const ENTRY = Composition.order(composition)
            .reverse()
            .find(({ item }) => {
                const BOX = Composition.dimensions(item, composition.preset);
                return (
                    Math.abs(x - item.x) <= Math.max(BOX.rx, 35) + 12 &&
                    y >= item.y - BOX.ht - BOX.ry - 20 &&
                    y <= item.y + 20
                );
            });
        return ENTRY?.index ?? -1;
    }

    static cylinder(item, preset, selected) {
        const { x: X, y: Y, layer: LAYER, name: NAME } = item;
        const { ht: HT, rx: RX, ry: RY } = Composition.dimensions(item, preset);
        const [FILL, LINE] = INK[LAYER];
        const TOP = Y - HT;
        const LABEL_X = Math.min(WIDTH - 90, Math.max(90, X));
        const LABEL_Y = Math.min(HEIGHT - 17, Math.max(32, TOP - 16));
        return `<g stroke-linejoin="round"><ellipse cx="${X}" cy="${Y + 4}" rx="${RX + 8}" ry="${RY + 5}" fill="#263831" opacity=".12"/><path d="M${X - RX} ${TOP}v${HT}a${RX} ${RY} 0 0 0 ${2 * RX} 0V${TOP}Z" fill="${FILL}" stroke="${LINE}" stroke-width="${selected ? 6 : 3}"/><ellipse cx="${X}" cy="${TOP}" rx="${RX}" ry="${RY}" fill="${preset === 'low' ? FILL : '#fffaf1'}" stroke="${LINE}" stroke-width="3"/><text x="${LABEL_X}" y="${LABEL_Y}" text-anchor="middle" fill="${LINE}" stroke="#fffdf5" stroke-width="5" paint-order="stroke fill" font-family="system-ui,sans-serif" font-weight="800" font-size="21">${Composition.escapeHtml(NAME || '피사체')}</text></g>`;
    }

    static compositionSvg(composition, selected = -1, thumbnail = false) {
        const PAPER = '<rect width="960" height="540" fill="#fffef7"/>';
        if (!composition) {
            return PAPER;
        }
        const { horizon: HORIZON } = SHOTS[composition.preset];
        const GROUND = composition.showBackground
            ? `<g aria-label="배경 가이드"><rect width="960" height="${HORIZON}" fill="#e8f0ee"/><path d="M0 ${HORIZON}H960" stroke="#7d9387" stroke-width="3" stroke-dasharray="9 7"/><path d="M480 ${HORIZON}L80 540 M480 ${HORIZON}L880 540 M480 ${HORIZON}V540" stroke="#b5c6b5" stroke-width="2" fill="none"/><path d="M320 0v540m320 0V0M0 180h960M0 360h960" stroke="#bdccbf" stroke-width="1" opacity=".48"/>${thumbnail ? '' : `<text x="22" y="${Math.max(28, HORIZON - 12)}" font-family="system-ui,sans-serif" font-size="17" fill="#4c6458">배경 · 수평선</text>`}</g>`
            : '';
        return (
            PAPER +
            GROUND +
            Composition.order(composition)
                .map(({ item, index }) => Composition.cylinder(item, composition.preset, index === selected))
                .join('')
        );
    }

    static compositionCopy(composition) {
        if (!composition) {
            return '';
        }
        const SPEC = SHOTS[composition.preset];
        const LAYOUT = composition.subjects
            .map((item) => `${item.name || '피사체'} · ${LAYERS[item.layer]}`)
            .join(' / ');
        return `<dt>숏 프리셋 · ${SPEC.kind}</dt><dd><strong>${SPEC.ko} (${SPEC.en})</strong><br>${SPEC.look}</dd><dt>배치 · 깊이</dt><dd>${Composition.escapeHtml(LAYOUT || '표시된 피사체 없음')}</dd>`;
    }
}
const ESCAPE_HTML = Composition.escapeHtml;
const MAKE_COMPOSITION = Composition.makeComposition;
const DEFAULT_SUBJECT = Composition.defaultSubject;
const PARSE_COMPOSITION = Composition.parseComposition;
const HIT_SUBJECT = Composition.hitSubject;
const COMPOSITION_SVG = Composition.compositionSvg;
const COMPOSITION_COPY = Composition.compositionCopy;
export {
    ESCAPE_HTML as escapeHtml,
    MAKE_COMPOSITION as makeComposition,
    DEFAULT_SUBJECT as defaultSubject,
    PARSE_COMPOSITION as parseComposition,
    HIT_SUBJECT as hitSubject,
    COMPOSITION_SVG as compositionSvg,
    COMPOSITION_COPY as compositionCopy,
};
export const WIDTH = 960;
export const HEIGHT = 540;
export const MAX_SUBJECTS = 8;
export const LAYERS = Object.freeze({
    background: '원경',
    midground: '중경',
    foreground: '전경',
});
const LAYER_KEYS = Object.keys(LAYERS);
const INK = {
    background: ['#bdd0db', '#335e74'],
    midground: ['#c4dec7', '#2d684b'],
    foreground: ['#f3c79d', '#853d23'],
};

export const SHOTS = Object.freeze({
    wide: {
        ko: '와이드 숏',
        en: 'Wide Shot',
        kind: '프레이밍',
        horizon: 231,
        look: '장소와 인물의 위치 관계를 넓게 보여준다.',
        subjects: [
            Composition.subject(357, 388, 0.64, 'midground'),
            Composition.subject(637, 330, 0.49, 'background', '피사체 B'),
        ],
    },
    two: {
        ko: '투 숏',
        en: 'Two Shot',
        kind: '프레이밍',
        horizon: 190,
        look: '두 피사체를 한 프레임에 나란히 담는다.',
        subjects: [
            Composition.subject(310, 509, 1.48, 'midground'),
            Composition.subject(654, 509, 1.48, 'midground', '피사체 B'),
        ],
    },
    ots: {
        ko: '어깨 너머 숏',
        en: 'Over-the-Shoulder (OTS)',
        kind: '시점',
        horizon: 189,
        look: '전경 인물 A의 어깨 너머로 중경 인물 B를 본다. A는 프레임 가장자리에서 일부 잘린다.',
        subjects: [
            Composition.subject(39, 537, 2.85, 'foreground'),
            Composition.subject(631, 462, 1.43, 'midground', '피사체 B'),
        ],
    },
    close: {
        ko: '클로즈업',
        en: 'Close-up (CU)',
        kind: '프레이밍',
        horizon: 177,
        look: '피사체 한 명의 얼굴이나 핵심 디테일로 시선을 좁힌다.',
        subjects: [Composition.subject(505, 517, 3.18, 'midground')],
    },
    low: {
        ko: '로우 앵글',
        en: 'Low Angle',
        kind: '각도',
        horizon: 400,
        look: '피사체보다 낮은 위치에서 위로 올려다본다.',
        subjects: [Composition.subject(482, 468, 2.1, 'midground')],
    },
    high: {
        ko: '하이 앵글',
        en: 'High Angle',
        kind: '각도',
        horizon: 74,
        look: '피사체보다 높은 위치에서 아래로 내려다본다.',
        subjects: [Composition.subject(475, 349, 1.1, 'midground')],
    },
    pov: {
        ko: '주관 숏',
        en: 'Point of View (POV)',
        kind: '시점',
        horizon: 222,
        look: '관찰자 자신은 화면에 넣지 않고, 관찰자가 바라보는 대상을 보여준다.',
        subjects: [Composition.subject(576, 419, 1.25, 'midground', '바라보는 대상')],
    },
    profile: {
        ko: '측면 숏',
        en: 'Profile Shot',
        kind: '시점',
        horizon: 200,
        look: '피사체를 옆에서 본다. 이동 방향은 화살표로, 자세는 메모로 지정한다.',
        subjects: [Composition.subject(301, 473, 1.32, 'midground')],
    },
});
