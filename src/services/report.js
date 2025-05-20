const logger = require('../config/logger');
const { openBrowser, openLgPage, openPontoPage } = require('./puppeteer');

function isBRDateFormat(dateStr) {
    return /^\d{2}\/\d{2}\/\d{4}$/.test(dateStr);
}

function toAmericanFormat(dateStr) {
    if (!dateStr) return null;
    const [day, month, year] = dateStr.split('/');
    if (!day || !month || !year) return null;
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

function parseLocalDate(dateStr) {
    const [year, month, day] = dateStr.split('-').map(Number);
    return new Date(year, month - 1, day);
}

function getWeekDay(dateStr) {
    const days = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const date = parseLocalDate(dateStr);
    return days[date.getDay()];
}

function msToHHMM(ms) {
    const h = Math.floor(ms / 1000 / 60 / 60);
    const m = Math.floor((ms / 1000 / 60) % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function sumWorkedHours(times, returnMs = false) {
    let totalMs = 0;
    for (let i = 0; i < times.length - 1; i += 2) {
        const inTime = new Date(times[i]);
        const outTime = new Date(times[i + 1]);
        totalMs += outTime - inTime;
    }
    const totalHours = Math.floor(totalMs / 1000 / 60 / 60);
    const totalMinutes = Math.floor((totalMs / 1000 / 60) % 60);
    const text = `${String(totalHours).padStart(2, '0')}:${String(totalMinutes).padStart(2, '0')}`;
    if (returnMs) return { text, ms: totalMs };
    return text;
}

async function generateReport(startDate, endDate) {
    const browser = await openBrowser();
    try {
        logger.info(`Generating report from ${startDate} to ${endDate}`);

        const dates = [];
        const start = parseLocalDate(startDate);
        const end = parseLocalDate(endDate);
        for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
            const yyyy = date.getFullYear();
            const mm = String(date.getMonth() + 1).padStart(2, '0');
            const dd = String(date.getDate()).padStart(2, '0');
            dates.push(`${yyyy}-${mm}-${dd}`);
        }
        logger.info(`Generated dates array with ${dates.length} dates`);

        let lgPage = await openLgPage(browser);
        const { pontoPage } = await openPontoPage(lgPage);

        let daysInfo = {};
        let totalWorkedMs = 0;
        let businessDays = 0;
        let businessHours = 0;
        let reportText = '';
        const businessWeekDays = [1, 2, 3, 4, 5]; // Seg a Sex

        for (const date of dates) {
            await pontoPage.goto(`https://prd-pt1.lg.com.br/autoatendimento/api/Marcacao/MarcacoesDoDia/${process.env.CONTRACT_ID}/${date}`);
            await pontoPage.waitForSelector('body > pre');
            const stringDatesArray = await pontoPage.$eval('body > pre', el => el.textContent);
            const times = JSON.parse(stringDatesArray);
            const weekDay = getWeekDay(date);
            const brDate = date.split('-').reverse().join('/');
            const jsDate = parseLocalDate(date);
            const isBusinessDay = businessWeekDays.includes(jsDate.getDay());
            let valid = true;
            let clocks = times.map(t => {
                const d = new Date(t);
                return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            });
            let worked = '';
            if (!times.length) {
                reportText += `\n\n*${brDate} \\(${weekDay}\\):* Sem batida`;
                valid = true;
            } else if (times.length % 2 !== 0) {
                reportText += `\n\n*${brDate} \\(${weekDay}\\):* Batidas incompletas`;
                valid = false;
            } else {
                const total = sumWorkedHours(times, true);
                worked = total.text;
                totalWorkedMs += total.ms;
                reportText += `\n\n*${brDate} \\(${weekDay}\\):*\n\n🧑‍💻 *Horas trabalhadas no dia:* ${worked}\n`;
                valid = true;
            }
            if (clocks.length) {
                for (let i = 0; i < clocks.length; i++) {
                    const type = i % 2 === 0 ? `E${Math.floor(i / 2) + 1}` : `S${Math.ceil(i / 2)}`;
                    reportText += `\n*${i + 1}\\. ${clocks[i]}* \\-\\> ${type}`;
                }
            }
            daysInfo[brDate] = {
                weekDay,
                valid,
                clocksQuantity: clocks.length,
                clocks: clocks.join(', ')
            };
            if (isBusinessDay) {
                businessDays++;
                businessHours += 8;
            }
        }

        const totalBusinessMs = businessHours * 60 * 60 * 1000;
        let negativeMs = totalBusinessMs - totalWorkedMs;
        if (negativeMs < 0) negativeMs = 0;

        const workedHours = msToHHMM(totalWorkedMs);
        const negativeHours = msToHHMM(negativeMs);
        const period = `${dates[0].split('-').reverse().join('/')} \\- ${dates[dates.length - 1].split('-').reverse().join('/')}`;
        const daysQuantity = dates.length;
        const periodBusinessDays = businessDays;
        const periodBusinesshours = businessHours;

        reportText = `📊 *Relatório de Batidas no Período*\n\n📅 *Período:* ${period}\n📆 *Dias no período:* ${daysQuantity}\n📈 *Dias úteis:* ${periodBusinessDays}\n⏰ *Horas úteis:* ${periodBusinesshours}\n\n🧑‍💻 *Horas trabalhadas:* ${workedHours}\n⚠️ *Horas negativas:* ${negativeHours}\n\n📝 *Detalhamento:*${reportText}`;

        const invalidDays = Object.entries(daysInfo)
            .filter(([_, info]) => info.valid === false)
            .map(([date, _]) => date);

        await browser.close();
        logger.info('Browser closed');

        const report = {
            period,
            daysQuantity,
            periodBusinessDays,
            invalidDaysQuantity: invalidDays.length,
            periodBusinesshours,
            workedHours,
            negativeHours,
            days: daysInfo
        }

        return { report, reportText };

    } catch (error) {
        await browser.close();
        throw error;
    }
}

module.exports = {
    isBRDateFormat,
    toAmericanFormat,
    generateReport
}; 