const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const { setTimeout: delay } = require('node:timers/promises');
const logger = require('../config/logger');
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
const confirmButton = `${activeDialog} .sa-button-container button.confirm`;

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
    const ready = await frame.waitForFunction(css => {
        const elements = document.querySelectorAll(css);
        if (elements.length !== 1) return false;
        const element = elements[0];
        const bounds = element.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0 &&
            getComputedStyle(element).visibility === 'visible' &&
            !element.matches(':disabled, [aria-disabled="true"]');
    }, { timeout }, selector);
    await ready.dispose();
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

async function readDialog(frame, selector) {
    const dialog = await frame.waitForSelector(selector, { visible: true, timeout: stepTimeout });
    try {
        return await dialog.evaluate(element => {
            const visible = node => node && node.getClientRects().length && getComputedStyle(node).visibility === 'visible' && getComputedStyle(node).display !== 'none';
            const text = [...element.querySelectorAll('h2, p')].map(node => node.textContent.trim()).join(' ');
            return {
                text,
                error: Boolean(visible(element.querySelector('.sa-icon.sa-error'))),
                warning: Boolean(visible(element.querySelector('.sa-icon.sa-warning'))),
                success: Boolean(visible(element.querySelector('.sa-icon.sa-success')))
            };
        });
    } finally {
        await dialog.dispose();
    }
}

async function waitForNextDialog(frame, previousText) {
    const changed = await frame.waitForFunction((selector, text) => {
        const current = document.querySelector(selector);
        if (!current) return false;
        const nextText = [...current.querySelectorAll('h2, p')].map(node => node.textContent.trim()).join(' ').trim();
        return nextText && nextText !== text.trim();
    }, { timeout: stepTimeout }, activeDialog, previousText);
    await changed.dispose();
    return readDialog(frame, activeDialog);
}

async function registerPonto(lgPage) {
    const frame = await preparePonto(lgPage);
    await runStep('Selecionar a opção de ponto', () => frame.click(clockCheckbox));
    await runStep('Aguardar o botão de ponto', () => actionable(frame, clockButton));

    try {
        // A partir daqui, uma falha de resposta não prova que a LG descartou o clique.
        await frame.click(clockButton);
        let dialog = await readDialog(frame, activeDialog);
        if (dialog.warning && /(?:confirm|deseja|tem certeza).*(?:ponto|marcaç|registro)/i.test(dialog.text)) {
            await actionable(frame, confirmButton);
            await frame.click(confirmButton);
            dialog = await waitForNextDialog(frame, dialog.text);
        }
        const negativeText = /\b(?:não|erro|falha|inválid[oa]|rejeitad[oa]|duplicad[oa]|anteriormente)\b|já.{0,16}registrad/i.test(dialog.text);
        const positiveText = /(?:ponto|marcaç|registro).*(?:sucesso|registrad[oa]|realizad[oa])/i.test(dialog.text);
        if (dialog.error || dialog.warning || negativeText || !(dialog.success || positiveText)) {
            throw new Error('A LG não exibiu uma confirmação inequívoca da batida');
        }
    } catch (cause) {
        const error = new Error('A batida pode ter sido enviada, mas a LG não confirmou. Confira o espelho de ponto antes de repetir.', { cause });
        error.code = 'CLOCK_SUBMISSION_UNCERTAIN';
        throw error;
    }

    logger.info('Confirmed ponto');
    await frame.click(confirmButton).catch(() => logger.warn('Could not close the clock confirmation dialog'));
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
