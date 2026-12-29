import assert from 'node:assert/strict';

export async function exerciseActionHints(page) {
    const RESULT = await page.evaluate(async () => {
        const { ActionHints: HINTS } = await import('/dist/hud.js');
        const ROOT = document.createElement('div');
        const CAPTION = document.createElement('div');
        const PREVIOUS = document.createElement('em');
        ROOT.append(PREVIOUS);
        CAPTION.textContent = 'original';
        const HINT = new HINTS({
            root: ROOT,
            caption: CAPTION,
            actions: [
                { id: 'a', key: 'A' },
                { id: 'b', key: 'B' },
            ],
            describe: (context, id) => context + id,
            describeContext: (context) => context ?? 'start',
            pendingText: 'waiting',
            emptyText: 'first action',
        });
        const EMPTY = [CAPTION.textContent, ROOT.textContent, ROOT.childElementCount];
        HINT.update('one');
        const FIRST = ROOT.firstChild;
        const WATCH = new MutationObserver(() => {});
        WATCH.observe(ROOT, { subtree: true, characterData: true, attributes: true, childList: true });
        HINT.update('one');
        const WRITES = WATCH.takeRecords().length;
        WATCH.disconnect();
        HINT.update('one', 'b');
        const WAIT = [ROOT.querySelector('.pending').textContent, FIRST.textContent];
        HINT.update('<br>', 'a');
        const SWAP = [
            ROOT.querySelector('.pending').textContent,
            ROOT.lastChild.textContent,
            ROOT.querySelectorAll('br').length,
        ];
        HINT.update('<br>');
        const CLEARED = ROOT.querySelector('.pending') === null && FIRST.textContent === 'A<br>a';
        HINT.update(null, 'a');
        const RESET = [CAPTION.textContent, ROOT.textContent, ROOT.childElementCount];
        HINT.update('two');
        const REUSED = ROOT.firstChild === FIRST;
        HINT.dispose();
        HINT.dispose();
        return {
            empty: EMPTY,
            writes: WRITES,
            wait: WAIT,
            swap: SWAP,
            cleared: CLEARED,
            reset: RESET,
            reused: REUSED,
            restored: ROOT.firstChild === PREVIOUS && CAPTION.textContent === 'original',
        };
    });
    assert.deepEqual(RESULT, {
        empty: ['start', 'first action', 0],
        writes: 0,
        wait: ['Bwaiting', 'Aonea'],
        swap: ['Awaiting', 'B<br>b', 0],
        cleared: true,
        reset: ['start', 'first action', 0],
        reused: true,
        restored: true,
    });
    return RESULT;
}
