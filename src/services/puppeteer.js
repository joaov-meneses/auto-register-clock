const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const { setTimeout: delay } = require('node:timers/promises');
const logger = require('../config/logger');
const { readClockRecords } = require('./clock-records');
const { useClockService } = require('./clock-submission');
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
const clockDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
let clockInProgress = false;

function attachPageDiagnostics(page) {
    page.on('response', response => {
        const request = response.request();
        if (request.method() !== 'POST') return;

        const url = new URL(response.url());
        if (url.hostname === 'prd-pt1.lg.com.br' && /\/api\/Marcacao\//i.test(url.pathname)) {
            logger.info(`API de marcação da LG respondeu HTTP ${response.status()}`);
        }
    });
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
            if (new URL(frame.url()).origin !== 'https://prd-pt1.lg.com.br') continue;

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

async function preparePonto(lgPage, contractId) {
    await runStep('Abrir tela de ponto', async () => {
        const response = await lgPage.goto(pontoUrl, { waitUntil: 'domcontentloaded', timeout: stepTimeout });
        if (response && response.status() >= 400) throw new Error(`LG respondeu HTTP ${response.status()}`);
        if (new URL(lgPage.url()).origin !== pontoOrigin) throw new Error('A LG redirecionou para fora do portal de ponto');
    });
    const frame = await runStep('Localizar formulário de ponto', () => findClockFrame(lgPage));
    await runStep('Validar o contrato e a opção Home Office no formulário', async () => {
        const ready = await frame.waitForFunction(useClockService, { timeout: stepTimeout }, clockPanel, contractId, false);
        await ready.dispose();
    });
    return frame;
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

function clockError(code, message, cause) {
    const error = new Error(message, { cause });
    error.code = code;
    return error;
}

async function registerPonto(lgPage) {
    if (clockInProgress) throw clockError('CLOCK_BUSY', 'Já existe uma batida do AutoClock em andamento');
    const contractId = process.env.CONTRACT_ID;
    if (!contractId) throw clockError('CLOCK_AUTH_UNCONFIRMED', 'Configure CONTRACT_ID para validar o contrato da LG');

    clockInProgress = true;
    try {
        const frame = await preparePonto(lgPage, contractId);
        const date = clockDate.format(new Date());
        const before = await runStep('Consultar o espelho de ponto antes do envio', () => readRecordsInNewPage(lgPage, date));
        if (date !== clockDate.format(new Date())) throw new Error('A data mudou antes do envio da batida');

        let result;
        try {
            result = await frame.evaluate(useClockService, clockPanel, contractId, true, stepTimeout);
        } catch (cause) {
            throw clockError('CLOCK_SUBMISSION_UNCERTAIN', 'A sessão da LG foi interrompida durante o envio. Confira o espelho antes de repetir.', cause);
        }
        if (result === false) throw new Error('O formulário ou o contrato da LG mudou antes do envio');
        if (result?.sessionExpired || result?.status === 401) {
            throw clockError('CLOCK_AUTH_UNCONFIRMED', 'A LG encerrou a sessão durante a batida. Confira o espelho antes de repetir.');
        }
        if ([400, 403, 422].includes(result?.status)) {
            throw clockError('CLOCK_SUBMISSION_REJECTED', `A LG recusou o registro de ponto (HTTP ${result.status}).`);
        }
        if (!result?.accepted) {
            throw clockError('CLOCK_SUBMISSION_UNCERTAIN', 'A LG não confirmou o envio da batida. Confira o espelho antes de repetir.');
        }

        for (const interval of [0, 2000, 4000, 7000]) {
            if (interval) await delay(interval);
            const after = await readRecordsInNewPage(lgPage, date).catch(() => null);
            if (after && hasNewRecord(before, after)) {
                logger.info('Batida aceita pela API e confirmada pelo espelho de ponto da LG');
                return;
            }
        }
        throw clockError('CLOCK_SUBMISSION_UNCERTAIN', 'A LG aceitou o envio, mas a batida não apareceu no espelho. Confira antes de repetir.');
    } finally {
        clockInProgress = false;
    }
}

async function verifyPonto(lgPage) {
    const contractId = process.env.CONTRACT_ID;
    if (!contractId) throw new Error('Configure CONTRACT_ID para validar o contrato da LG');
    await preparePonto(lgPage, contractId);
    await readRecordsInNewPage(lgPage, clockDate.format(new Date()));
    logger.info('Formulário, contrato e espelho de ponto verificados em modo leitura.');
}

module.exports = {
    openBrowser,
    openLgPage,
    registerPonto,
    openPontoPage,
    verifyPonto
};
