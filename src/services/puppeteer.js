const puppeteer = require('puppeteer');
const logger = require('../config/logger');
require('dotenv').config();

async function openBrowser() {
    const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    logger.info('Browser launched');
    return browser;
}

async function openLgPage(browser) {
    const page = await browser.newPage();

    await page.goto('https://login.lg.com.br/login/kainos');
    logger.info('Navigated to login page');

    await page.waitForSelector('button[data-id="aceitar-cookies"]');
    await page.click('button[data-id="aceitar-cookies"]');
    logger.info('Accepted cookies');

    await page.type('input[name="Login"]', process.env.LG_USERNAME);
    await page.click('span[class="login__botao-pronto"]');
    logger.info('Typed login');

    await page.waitForSelector('input[name="Senha"]');
    await page.type('input[name="Senha"]', process.env.LG_PASSWORD);
    logger.info('Typed password');

    await page.waitForSelector('button[class="login__botao-continuar btn btn-primary btn-block mt-4"]');
    await page.click('button[class="login__botao-continuar btn btn-primary btn-block mt-4"]');
    logger.info('Clicked continue');

    await page.waitForNavigation({ waitUntil: 'networkidle0' });

    return page;
}

async function registerPonto(lgPage) {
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
    await lgPage.goto('https://prd-aa1.lg.com.br/Autoatendimento/index.html#/funcao?id=1726&uid=-1457659511&tipo=0');
    await lgPage.waitForNavigation({ waitUntil: 'networkidle0' });

    const iframeElement = await lgPage.waitForSelector('iframe');
    const iframe = await iframeElement.contentFrame();
    await iframe.waitForNavigation({ waitUntil: 'networkidle0' });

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