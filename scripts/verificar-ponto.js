const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { openBrowser, openLgPage, verifyPonto } = require('../src/services/puppeteer');

function edgeExecutable() {
    if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA];
    return roots.filter(Boolean)
        .map(root => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
        .find(existsSync);
}

async function main() {
    const executablePath = edgeExecutable();
    if (!executablePath) throw new Error('Defina PUPPETEER_EXECUTABLE_PATH com o executável do Microsoft Edge');
    const browser = await openBrowser({ executablePath, headless: false });
    try {
        const page = await openLgPage(browser);
        await verifyPonto(page);
        console.log('Tela de ponto disponível. Nenhuma batida foi enviada.');
    } finally {
        await browser.close();
    }
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
