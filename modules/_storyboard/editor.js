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
import {
    SHOTS,
    LAYERS,
    MAX_SUBJECTS,
    makeComposition,
    defaultSubject,
    compositionSvg,
    hitSubject,
} from './composition.js';
class StoryboardEditorSession {
    #storageKey;
    #canvas;
    #ctx;
    #list;
    #memo;
    #board;
    #selected;
    #tool;
    #color;
    #draft;
    #placement;
    #activeProxy;
    #previousLayouts;
    #raf;
    #storageWritable;
    #blocking;
    #toolButtons;
    #presetButton;
    #presetPanel;
    #proxyLayer;
    start() {
        this.#storageKey = 'bloom.storyboard.v1';

        this.#canvas = this.#byId('sketch');
        this.#ctx = this.#canvas.getContext('2d');
        this.#list = this.#byId('shots');
        this.#memo = this.#byId('beat');
        const SAMPLE = {
            ...blankBoard(),
            title: '넘모리 · 다리를 지키는 둘',
            shots: [
                {
                    composition: makeComposition('ots'),
                    beat: '방패 너머\n눈높이에서 방패병 어깨 너머로 다리 끝의 적을 본다. 방패병이 마을 쪽 퇴로를 등지고 다리를 막는다.\n방패병: 마을 사람들은 먼저 보내. 다리는 내가 막을게.',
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
                    composition: makeComposition('two'),
                    beat: '돌아온 궁병\n카메라가 반대편으로 컷. 전경 방패병 뒤에서 마을을 떠난 줄 알았던 궁병이 부른다.\n궁병: 먼저 가랬지, 혼자 싸우라곤 안 했어.',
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
        this.#board = blankBoard();
        this.#selected = 0;
        this.#tool = 'pen';
        this.#color = 0;
        this.#draft = null;
        this.#placement = null;
        this.#activeProxy = -1;
        this.#previousLayouts = new WeakMap();
        this.#raf = 0;
        this.#storageWritable = true;
        try {
            const SAVED = localStorage.getItem(this.#storageKey);
            if (SAVED) {
                this.#board = parseBoard(SAVED);
            }
        } catch {
            this.#storageWritable = false;
        }

        this.#blocking = this.#byId('blocking');
        this.#toolButtons = [...document.querySelectorAll('[data-tool],[data-color]')];
        this.#presetButton = this.#byId('pick-preset');
        this.#presetPanel = this.#byId('preset-panel');
        this.#proxyLayer = this.#byId('proxy-layer');

        this.#presetButton.onclick = () => this.#showPresetPanel(this.#presetPanel.hidden);
        this.#byId('blank-preset').onclick = () => this.#applyPreset(null);
        for (const [KEY, SPEC] of Object.entries(SHOTS)) {
            const BUTTON = document.createElement('button');
            BUTTON.type = 'button';
            BUTTON.title = SPEC.look;
            BUTTON.dataset.preset = KEY;
            BUTTON.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" aria-hidden="true">${compositionSvg(makeComposition(KEY), -1, true)}</svg><strong>${SPEC.ko}</strong><small>${SPEC.en}</small>`;
            BUTTON.onclick = () => this.#applyPreset(KEY);
            this.#byId('preset-list').append(BUTTON);
        }
        for (const [KEY, NAME] of Object.entries(LAYERS)) {
            this.#proxyLayer.add(new Option(NAME, KEY));
        }
        this.#byId('undo-layout').onclick = () => {
            if (this.#previousLayouts.has(this.#current())) {
                this.#current().composition = this.#previousLayouts.get(this.#current());
                this.#previousLayouts.delete(this.#current());
                this.#activeProxy = -1;
                this.#layoutEdited();
            }
        };
        this.#byId('add-proxy').onclick = () => {
            const ITEMS = this.#current().composition.subjects;
            if (ITEMS.length >= MAX_SUBJECTS) {
                return;
            }
            this.#rememberLayout();
            const NEW_SUBJECT = defaultSubject(ITEMS.length);
            NEW_SUBJECT.x += ((ITEMS.length % 3) - 1) * 68;
            ITEMS.push(NEW_SUBJECT);
            this.#activeProxy = ITEMS.length - 1;
            this.#setTool('move');
            this.#layoutEdited();
        };
        this.#byId('background').onclick = () => {
            this.#rememberLayout();
            this.#current().composition.showBackground = !this.#current().composition.showBackground;
            this.#layoutEdited();
        };
        this.#byId('proxy-name').onfocus = this.#rememberLayout;
        this.#byId('proxy-name').oninput = (event) => {
            this.#current().composition.subjects[this.#activeProxy].name = event.target.value;
            this.#drawBlocking();
            this.#thumbs();
            this.#save();
        };
        this.#proxyLayer.onchange = () => {
            this.#rememberLayout();
            this.#current().composition.subjects[this.#activeProxy].layer = this.#proxyLayer.value;
            this.#layoutEdited();
        };

        this.#byId('smaller').onclick = () => this.#resizeProxy(-0.2);
        this.#byId('larger').onclick = () => this.#resizeProxy(0.2);
        this.#byId('remove-proxy').onclick = () => {
            this.#rememberLayout();
            this.#current().composition.subjects.splice(this.#activeProxy, 1);
            this.#activeProxy = -1;
            this.#layoutEdited();
        };

        this.#canvas.addEventListener('pointerdown', (event) => {
            if (event.button !== 0 || this.#draft || this.#placement || !event.isPrimary) {
                return;
            }
            if (this.#tool === 'move') {
                const COMPOSITION = this.#current().composition;
                const START = this.#point(event);
                this.#activeProxy = COMPOSITION ? hitSubject(COMPOSITION, START) : -1;
                this.#syncComposition();
                if (this.#activeProxy >= 0) {
                    const ITEM = COMPOSITION.subjects[this.#activeProxy];
                    this.#placement = {
                        id: event.pointerId,
                        item: ITEM,
                        start: START,
                        x: ITEM.x,
                        y: ITEM.y,
                        moved: false,
                    };
                    this.#canvas.setPointerCapture(event.pointerId);
                }
                return;
            }
            if (this.#current().strokes.length >= MAX_STROKES) {
                this.#status('이 컷의 획이 꽉 찼어요. 일부를 지우거나 새 컷을 추가하세요.');
                return;
            }
            this.#draft = {
                id: event.pointerId,
                stroke: { tool: this.#tool, color: this.#color, points: [this.#point(event)] },
            };
            this.#canvas.setPointerCapture(event.pointerId);
            this.#schedulePaint();
        });

        this.#canvas.addEventListener('pointermove', this.#extend);
        this.#canvas.addEventListener('pointerup', (event) => {
            if (this.#placement?.id === event.pointerId) {
                this.#extend(event);
                this.#placement = null;
                this.#layoutEdited();
                return;
            }
            if (this.#draft?.id !== event.pointerId) {
                return;
            }
            this.#extend(event);
            this.#current().strokes.push(this.#draft.stroke);
            // Keep the export within its own import limit even on very large boards.
            if (JSON.stringify(this.#board).length * 3 > MAX_FILE / 3) {
                this.#current().strokes.pop();
                this.#status('이 보드의 저장 한도에 닿았어요. 새 파일을 만들어 이어 그려 주세요.');
            }
            this.#commitEdit();
        });

        this.#canvas.addEventListener('pointercancel', this.#cancelPointer);
        this.#canvas.addEventListener('lostpointercapture', this.#cancelPointer);
        for (const BUTTON of this.#toolButtons) {
            BUTTON.onclick = () => {
                if (BUTTON.dataset.color !== undefined) {
                    this.#color = Number(BUTTON.dataset.color);
                    this.#setTool(this.#tool === 'move' ? 'pen' : this.#tool);
                } else {
                    this.#setTool(BUTTON.dataset.tool);
                }
            };
        }
        this.#byId('story').oninput = (event) => {
            this.#board.title = event.target.value;
            this.#save();
        };
        this.#memo.oninput = () => {
            this.#current().beat = this.#memo.value;
            this.#list.children[this.#selected].querySelector('.shot-label').textContent =
                `${String(this.#selected + 1).padStart(2, '0')} · ${this.#memoLabel(this.#current())}`;
            this.#save();
        };
        this.#byId('prev').onclick = () => this.#select(this.#selected - 1);
        this.#byId('next').onclick = () => this.#select(this.#selected + 1);
        this.#byId('left').onclick = () => this.#move(-1);
        this.#byId('right').onclick = () => this.#move(1);
        this.#byId('add').onclick = () => {
            this.#board.shots.splice(this.#selected + 1, 0, emptyShot());
            this.#commitEdit(this.#selected + 1);
        };
        this.#byId('remove').onclick = () => {
            if (confirm('이 컷의 그림과 메모를 삭제할까요?')) {
                this.#board.shots.splice(this.#selected, 1);
                if (!this.#board.shots.length) {
                    this.#board.shots.push(emptyShot());
                }
                this.#commitEdit(Math.min(this.#selected, this.#board.shots.length - 1));
            }
        };
        this.#byId('undo').onclick = () => {
            this.#current().strokes.pop();
            this.#commitEdit();
        };
        this.#byId('clear').onclick = () => {
            if (confirm('이 컷의 그림을 지울까요? 메모는 남아요.')) {
                this.#current().strokes = [];
                this.#commitEdit();
            }
        };

        this.#byId('example').onclick = () => {
            if (this.#replace(structuredClone(SAMPLE))) {
                this.#status('넘모리 예시를 열었어요. 그림과 메모를 수정할 수 있어요.');
            }
        };
        this.#byId('open').onclick = () => this.#byId('file').click();
        this.#byId('file').onchange = async (event) => {
            const FILE = event.target.files[0];
            event.target.value = '';
            if (!FILE) {
                return;
            }
            try {
                if (FILE.size > MAX_FILE) {
                    throw new Error('12MB보다 큰 파일은 열 수 없어요.');
                }
                if (this.#replace(parseBoard(await FILE.text()))) {
                    this.#status('보드를 열었어요. 그림과 메모를 이어서 편집할 수 있어요.');
                }
            } catch (error) {
                this.#status(
                    error instanceof SyntaxError ? '컷노트에서 내보낸 파일인지 확인해 주세요.' : error.message,
                );
            }
        };

        this.#byId('export').onclick = () => this.#download(this.#makeFile());
        if (typeof navigator.canShare === 'function' && typeof navigator.share === 'function') {
            const CAN_SHARE = navigator.canShare({ files: [new File([''], 'storyboard.html', { type: 'text/html' })] });
            if (CAN_SHARE) {
                this.#byId('share').hidden = false;
                this.#byId('share').onclick = async () => {
                    const FILE = this.#makeFile();
                    try {
                        await navigator.share({ files: [FILE] });
                        this.#status('파일 공유 창으로 보냈어요.');
                    } catch (error) {
                        if (error.name !== 'AbortError') {
                            this.#download(FILE);
                        }
                    }
                };
            }
        }
        this.#render();
        if (!this.#storageWritable) {
            this.#status('이전 임시 저장을 읽지 못했어요. 내보낸 파일을 열 수 있어요.');
        }

        return;
    }
    #byId(id) {
        return document.getElementById(id);
    }
    #current() {
        return this.#board.shots[this.#selected];
    }
    #status(message) {
        this.#byId('status').textContent = message;
    }
    #save() {
        try {
            localStorage.setItem(this.#storageKey, JSON.stringify(this.#board));
            if (!this.#storageWritable) {
                this.#status('이 브라우저에 임시 저장돼요.');
            }
            this.#storageWritable = true;
        } catch {
            this.#storageWritable = false;
            this.#status('브라우저 저장이 제한됐어요. 파일로 내보내서 보관하세요.');
        }
    }
    #repaint = () => {
        this.#raf = 0;
        this.#ctx.clearRect(0, 0, WIDTH, HEIGHT);
        this.#ctx.lineWidth = 5;
        this.#ctx.lineCap = this.#ctx.lineJoin = 'round';
        const STROKES = this.#draft ? [...this.#current().strokes, this.#draft.stroke] : this.#current().strokes;
        for (const STROKE of STROKES) {
            this.#ctx.strokeStyle = COLORS[STROKE.color];
            for (const PATH of trace(STROKE)) {
                this.#ctx.beginPath();
                this.#ctx.moveTo(...PATH[0]);
                for (let i = 1; i < PATH.length; i++) {
                    this.#ctx.lineTo(...PATH[i]);
                }
                this.#ctx.stroke();
            }
        }
    };
    #schedulePaint() {
        if (!this.#raf) {
            this.#raf = requestAnimationFrame(this.#repaint);
        }
    }
    #thumbs() {
        this.#list.replaceChildren(
            ...this.#board.shots.map((shot, i) => {
                const LI = document.createElement('li');
                const BUTTON = document.createElement('button');
                const IMAGE = document.createElement('span');
                const LABEL = document.createElement('span');
                IMAGE.className = 'thumb';
                IMAGE.setAttribute('aria-hidden', 'true');
                IMAGE.innerHTML = sketchSvg(shot.strokes, shot.composition);
                LABEL.className = 'shot-label';
                LABEL.textContent = `${String(i + 1).padStart(2, '0')} · ${this.#memoLabel(shot)}`;
                BUTTON.type = 'button';
                BUTTON.setAttribute('aria-pressed', String(i === this.#selected));
                BUTTON.append(IMAGE, LABEL);
                BUTTON.onclick = () => this.#select(i);
                LI.append(BUTTON);
                return LI;
            }),
        );
    }
    #drawBlocking() {
        this.#blocking.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}">${compositionSvg(this.#current().composition, this.#tool === 'move' ? this.#activeProxy : -1)}</svg>`;
    }
    #setTool(next) {
        this.#tool = next;
        for (const ITEM of this.#toolButtons) {
            ITEM.setAttribute(
                'aria-pressed',
                String(ITEM.dataset.tool === this.#tool || Number(ITEM.dataset.color) === this.#color),
            );
        }
        this.#drawBlocking();
    }
    #showPresetPanel(open) {
        this.#presetPanel.hidden = !open;
        this.#presetButton.setAttribute('aria-expanded', String(open));
    }
    #syncComposition() {
        const COMPOSITION = this.#current().composition;
        const SPEC = COMPOSITION && SHOTS[COMPOSITION.preset];
        const PROXY = COMPOSITION?.subjects[this.#activeProxy];
        if (!COMPOSITION && this.#tool === 'move') {
            this.#setTool('pen');
        }
        this.#byId('preset-summary').textContent = SPEC
            ? `${SPEC.ko} · ${SPEC.look}`
            : '용어를 고르면 기본 구도가 잡혀요.';
        this.#presetButton.textContent = SPEC ? '숏 바꾸기' : '숏 고르기';
        this.#byId('proxy-tools').hidden = !COMPOSITION && !this.#previousLayouts.has(this.#current());
        this.#byId('add-proxy').hidden = this.#byId('background').hidden = !COMPOSITION;
        this.#byId('add-proxy').disabled = !COMPOSITION || COMPOSITION.subjects.length >= MAX_SUBJECTS;
        this.#byId('undo-layout').disabled = !this.#previousLayouts.has(this.#current());
        this.#byId('selected-proxy').hidden = !PROXY;
        this.#byId('background').setAttribute('aria-pressed', String(Boolean(COMPOSITION?.showBackground)));
        document.querySelector('[data-tool="move"]').hidden = !COMPOSITION;
        if (PROXY) {
            this.#byId('proxy-name').value = PROXY.name;
            this.#proxyLayer.value = PROXY.layer;
        }
        this.#drawBlocking();
    }
    #rememberLayout = () => {
        this.#previousLayouts.set(
            this.#current(),
            this.#current().composition ? structuredClone(this.#current().composition) : undefined,
        );
    };
    #layoutEdited() {
        this.#syncComposition();
        this.#thumbs();
        this.#save();
    }
    #applyPreset(preset) {
        this.#rememberLayout();
        this.#current().composition = preset ? makeComposition(preset) : undefined;
        this.#activeProxy = -1;
        this.#setTool(preset ? 'move' : 'pen');
        this.#showPresetPanel(false);
        this.#layoutEdited();
        this.#presetButton.focus({ preventScroll: true });
    }
    #resizeProxy(step) {
        const ITEM = this.#current().composition.subjects[this.#activeProxy];
        this.#rememberLayout();
        ITEM.scale = Math.max(0.35, Math.min(3.2, Math.round((ITEM.scale + step) * 100) / 100));
        this.#layoutEdited();
    }
    #memoLabel(shot) {
        return shot.beat.trim().split(/\r?\n/u, 1)[0].slice(0, 40) || '메모 없는 컷';
    }
    #render() {
        const AT_FIRST = this.#selected === 0;
        const AT_LAST = this.#selected === this.#board.shots.length - 1;
        this.#byId('active-title').textContent = `컷 ${String(this.#selected + 1).padStart(2, '0')}`;
        this.#byId('story').value = this.#board.title;
        this.#byId('left').disabled = this.#byId('prev').disabled = AT_FIRST;
        this.#byId('right').disabled = this.#byId('next').disabled = AT_LAST;
        this.#byId('add').disabled = this.#board.shots.length >= MAX_SHOTS;
        this.#byId('undo').disabled = this.#byId('clear').disabled = !this.#current().strokes.length;
        this.#memo.value = this.#current().beat;
        this.#syncComposition();
        this.#thumbs();
        this.#schedulePaint();
    }
    #select(index) {
        this.#draft = null;
        this.#placement = null;
        if (index !== this.#selected) {
            this.#activeProxy = -1;
            this.#showPresetPanel(false);
        }
        this.#selected = index;
        this.#render();
    }
    #commitEdit(index = this.#selected) {
        this.#select(index);
        this.#save();
    }
    #move(offset) {
        const NEXT = this.#selected + offset;
        if (NEXT < 0 || NEXT >= this.#board.shots.length) {
            return;
        }
        [this.#board.shots[NEXT], this.#board.shots[this.#selected]] = [
            this.#board.shots[this.#selected],
            this.#board.shots[NEXT],
        ];
        this.#commitEdit(NEXT);
    }
    #point(event) {
        const BOX = this.#canvas.getBoundingClientRect();
        function axis(fraction, extent) {
            return Math.round(Math.max(0, Math.min(1, fraction)) * extent);
        }
        return [
            axis((event.clientX - BOX.left) / BOX.width, WIDTH),
            axis((event.clientY - BOX.top) / BOX.height, HEIGHT),
        ];
    }
    #extend = (event) => {
        if (this.#placement?.id === event.pointerId) {
            const [X, Y] = this.#point(event);
            const DX = X - this.#placement.start[0],
                DY = Y - this.#placement.start[1];
            if (!this.#placement.moved) {
                if (Math.hypot(DX, DY) < 3) {
                    return;
                }
                this.#rememberLayout();
                this.#placement.moved = true;
            }
            this.#placement.item.x = Math.max(0, Math.min(WIDTH, this.#placement.x + DX));
            this.#placement.item.y = Math.max(0, Math.min(HEIGHT, this.#placement.y + DY));
            this.#drawBlocking();
            return;
        }
        if (this.#draft?.id !== event.pointerId) {
            return;
        }
        const POINTS = this.#draft.stroke.points;
        const P = this.#point(event);
        const LAST = POINTS.at(-1);
        if (Math.hypot(P[0] - LAST[0], P[1] - LAST[1]) < 2) {
            return;
        }
        if (this.#draft.stroke.tool === 'arrow' || POINTS.length >= MAX_POINTS) {
            POINTS[Math.max(1, POINTS.length - 1)] = P;
        } else {
            POINTS.push(P);
        }
        this.#schedulePaint();
    };
    #cancelPointer = (event) => {
        if (this.#placement?.id === event.pointerId) {
            this.#placement.item.x = this.#placement.x;
            this.#placement.item.y = this.#placement.y;
            this.#placement = null;
            this.#drawBlocking();
        }
        if (this.#draft?.id === event.pointerId) {
            this.#draft = null;
            this.#schedulePaint();
        }
    };
    #hasWork() {
        return Boolean(
            this.#board.title ||
            this.#board.shots.length > 1 ||
            Object.entries(this.#current()).some(([key, value]) => (key === 'strokes' ? value.length : value)),
        );
    }
    #replace(next) {
        if (this.#hasWork() && !confirm('현재 보드를 바꿀까요? 필요하면 먼저 파일로 내보내세요.')) {
            return false;
        }
        this.#board = next;
        this.#activeProxy = -1;
        this.#showPresetPanel(false);
        this.#commitEdit(0);
        return true;
    }
    #makeFile() {
        const TITLE = this.#board.title
            .trim()
            .replace(/[^\p{L}\p{N} _-]+/gu, '')
            .trim()
            .slice(0, 56);
        return new File([handoffHtml(this.#board)], `${TITLE || 'storyboard'}-컷노트.html`, { type: 'text/html' });
    }
    #download(file) {
        const URL_VALUE = URL.createObjectURL(file);
        const LINK = document.createElement('a');
        LINK.href = URL_VALUE;
        LINK.download = file.name;
        document.body.append(LINK);
        LINK.click();
        LINK.remove();
        setTimeout(() => URL.revokeObjectURL(URL_VALUE), 60000);
        this.#status('내보내기를 시작했어요. 받은 HTML을 AI나 팀원에게 첨부하세요.');
    }
}

new StoryboardEditorSession().start();
