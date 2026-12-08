const { setTimeout: delay } = require('node:timers/promises');

const dialogSelector = '.sweet-alert.showSweetAlert, .swal2-popup, [role="alertdialog"], [role="dialog"][aria-modal="true"], dialog[open]';

function inspectClockDialogs(selector, { previous, kind, expected } = {}) {
    const visible = node => node && node.getClientRects().length && getComputedStyle(node).visibility === 'visible';
    let status = null;
    for (const root of document.querySelectorAll(selector)) {
        if (!visible(root)) continue;

        const message = [...root.querySelectorAll('h1, h2, h3, h4, p, .swal2-html-container')]
            .filter(visible).map(node => node.innerText.trim()).join(' ').trim();
        const text = (message || root.innerText).replace(/\s+/g, ' ').trim();
        if (!text) continue;

        const buttons = [...root.querySelectorAll('button')].filter(visible);
        const label = button => button.innerText.replace(/\s+/g, ' ').trim();
        const accepted = buttons.filter(button => /^(?:marcar ponto|registrar ponto|confirmar|sim|ok)$/i.test(label(button)));
        const cancel = buttons.some(button => /^cancelar$/i.test(label(button)));
        const error = visible(root.querySelector('.sa-error, .swal2-error')) || /\b(?:não|erro|falha|inválid[oa]|rejeitad[oa]|duplicad[oa]|anteriormente)\b|já.{0,16}(?:registrad|efetuad|realizad)/i.test(text);
        const pointText = /ponto|marcaç|registr/i.test(text);
        const prompt = /(?:confirma|deseja|tem certeza).*(?:ponto|marc|registr)/i.test(text);
        const success = (pointText && /sucesso|registrad[oa]|realizad[oa]|efetuad[oa]/i.test(text)) ||
            (visible(root.querySelector('.sa-success, .swal2-success')) && /^sucesso[.!]?$/i.test(text));

        let state;
        if (error && (pointText || /\bip\b|localiza|geolocaliza|hor[aá]rio|permiss[aã]o/i.test(text))) state = 'rejected';
        else if (!error && prompt && accepted.length === 1 && (cancel || /^(?:marcar ponto|registrar ponto|confirmar|sim)$/i.test(label(accepted[0])) || visible(root.querySelector('.sa-warning, .swal2-warning')))) state = 'confirm';
        else if (!error && success) state = 'success';
        else if (/^(?:aguarde|processando|registrando|carregando)\b/i.test(text)) state = 'progress';
        else state = 'unrecognized';

        const key = `${state}:${text}`;
        if (kind) {
            if (key !== expected || state !== kind) continue;
            const candidates = kind === 'confirm' ? accepted : buttons.filter(button => /^(?:ok|fechar)$/i.test(label(button)));
            return candidates.length === 1 && !candidates[0].matches(':disabled, [aria-disabled="true"]') ? candidates[0] : null;
        }
        if (key === previous) continue;
        if (state !== 'progress' && state !== 'unrecognized') return { key, state, text };
        status = { state };
    }
    return status;
}

function portalFrame(frame) {
    if (!frame.url().startsWith('https://')) return false;
    const { hostname } = new URL(frame.url());
    return hostname === 'lg.com.br' || hostname.endsWith('.lg.com.br');
}

async function waitForClockDialog(page, clockFrame, { previous, timeout = 45000 } = {}) {
    const deadline = Date.now() + timeout;
    let lastSeen;
    while (Date.now() < deadline) {
        const frames = [clockFrame, ...page.frames().filter(frame => frame !== clockFrame)].filter(portalFrame);
        const results = await Promise.all(frames.map(frame => frame.evaluate(inspectClockDialogs, dialogSelector, { previous }).catch(error => {
            if (/detached|execution context|Cannot find context/i.test(error.message)) return null;
            throw error;
        })));
        const index = results.findIndex(result => result?.key);
        if (index !== -1) return { ...results[index], frame: frames[index] };
        lastSeen = results.find(Boolean)?.state ?? lastSeen;
        await delay(250);
    }
    const context = lastSeen === 'progress' ? 'só exibiu carregamento' : lastSeen === 'unrecognized' ? 'exibiu um diálogo sem confirmação reconhecível' : 'não exibiu um diálogo';
    const error = new Error(`A LG ${context} dentro do tempo de espera`);
    error.code = 'CLOCK_DIALOG_TIMEOUT';
    throw error;
}

async function getClockDialogButton(dialog, timeout) {
    const options = { kind: dialog.state, expected: dialog.key };
    const handle = await dialog.frame.waitForFunction(inspectClockDialogs, { polling: 200, timeout }, dialogSelector, options);
    return handle.asElement();
}

module.exports = { waitForClockDialog, getClockDialogButton };
