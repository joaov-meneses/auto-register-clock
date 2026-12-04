const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const { setTimeout: delay } = require('node:timers/promises');
const logger = require('../config/logger');
const { readClockRecords } = require('./clock-records');
require('dotenv').config();

puppeteer.use(StealthPlugin());

const loginUrl = 'https://login.lg.com.br/login/kainos';
const pontoUrl = 'https://prd-aa1.lg.com.br/Autoatendimento/index.html#/funcao?id=1726&uid=-1457659511&tipo=0';
const loginOrigin = new URL(loginUrl).origin;
const pontoOrigin = new URL(pontoUrl).origin;
const stepTimeout = 30000;

const cookieButton = 'button[data-id="aceitar-cookies"]';
const loginInput = 'input[id="Login"]';
const nextButton = 'span.login__botao-pronto';
const passwordInput = 'input[name="Senha"]';
const loginButton = '#form0 .login__operacoes button';
const clockPanel = '#bodyApp .marcacao-ponto-root .ponto';
const clockCheckbox = `${clockPanel} .margin-top-15 label > span`;
const clockButton = `${clockPanel} > button`;
const activeDialog = '#bodyApp .sweet-alert.showSweetAlert.visible';
const confirmButton = `${activeDialog} .sa-button-container button.confirm, ${activeDialog} .sa-button-container > div > button`;
const clockDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });

function attachPageDiagnostics(page) {
    page.on('requestfailed', request => {
        const failure = request.failure()?.errorText;
        if (failure === 'net::ERR_ABORTED') return;

        const { origin, pathname } = new URL(request.url());
        logger.warn(`Request failed: ${request.method()} ${origin}${pathname} ${failure ?? 'unknown error'}`);
    });
    page.on('pageerror', error => {
        logger.warn(`Page error: ${error?.message ?? 'no details from browser'}`);
    });
}

async function openBrowser({ executablePath = process.env.PUPPETEER_EXECUTABLE_PATH, headless = true } = {}) {
    const browser = await puppeteer.launch({
        headless,
        ...(executablePath && { executablePath }),
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled'
        ]
    });
    logger.info('Browser launched');
    return browser;
}

async function runStep(name, action) {
    try {
        return await action();
    } catch (error) {
        throw new Error(`${name}: ${error?.message ?? 'erro sem detalhes'}`, { cause: error });
    }
}

async function actionable(frame, selector, timeout = stepTimeout) {
    const element = await waitForActionable(frame, selector, timeout);
    await element.dispose();
}

async function waitForActionable(frame, selector, timeout = stepTimeout) {
    const handle = await frame.waitForFunction(css => {
        const elements = [...document.querySelectorAll(css)].filter(element => {
            const bounds = element.getBoundingClientRect();
            return bounds.width > 0 && bounds.height > 0 &&
                getComputedStyle(element).visibility === 'visible' &&
                !element.matches(':disabled, [aria-disabled="true"]');
        });
        return elements.length === 1 ? elements[0] : false;
    }, { timeout }, selector);
    return handle.asElement();
}

async function clickActionable(frame, selector, timeout) {
    const element = await waitForActionable(frame, selector, timeout);
    try {
        await element.click();
    } finally {
        await element.dispose();
    }
}

function assertLoginOrigin(page) {
    if (new URL(page.url()).origin !== loginOrigin) {
        throw new Error('O formulário de login redirecionou para uma origem inesperada');
    }
}

function portalTarget(target, loginTarget) {
    if (target.type() !== 'page' || (target !== loginTarget && target.opener() !== loginTarget)) return false;
    if (!target.url().startsWith('https://')) return false;
    const url = new URL(target.url());
    return url.origin !== loginOrigin &&
        (url.hostname === 'lg.com.br' || url.hostname.endsWith('.lg.com.br'));
}

async function openLgPage(browser) {
    const username = process.env.LG_USERNAME;
    const password = process.env.LG_PASSWORD;
    if (!username || !password) {
        const error = new Error('Configure LG_USERNAME e LG_PASSWORD');
        error.code = 'CLOCK_AUTH_UNCONFIRMED';
        throw error;
    }

    const page = await browser.newPage();
    attachPageDiagnostics(page);
    await runStep('Abrir formulário da LG', async () => {
        await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: stepTimeout });
        await actionable(page, loginInput);
        assertLoginOrigin(page);

        const cookieVisible = await page.evaluate(selector => {
            const button = document.querySelector(selector);
            return Boolean(button?.getClientRects().length && getComputedStyle(button).visibility === 'visible');
        }, cookieButton);
        if (cookieVisible) await page.click(cookieButton);

        await page.type(loginInput, username);
        await actionable(page, nextButton);
        await page.click(nextButton);
        await actionable(page, passwordInput);
        assertLoginOrigin(page);
        await page.type(passwordInput, password);
        await actionable(page, loginButton);
    });

    try {
        assertLoginOrigin(page);
        const loginTarget = page.target();
        const [target] = await Promise.all([
            browser.waitForTarget(candidate => portalTarget(candidate, loginTarget), { timeout: stepTimeout }),
            page.click(loginButton)
        ]);
        const activePage = await target.page();
        if (!activePage) throw new Error('A página de destino foi fechada');
        if (activePage !== page) attachPageDiagnostics(activePage);
        logger.info('LG login reached the portal');
        return activePage;
    } catch (cause) {
        const error = new Error('A LG não abriu a página esperada após o envio do login. Verifique se houve erro de autenticação ou uma etapa adicional.', { cause });
        error.code = 'CLOCK_AUTH_UNCONFIRMED';
        throw error;
    }
}

async function openPontoPage(lgPage) {
    await lgPage.goto(pontoUrl, { waitUntil: 'networkidle2' });

    const iframeElement = await lgPage.waitForSelector('iframe');
    const iframe = await iframeElement.contentFrame();

    await delay(5000);

    logger.info('Navigated to ponto page');
    const pontoPage = lgPage;
    return { pontoPage, iframe };
}

async function findClockFrame(page) {
    const deadline = Date.now() + stepTimeout;
    while (Date.now() < deadline) {
        for (const frame of page.frames()) {
            if (frame === page.mainFrame() || !frame.url().startsWith('https://')) continue;
            const { hostname } = new URL(frame.url());
            if (hostname !== 'lg.com.br' && !hostname.endsWith('.lg.com.br')) continue;

            const panel = await frame.$(clockPanel).catch(error => {
                if (/detached|execution context|Cannot find context/i.test(error.message)) return null;
                throw error;
            });
            if (panel) {
                await panel.dispose();
                return frame;
            }
        }
        await delay(200);
    }
    throw new Error('O formulário de ponto não apareceu em um iframe da LG');
}

async function preparePonto(lgPage) {
    await runStep('Abrir tela de ponto', async () => {
        const response = await lgPage.goto(pontoUrl, { waitUntil: 'domcontentloaded', timeout: stepTimeout });
        if (response && response.status() >= 400) throw new Error(`LG respondeu HTTP ${response.status()}`);
        if (new URL(lgPage.url()).origin !== pontoOrigin) throw new Error('A LG redirecionou para fora do portal de ponto');
    });
    const frame = await runStep('Localizar formulário de ponto', () => findClockFrame(lgPage));
    await runStep('Localizar a caixa de seleção do ponto', () => actionable(frame, clockCheckbox));
    return frame;
}

async function readDialog(frame, previousText) {
    const dialog = await frame.waitForFunction((selector, previous) => {
        const element = document.querySelector(selector);
        const visible = node => node && node.getClientRects().length && getComputedStyle(node).visibility === 'visible' && getComputedStyle(node).display !== 'none';
        if (!visible(element)) return false;

        const text = [...element.querySelectorAll('h2, p')].filter(visible).map(node => node.textContent.trim()).join(' ').trim();
        const error = Boolean(visible(element.querySelector('.sa-icon.sa-error')));
        const warning = Boolean(visible(element.querySelector('.sa-icon.sa-warning')));
        const success = Boolean(visible(element.querySelector('.sa-icon.sa-success')));
        if (text === previous || (!error && !warning && !success && (!text || /^(?:aguarde|processando|registrando|carregando)\b/i.test(text)))) return false;

        const buttons = [...element.querySelectorAll('button')].filter(visible);
        const hasCancel = buttons.some(button => /^cancelar$/i.test(button.textContent.trim()));
        const markAction = buttons.some(button => /^marcar ponto$/i.test(button.textContent.trim()));
        return { text, error, warning, success, hasCancel, markAction };
    }, { timeout: stepTimeout }, activeDialog, previousText);
    try {
        return await dialog.jsonValue();
    } finally {
        await dialog.dispose();
    }
}

async function readRecordsInNewPage(lgPage, date) {
    const reportPage = await lgPage.browserContext().newPage();
    try {
        return await readClockRecords(reportPage, date);
    } finally {
        await reportPage.close().catch(() => {});
    }
}

function hasNewRecord(before, after) {
    // Two distinct clock events can share the same timestamp.
    const remaining = [...after];
    for (const record of before) {
        const index = remaining.indexOf(record);
        if (index === -1) return false;
        remaining.splice(index, 1);
    }
    return remaining.length === 1 && before.every(record => Date.parse(record) <= Date.parse(remaining[0]));
}

function rejectionReason(text) {
    if (/\bip\b|endere[cç]o de rede/i.test(text)) return 'A LG recusou a batida por restrição de IP';
    if (/localiza|geolocaliza|permiss[aã]o/i.test(text)) return 'A LG recusou a batida por localização ou permissão';
    if (/duplicad|já.{0,16}registrad|anteriormente/i.test(text)) return 'A LG informou que o ponto já consta no espelho';
    if (/hor[aá]rio|intervalo/i.test(text)) return 'A LG recusou a batida por horário ou intervalo';
    return 'A LG exibiu um erro ao registrar o ponto';
}

async function registerPonto(lgPage) {
    const frame = await preparePonto(lgPage);
    await runStep('Selecionar a opção de ponto', () => frame.click(clockCheckbox));
    await runStep('Aguardar o botão de ponto', () => actionable(frame, clockButton));

    const date = clockDate.format(new Date());
    const before = process.env.CONTRACT_ID ? await readRecordsInNewPage(lgPage, date).catch(() => {
        logger.warn('Espelho de ponto indisponível antes do envio');
        return null;
    }) : null;
    let phase = 'enviar a batida';
    try {
        // Depois do clique, perder a resposta não prova que a LG descartou o registro.
        await clickActionable(frame, clockButton);
        logger.info('Registro enviado pela tela de ponto');
        phase = 'aguardar a resposta da LG';
        let dialog = await readDialog(frame);
        const asksForConfirmation = /(?:confirm|deseja|tem certeza).*(?:ponto|marc|registr)/i.test(dialog.text);
        if (!dialog.error && asksForConfirmation && (dialog.warning || dialog.hasCancel || dialog.markAction)) {
            phase = 'confirmar o registro solicitado pela LG';
            await clickActionable(frame, confirmButton);
            phase = 'aguardar o resultado da confirmação';
            dialog = await readDialog(frame, dialog.text);
        }
        const negativeText = /\b(?:não|erro|falha|inválid[oa]|rejeitad[oa]|duplicad[oa]|anteriormente)\b|já.{0,16}registrad/i.test(dialog.text);
        const positiveText = /(?:ponto|marcaç|registro).*(?:sucesso|registrad[oa]|realizad[oa])/i.test(dialog.text);
        if (dialog.error || negativeText) {
            const error = new Error(rejectionReason(dialog.text));
            error.code = 'CLOCK_SUBMISSION_REJECTED';
            throw error;
        }
        if (dialog.warning || !(dialog.success || positiveText)) {
            throw new Error('A LG não exibiu uma confirmação inequívoca da batida');
        }
    } catch (cause) {
        if (cause?.code === 'CLOCK_SUBMISSION_REJECTED') throw cause;
        if (before && date === clockDate.format(new Date())) {
            for (let attempt = 0; attempt < 2; attempt += 1) {
                const after = await readRecordsInNewPage(lgPage, date).catch(() => null);
                if (after && hasNewRecord(before, after)) {
                    logger.info('Batida confirmada pelo espelho de ponto da LG');
                    return;
                }
                if (attempt === 0) await delay(1500);
            }
        }
        const error = new Error(`A LG não confirmou a batida ao ${phase}. Confira o espelho de ponto antes de repetir.`, { cause });
        error.code = 'CLOCK_SUBMISSION_UNCERTAIN';
        throw error;
    }

    logger.info('Confirmed ponto');
    await clickActionable(frame, confirmButton, 2000).catch(() => logger.warn('Could not close the clock confirmation dialog'));
}

async function verifyPonto(lgPage) {
    const frame = await preparePonto(lgPage);
    const button = await frame.waitForSelector(clockButton, { visible: true, timeout: stepTimeout });
    await button.dispose();
    logger.info('Tela de ponto verificada. Nenhum botão de registro foi acionado.');
}

module.exports = {
    openBrowser,
    openLgPage,
    registerPonto,
    openPontoPage,
    verifyPonto
};
