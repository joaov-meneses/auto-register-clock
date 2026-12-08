const { setTimeout: delay } = require('node:timers/promises');

async function hitPoint(element, frame) {
    const point = await element.evaluate(button => {
        const rect = button.getBoundingClientRect();
        const left = Math.max(rect.left, 0);
        const right = Math.min(rect.right, innerWidth);
        const top = Math.max(rect.top, 0);
        const bottom = Math.min(rect.bottom, innerHeight);
        const x = (left + right) / 2;
        const y = (top + bottom) / 2;
        if (right <= left || bottom <= top || !button.contains(document.elementFromPoint(x, y))) return null;
        return { x, y };
    });

    let current = point;
    for (let owner = frame; current && owner.parentFrame(); owner = owner.parentFrame()) {
        const iframe = await owner.frameElement();
        if (!iframe) return null;
        try {
            current = await iframe.evaluate((node, child) => {
                const bounds = node.getBoundingClientRect();
                const x = bounds.left + (node.clientLeft + child.x) * (bounds.width / node.offsetWidth);
                const y = bounds.top + (node.clientTop + child.y) * (bounds.height / node.offsetHeight);
                return document.elementFromPoint(x, y) === node ? { x, y } : null;
            }, current);
        } finally {
            await iframe.dispose().catch(() => {});
        }
    }
    return current;
}

async function clickVerified(frame, findButton, { timeout = 12000 } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const element = await findButton(Math.max(1, deadline - Date.now())).catch(error => {
            if (error.name === 'TimeoutError') return null;
            throw error;
        });
        if (!element) break;

        try {
            await element.scrollIntoView();
            if (await hitPoint(element, frame)) {
                const receipt = await element.evaluateHandle(button => {
                    const state = { target: false, other: false };
                    const listener = event => {
                        if (!event.isTrusted) return;
                        if (event.composedPath().includes(button)) state.target = true;
                        else state.other = true;
                    };
                    window.addEventListener('click', listener, true);
                    return { state, cleanup: () => window.removeEventListener('click', listener, true) };
                });
                try {
                    await element.click();
                    const delivered = await receipt.evaluate(record => record.state);
                    if (delivered.target) return;
                    if (!delivered.other) throw new Error('O navegador não conseguiu verificar o destino do clique');
                } finally {
                    await receipt.evaluate(record => record.cleanup()).catch(() => {});
                    await receipt.dispose().catch(() => {});
                }
            }
        } finally {
            await element.dispose().catch(() => {});
        }
        await delay(200);
    }

    const error = new Error('O botão de ponto permaneceu indisponível ou coberto antes de receber o clique');
    error.code = 'CLOCK_CLICK_MISSED';
    throw error;
}

module.exports = { clickVerified };
