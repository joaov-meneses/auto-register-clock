const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const logger = require('../config/logger');
require('dotenv').config();

puppeteer.use(StealthPlugin());

function attachPageDiagnostics(page) {
    page.on('requestfailed', request => {
        const failure = request.failure();
        logger.error(`Request failed: ${request.method()} ${request.url()} ${failure ? failure.errorText : 'unknown error'}`);
    });
    page.on('pageerror', error => {
        logger.error(`Page error: ${error.message}`);
    });
}

async function openBrowser() {
    const browser = await puppeteer.launch({
        headless: false,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-blink-features=AutomationControlled'
        ]
    });
    logger.info('Browser launched');
    return browser;
}

async function openLgPage(browser) {
    const page = await browser.newPage();
    attachPageDiagnostics(page);

    await page.goto('https://login.lg.com.br/login/kainos');
    logger.info('Navigated to login page');

    try {

        await page.waitForSelector('button[data-id="aceitar-cookies"]');
        await page.click('button[data-id="aceitar-cookies"]');
        logger.info('Accepted cookies');

    } catch (error) {
        logger.warn('No cookies acceptance button found');
    }

    await page.type('input[id="Login"]', process.env.LG_USERNAME);
    await page.click('span[class="login__botao-pronto"]');
    logger.info('Typed login');

    await page.waitForSelector('input[name="Senha"]');
    await page.type('input[name="Senha"]', process.env.LG_PASSWORD);
    logger.info('Typed password');

    await page.waitForSelector('#form0 > div.login__operacoes > p > button');
    await Promise.all([
        page.waitForNavigation({ waitUntil: 'networkidle2' }),
        page.click('#form0 > div.login__operacoes > p > button')
    ]);
    logger.info('Clicked continue');

    const pages = await browser.pages();
    const activePage = pages[pages.length - 1] || page;
    if (activePage !== page) {
        attachPageDiagnostics(activePage);
        logger.info('Switched to new page after login');
    }
    return activePage;
}

async function registerPonto(lgPage) {
    await new Promise(resolve => setTimeout(resolve, 10000));

    const { iframe } = await openPontoPage(lgPage);

    await iframe.waitForSelector('#bodyApp > div > div > div > div > div > div.marcacao-ponto-root.ng-scope > div > div.ponto > div.margin-top-15.justify-center-content.display-flex.ng-scope > label > span');
    await iframe.click('#bodyApp > div > div > div > div > div > div.marcacao-ponto-root.ng-scope > div > div.ponto > div.margin-top-15.justify-center-content.display-flex.ng-scope > label > span');
    logger.info('Clicked ponto checkbox');

    await iframe.waitForSelector('#bodyApp > div > div > div > div > div > div.marcacao-ponto-root.ng-scope > div > div.ponto > button');
    await iframe.click('#bodyApp > div > div > div > div > div > div.marcacao-ponto-root.ng-scope > div > div.ponto > button');
    logger.info('Clicked ponto button');

    await iframe.waitForSelector('#bodyApp > div.sweet-alert.showSweetAlert.visible > div.sa-button-container > div > button');
    await iframe.click('#bodyApp > div.sweet-alert.showSweetAlert.visible > div.sa-button-container > div > button');
    logger.info('Confirmed ponto');

    await new Promise(resolve => setTimeout(resolve, 5000));
}

async function openPontoPage(lgPage) {
    await lgPage.goto('https://prd-aa1.lg.com.br/Autoatendimento/index.html#/funcao?id=1726&uid=-1457659511&tipo=0', { waitUntil: 'networkidle2' });

    const iframeElement = await lgPage.waitForSelector('iframe');
    const iframe = await iframeElement.contentFrame();

    await new Promise(resolve => setTimeout(resolve, 5000));

    logger.info('Navigated to ponto page');
    const pontoPage = lgPage;
    return { pontoPage, iframe };
}

module.exports = {
    openBrowser,
    openLgPage,
    registerPonto,
    openPontoPage
}; 
