const recordsOrigin = 'https://prd-pt1.lg.com.br';

async function readClockRecords(page, date) {
    const contractId = process.env.CONTRACT_ID;
    if (!contractId) throw new Error('Contrato da LG não configurado');

    const url = `${recordsOrigin}/autoatendimento/api/Marcacao/MarcacoesDoDia/${encodeURIComponent(contractId)}/${date}`;
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 8000 });
    if (!response?.ok() || new URL(page.url()).origin !== recordsOrigin) {
        throw new Error('A LG não retornou o espelho de ponto');
    }

    const pre = await page.waitForSelector('body > pre', { timeout: 3000 });
    try {
        const records = JSON.parse(await pre.evaluate(element => element.textContent));
        if (!Array.isArray(records) || records.some(value => typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) {
            throw new Error('A LG retornou um espelho de ponto inválido');
        }
        return records;
    } finally {
        await pre.dispose();
    }
}

module.exports = { readClockRecords };
