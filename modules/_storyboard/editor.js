import {
    WIDTH,
    HEIGHT,
    COLORS,
    MAX_FILE,
    MAX_SHOTS,
    MAX_STROKES,
    MAX_POINTS,
    blankBoard,
    emptyShot,
    parseBoard,
    trace,
    sketchSvg,
    handoffHtml,
} from './format.js';

const STORAGE_KEY = 'bloom.storyboard.v1';
function byId(id) {
    return document.getElementById(id);
}
const CANVAS = byId('sketch');
const CTX = CANVAS.getContext('2d');
const LIST = byId('shots');
const FORM = { title: byId('scene'), camera: byId('camera'), beat: byId('beat'), dialogue: byId('dialogue') };
const SAMPLE = {
    ...blankBoard(),
    title: '넘모리 · 다리를 지키는 둘',
    shots: [
        {
            title: '방패 너머',
            camera: '눈높이 · 방패병 어깨 너머, 다리 끝의 적',
            beat: '방패병이 마을 쪽 퇴로를 등지고 다리를 막는다.',
            dialogue: '방패병: 마을 사람들은 먼저 보내. 다리는 내가 막을게.',
            strokes: [
                {
                    tool: 'pen',
                    color: 0,
                    points: [
                        [14, 516],
                        [376, 237],
                        [536, 237],
                        [950, 516],
                    ],
                },
                {
                    tool: 'pen',
                    color: 0,
                    points: [
                        [88, 374],
                        [220, 355],
                        [266, 480],
                        [100, 519],
                        [88, 374],
                    ],
                },
                {
                    tool: 'arrow',
                    color: 1,
                    points: [
                        [542, 221],
                        [398, 314],
                    ],
                },
                {
                    tool: 'pen',
                    color: 2,
                    points: [
                        [498, 192],
                        [498, 141],
                        [543, 141],
                        [543, 192],
                        [498, 192],
                    ],
                },
            ],
        },
        {
            title: '돌아온 궁병',
            camera: '역방향 클로즈업 · 전경 방패병 / 뒤쪽 궁병',
            beat: '카메라가 반대편으로 컷. 마을을 떠난 줄 알았던 궁병이 뒤에서 부른다.',
            dialogue: '궁병: 먼저 가랬지, 혼자 싸우라곤 안 했어.',
            strokes: [
                {
                    tool: 'pen',
                    color: 0,
                    points: [
                        [483, 502],
                        [484, 348],
                        [570, 256],
                        [750, 235],
                        [864, 296],
                        [904, 510],
                    ],
                },
                {
                    tool: 'pen',
                    color: 2,
                    points: [
                        [177, 342],
                        [201, 247],
                        [283, 237],
                        [337, 310],
                        [285, 358],
                        [177, 342],
                    ],
                },
                {
                    tool: 'arrow',
                    color: 1,
                    points: [
                        [323, 311],
                        [480, 355],
                    ],
                },
            ],
        },
    ],
};
let board = blankBoard();
let selected = 0;
let tool = 'pen';
let color = 0;
let draft = null;
let raf = 0;
let storageWritable = true;
try {
    const SAVED = localStorage.getItem(STORAGE_KEY);
    if (SAVED) {
        board = parseBoard(SAVED);
    }
} catch {
    storageWritable = false;
}

function current() {
    return board.shots[selected];
}
function status(message) {
    byId('status').textContent = message;
}
function save() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(board));
        if (!storageWritable) {
            status('이 브라우저에 임시 저장돼요.');
        }
        storageWritable = true;
    } catch {
        storageWritable = false;
        status('브라우저 저장이 제한됐어요. 파일로 내보내서 보관하세요.');
    }
}
function repaint() {
    raf = 0;
    CTX.clearRect(0, 0, WIDTH, HEIGHT);
    CTX.lineWidth = 5;
    CTX.lineCap = CTX.lineJoin = 'round';
    const STROKES = draft ? [...current().strokes, draft.stroke] : current().strokes;
    for (const STROKE of STROKES) {
        CTX.strokeStyle = COLORS[STROKE.color];
        for (const PATH of trace(STROKE)) {
            CTX.beginPath();
            CTX.moveTo(...PATH[0]);
            for (let i = 1; i < PATH.length; i++) {
                CTX.lineTo(...PATH[i]);
            }
            CTX.stroke();
        }
    }
}
function schedulePaint() {
    if (!raf) {
        raf = requestAnimationFrame(repaint);
    }
}
function thumbs() {
    LIST.replaceChildren(
        ...board.shots.map((shot, i) => {
            const LI = document.createElement('li');
            const BUTTON = document.createElement('button');
            const IMAGE = document.createElement('span');
            const LABEL = document.createElement('span');
            IMAGE.className = 'thumb';
            IMAGE.setAttribute('aria-hidden', 'true');
            IMAGE.innerHTML = sketchSvg(shot.strokes);
            LABEL.className = 'shot-label';
            LABEL.textContent = `${String(i + 1).padStart(2, '0')} · ${shot.title || '이름 없는 컷'}`;
            BUTTON.type = 'button';
            BUTTON.setAttribute('aria-pressed', String(i === selected));
            BUTTON.append(IMAGE, LABEL);
            BUTTON.onclick = () => select(i);
            LI.append(BUTTON);
            return LI;
        }),
    );
}
function render() {
    const AT_FIRST = selected === 0;
    const AT_LAST = selected === board.shots.length - 1;
    byId('active-title').textContent = `컷 ${String(selected + 1).padStart(2, '0')}`;
    byId('story').value = board.title;
    byId('left').disabled = byId('prev').disabled = AT_FIRST;
    byId('right').disabled = byId('next').disabled = AT_LAST;
    byId('add').disabled = board.shots.length >= MAX_SHOTS;
    byId('undo').disabled = byId('clear').disabled = !current().strokes.length;
    for (const [KEY, INPUT] of Object.entries(FORM)) {
        INPUT.value = current()[KEY];
    }
    thumbs();
    schedulePaint();
}
function select(index) {
    draft = null;
    selected = index;
    render();
}
function commitEdit(index = selected) {
    select(index);
    save();
}
function move(offset) {
    const NEXT = selected + offset;
    if (NEXT < 0 || NEXT >= board.shots.length) {
        return;
    }
    [board.shots[NEXT], board.shots[selected]] = [board.shots[selected], board.shots[NEXT]];
    commitEdit(NEXT);
}
function point(event) {
    const BOX = CANVAS.getBoundingClientRect();
    function axis(fraction, extent) {
        return Math.round(Math.max(0, Math.min(1, fraction)) * extent);
    }
    return [axis((event.clientX - BOX.left) / BOX.width, WIDTH), axis((event.clientY - BOX.top) / BOX.height, HEIGHT)];
}
CANVAS.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || draft || !event.isPrimary) {
        return;
    }
    if (current().strokes.length >= MAX_STROKES) {
        status('이 컷의 획이 꽉 찼어요. 일부를 지우거나 새 컷을 추가하세요.');
        return;
    }
    draft = { id: event.pointerId, stroke: { tool, color, points: [point(event)] } };
    CANVAS.setPointerCapture(event.pointerId);
    schedulePaint();
});
function extend(event) {
    if (draft?.id !== event.pointerId) {
        return;
    }
    const POINTS = draft.stroke.points;
    const P = point(event);
    const LAST = POINTS.at(-1);
    if (Math.hypot(P[0] - LAST[0], P[1] - LAST[1]) < 2) {
        return;
    }
    if (draft.stroke.tool === 'arrow' || POINTS.length >= MAX_POINTS) {
        POINTS[Math.max(1, POINTS.length - 1)] = P;
    } else {
        POINTS.push(P);
    }
    schedulePaint();
}
CANVAS.addEventListener('pointermove', extend);
CANVAS.addEventListener('pointerup', (event) => {
    if (draft?.id !== event.pointerId) {
        return;
    }
    extend(event);
    current().strokes.push(draft.stroke);
    // Keep the export within its own import limit even on very large boards.
    if (JSON.stringify(board).length * 3 > MAX_FILE / 3) {
        current().strokes.pop();
        status('이 보드의 저장 한도에 닿았어요. 새 파일을 만들어 이어 그려 주세요.');
    }
    commitEdit();
});
function cancelPointer(event) {
    if (draft?.id === event.pointerId) {
        draft = null;
        schedulePaint();
    }
}
CANVAS.addEventListener('pointercancel', cancelPointer);
CANVAS.addEventListener('lostpointercapture', cancelPointer);
for (const BUTTON of document.querySelectorAll('[data-tool],[data-color]')) {
    BUTTON.onclick = () => {
        if (BUTTON.dataset.tool) {
            tool = BUTTON.dataset.tool;
        } else {
            color = Number(BUTTON.dataset.color);
        }
        for (const ITEM of document.querySelectorAll('[data-tool],[data-color]')) {
            ITEM.setAttribute(
                'aria-pressed',
                String(ITEM.dataset.tool === tool || Number(ITEM.dataset.color) === color),
            );
        }
    };
}
byId('story').oninput = (event) => {
    board.title = event.target.value;
    save();
};
for (const [KEY, INPUT] of Object.entries(FORM)) {
    INPUT.oninput = () => {
        current()[KEY] = INPUT.value;
        if (KEY === 'title') {
            LIST.children[selected].querySelector('.shot-label').textContent =
                `${String(selected + 1).padStart(2, '0')} · ${INPUT.value || '이름 없는 컷'}`;
        }
        save();
    };
}
byId('prev').onclick = () => select(selected - 1);
byId('next').onclick = () => select(selected + 1);
byId('left').onclick = () => move(-1);
byId('right').onclick = () => move(1);
byId('add').onclick = () => {
    board.shots.splice(selected + 1, 0, emptyShot());
    commitEdit(selected + 1);
};
byId('remove').onclick = () => {
    if (confirm('이 컷의 그림과 메모를 삭제할까요?')) {
        board.shots.splice(selected, 1);
        if (!board.shots.length) {
            board.shots.push(emptyShot());
        }
        commitEdit(Math.min(selected, board.shots.length - 1));
    }
};
byId('undo').onclick = () => {
    current().strokes.pop();
    commitEdit();
};
byId('clear').onclick = () => {
    if (confirm('이 컷의 그림을 지울까요? 메모는 남아요.')) {
        current().strokes = [];
        commitEdit();
    }
};
function hasWork() {
    return Boolean(
        board.title ||
        board.shots.length > 1 ||
        Object.entries(current()).some(([key, value]) => (key === 'strokes' ? value.length : value)),
    );
}
function replace(next) {
    if (hasWork() && !confirm('현재 보드를 바꿀까요? 필요하면 먼저 파일로 내보내세요.')) {
        return false;
    }
    board = next;
    commitEdit(0);
    return true;
}
byId('example').onclick = () => {
    if (replace(structuredClone(SAMPLE))) {
        status('넘모리 예시를 열었어요. 그림과 메모를 수정할 수 있어요.');
    }
};
byId('open').onclick = () => byId('file').click();
byId('file').onchange = async (event) => {
    const FILE = event.target.files[0];
    event.target.value = '';
    if (!FILE) {
        return;
    }
    try {
        if (FILE.size > MAX_FILE) {
            throw new Error('12MB보다 큰 파일은 열 수 없어요.');
        }
        if (replace(parseBoard(await FILE.text()))) {
            status('보드를 열었어요. 그림과 메모를 이어서 편집할 수 있어요.');
        }
    } catch (error) {
        status(error instanceof SyntaxError ? '컷노트에서 내보낸 파일인지 확인해 주세요.' : error.message);
    }
};
function makeFile() {
    const TITLE = board.title
        .trim()
        .replace(/[^\p{L}\p{N} _-]+/gu, '')
        .trim()
        .slice(0, 56);
    return new File([handoffHtml(board)], `${TITLE || 'storyboard'}-컷노트.html`, { type: 'text/html' });
}
function download(file) {
    const URL_VALUE = URL.createObjectURL(file);
    const LINK = document.createElement('a');
    LINK.href = URL_VALUE;
    LINK.download = file.name;
    document.body.append(LINK);
    LINK.click();
    LINK.remove();
    setTimeout(() => URL.revokeObjectURL(URL_VALUE), 60000);
    status('내보내기를 시작했어요. 받은 HTML을 AI나 팀원에게 첨부하세요.');
}
byId('export').onclick = () => download(makeFile());
if (typeof navigator.canShare === 'function' && typeof navigator.share === 'function') {
    const CAN_SHARE = navigator.canShare({ files: [new File([''], 'storyboard.html', { type: 'text/html' })] });
    if (CAN_SHARE) {
        byId('share').hidden = false;
        byId('share').onclick = async () => {
            const FILE = makeFile();
            try {
                await navigator.share({ files: [FILE] });
                status('파일 공유 창으로 보냈어요.');
            } catch (error) {
                if (error.name !== 'AbortError') {
                    download(FILE);
                }
            }
        };
    }
}
render();
if (!storageWritable) {
    status('이전 임시 저장을 읽지 못했어요. 내보낸 파일을 열 수 있어요.');
}
