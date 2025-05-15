const express = require('express');
const winston = require('winston');
const puppeteer = require('puppeteer');
const swaggerUi = require('swagger-ui-express');
const swaggerJsdoc = require('swagger-jsdoc');
const schedule = require('node-schedule');
const { v4: uuidv4 } = require('uuid');
require('dotenv').config();

const app = express();
app.use(express.json());

const scheduledJobs = new Map();

const swaggerOptions = {
    definition: {
        openapi: '3.0.0',
        info: {
            title: 'Automatic Clock-in API',
            version: '1.0.0',
            description: 'API to automatically register clock-in/out',
        },
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT',
                },
            },
        },
        security: [{ bearerAuth: [] }],
    },
    apis: ['./index.js'],
};
const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message }) => {
            return `${timestamp} [${level.toUpperCase()}]: ${message}`;
        })
    ),
    transports: [
        new winston.transports.Console(),
        new winston.transports.File({ filename: 'app.log' })
    ]
});

function authMiddleware(req, res, next) {
    const authHeader = req.headers['authorization'];
    if (!authHeader) {
        logger.warn('No Authorization header');
        return res.status(401).json({ error: 'Unauthorized' });
    }
    const token = authHeader.split(' ')[1];
    if (!token || token !== process.env.TOKEN) {
        logger.warn('Invalid or missing token');
        return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
}

/**
 * @swagger
 * /clock:
 *   post:
 *     summary: Automatically register clock-in/out
 *     description: This endpoint registers the clock-in/out for the user.
 *     tags:
 *       - Clock
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Clock-in registered successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Clock-in registered successfully
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Unauthorized
 *       500:
 *         description: Error registering clock-in
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Error registering clock-in
 */
app.post('/clock', authMiddleware, async (req, res) => {
    logger.info('Received POST /clock request');
    try {
        const browser = await openBrowser();
        const lgPage = await openLgPage(browser);
        await registerPonto(lgPage);
        await lgPage.close();
        await browser.close();
        logger.info('Clock page closed');

        res.status(200).json({ message: 'Clock-in registered successfully' });
    } catch (error) {
        logger.error(`Error on POST /clock: ${error.message}`);
        res.status(500).json({ error: 'Error registering clock-in' });
    }
});

/**
 * @swagger
 * /schedule:
 *   post:
 *     summary: Schedule clock-in/out
 *     description: This endpoint schedules the clock-in/out for the user.
 *     tags:
 *       - Clock
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               timestamp:
 *                 type: string
 *                 format: date-time
 *                 description: The date and time when the clock-in/out should be executed
 *     responses:
 *       200:
 *         description: Clock-in scheduled successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Clock-in scheduled successfully
 *                 scheduledTime:
 *                   type: string
 *                   format: date-time
 *                   example: "2024-03-20T10:00:00Z"
 *                 scheduleId:
 *                   type: string
 *                   example: "2024-03-20T10:00:00Z"
 *       400:
 *         description: Invalid timestamp
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Invalid timestamp
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Unauthorized
 *       500:
 *         description: Error scheduling clock-in
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Error scheduling clock-in
 */
app.post('/schedule', authMiddleware, async (req, res) => {
    logger.info('Received POST /schedule request');
    try {
        const { timestamp } = req.body;

        if (!timestamp) {
            logger.error('No timestamp provided in request');
            return res.status(400).json({ error: 'Timestamp is required' });
        }

        const scheduledDate = new Date(timestamp);
        
        if (isNaN(scheduledDate.getTime())) {
            logger.error('Invalid timestamp provided');
            return res.status(400).json({ error: 'Invalid timestamp format' });
        }

        const brasiliaDate = convertToBrasiliaTime(scheduledDate);
        
        if (brasiliaDate < new Date()) {
            logger.error('Attempted to schedule in the past');
            return res.status(400).json({ error: 'Cannot schedule in the past' });
        }

        const scheduleId = uuidv4();
        const job = await scheduleJob(brasiliaDate, scheduleId);

        logger.info(`Clock-in/out scheduled for ${brasiliaDate.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`);
        res.status(200).json({
            message: 'Clock-in/out scheduled successfully',
            scheduledTime: formatDateToISO(brasiliaDate),
            scheduleId: scheduleId,
            localTime: brasiliaDate.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
        });
    } catch (error) {
        logger.error(`Error scheduling clock-in/out: ${error.message}`);
        res.status(500).json({ error: 'Error scheduling clock-in/out' });
    }
});

/**
 * @swagger
 * /schedule/{scheduleId}:
 *   delete:
 *     summary: Cancel scheduled clock-in/out
 *     description: This endpoint cancels a previously scheduled clock-in/out.
 *     tags:
 *       - Clock
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: scheduleId
 *         required: true
 *         schema:
 *           type: string
 *         description: The ID of the scheduled job to cancel
 *     responses:
 *       200:
 *         description: Job cancelled successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Job cancelled successfully
 *       404:
 *         description: Job not found
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Job not found
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Unauthorized
 */
app.delete('/schedule/:scheduleId', authMiddleware, async (req, res) => {
    const { scheduleId } = req.params;
    logger.info(`Received DELETE /schedule/${scheduleId} request`);

    try {
        const success = await cancelJob(scheduleId);
        if (!success) {
            logger.warn(`Job ${scheduleId} not found for cancellation`);
            return res.status(404).json({ error: 'Job not found' });
        }

        logger.info(`Job ${scheduleId} cancelled successfully`);
        res.status(200).json({ message: 'Job cancelled successfully' });
    } catch (error) {
        logger.error(`Error cancelling job ${scheduleId}: ${error.message}`);
        res.status(500).json({ error: 'Error cancelling job' });
    }
});

/**
 * @swagger
 * /report:
 *   get:
 *     summary: Generate date range report
 *     description: This endpoint generates a report for the specified date range.
 *     tags:
 *       - Report
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: startDate
 *         schema:
 *           type: string
 *           format: date
 *         required: false
 *         description: Start date for the report (DD/MM/YYYY). Defaults to today if not provided.
 *       - in: query
 *         name: endDate
 *         schema:
 *           type: string
 *           format: date
 *         required: false
 *         description: End date for the report (DD/MM/YYYY). Defaults to today if not provided.
 *     responses:
 *       200:
 *         description: Report generated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 period:
 *                   type: string
 *                   example: 11/05/2025 - 14/05/2025
 *                 daysQuantity:
 *                   type: integer
 *                   example: 4
 *                 periodBusinessDays:
 *                   type: integer
 *                   example: 2
 *                 invalidDaysQuantity:
 *                   type: integer
 *                   example: 1
 *                 periodBusinesshours:
 *                   type: integer
 *                   example: 16
 *                 workedHours:
 *                   type: string
 *                   example: 14:30
 *                 negativeHours:
 *                   type: string
 *                   example: 01:30
 *                 days:
 *                   type: object
 *                   additionalProperties:
 *                     type: object
 *                     properties:
 *                       weekDay:
 *                         type: string
 *                         example: Seg
 *                       valid:
 *                         type: boolean
 *                         example: true
 *                       clocksQuantity:
 *                         type: integer
 *                         example: 4
 *                       clocks:
 *                         type: string
 *                         example: 09:00, 12:00, 13:00, 18:00
 *                 report:
 *                   type: string
 *                   example: |
 *                     Período: 11/05/2025 - 14/05/2025
 *                     Dias no período: 4
 *                     Dias úteis: 2
 *                     Horas úteis: 16
 *                     Horas trabalhadas: 14:30
 *                     Horas negativas: 01:30
 *                     
 *                     11/05/2025 (Dom): Sem batida
 *                     12/05/2025 (Seg): 08:00
 *                     09:00 - Entrada 1
 *                     12:00 - Saída 1
 *                     13:00 - Entrada 2
 *                     18:00 - Saída 2
 *                     13/05/2025 (Ter): 08:00
 *                     09:00 - Entrada 1
 *                     12:00 - Saída 1
 *                     13:00 - Entrada 2
 *                     18:00 - Saída 2
 *                     14/05/2025 (Qua): Batidas incompletas
 *                     09:00 - Entrada 1
 *                     12:00 - Saída 1
 *                     13:00 - Entrada 2
 *                     18:00 - Saída 2
 *       400:
 *         description: Invalid parameters
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Date format must be DD/MM/YYYY
 *       401:
 *         description: Unauthorized
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: Unauthorized
 */
app.get('/report', authMiddleware, async (req, res) => {
    let { startDate, endDate } = req.query;

    function isBRDateFormat(dateStr) {
        return /^\d{2}\/\d{2}\/\d{4}$/.test(dateStr);
    }

    if (!startDate && !endDate) {
        const today = new Date();
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const dd = String(today.getDate()).padStart(2, '0');
        startDate = `${yyyy}-${mm}-${dd}`;
        endDate = `${yyyy}-${mm}-${dd}`;
    } else {
        if ((startDate && !isBRDateFormat(startDate)) || (endDate && !isBRDateFormat(endDate))) {
            logger.warn('Invalid startDate format for report');
            return res.status(400).json({ error: 'Date format must be DD/MM/YYYY' });
        }
        startDate = toAmericanFormat(startDate);
        endDate = toAmericanFormat(endDate);
    }

    function toAmericanFormat(dateStr) {
        if (!dateStr) return null;
        const [day, month, year] = dateStr.split('/');
        if (!day || !month || !year) return null;
        return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }

    if (!startDate || !endDate) {
        logger.warn('Invalid date format for report');
        return res.status(400).json({ error: 'Date format must be DD/MM/YYYY' });
    }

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

    const browser = await openBrowser();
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
            reportText += `${brDate} (${weekDay}): Sem batida\n`;
            valid = true;
        } else if (times.length % 2 !== 0) {
            reportText += `${brDate} (${weekDay}): Batidas incompletas\n`;
            valid = false;
        } else {
            const total = sumWorkedHours(times, true);
            worked = total.text;
            totalWorkedMs += total.ms;
            reportText += `${brDate} (${weekDay}): ${worked}\n`;
            valid = true;
        }
        if (clocks.length) {
            for (let i = 0; i < clocks.length; i++) {
                const tipo = i % 2 === 0 ? `Entrada ${Math.floor(i / 2) + 1}` : `Saída ${Math.ceil(i / 2)}`;
                reportText += `${clocks[i]} - ${tipo}\n`;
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
    // Calcular horas negativas
    const totalBusinessMs = businessHours * 60 * 60 * 1000;
    let negativeMs = totalBusinessMs - totalWorkedMs;
    if (negativeMs < 0) negativeMs = 0;
    function msToHHMM(ms) {
        const h = Math.floor(ms / 1000 / 60 / 60);
        const m = Math.floor((ms / 1000 / 60) % 60);
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
    const workedHours = msToHHMM(totalWorkedMs);
    const negativeHours = msToHHMM(negativeMs);
    const period = `${dates[0].split('-').reverse().join('/')} - ${dates[dates.length - 1].split('-').reverse().join('/')}`;
    const daysQuantity = dates.length;
    const periodBusinessDays = businessDays;
    const periodBusinesshours = businessHours;
    // Texto final
    reportText = `Período: ${period}\nDias no período: ${daysQuantity}\nDias úteis: ${periodBusinessDays}\nHoras úteis: ${periodBusinesshours}\nHoras trabalhadas: ${workedHours}\nHoras negativas: ${negativeHours}\n\n` + reportText;

    const invalidDays = Object.entries(daysInfo)
        .filter(([_, info]) => info.valid === false)
        .map(([date, _]) => date);

    await browser.close();
    logger.info('Browser closed');

    res.status(200).json({
        period,
        daysQuantity,
        periodBusinessDays,
        invalidDaysQuantity: invalidDays.length,
        periodBusinesshours,
        workedHours,
        negativeHours,
        days: daysInfo,
        report: reportText
    });
});

async function scheduleJob(scheduledDate, scheduleId) {
    const job = schedule.scheduleJob(scheduledDate, async () => {
        logger.info(`Executing scheduled clock-in/out at ${scheduledDate}`);
        try {
            const browser = await openBrowser();
            const lgPage = await openLgPage(browser);
            await registerPonto(lgPage);
            await lgPage.close();
            await browser.close();
            logger.info('Scheduled clock-in/out completed successfully');
        } catch (error) {
            logger.error(`Error executing scheduled clock-in/out: ${error.message}`);
        } finally {
            scheduledJobs.delete(scheduleId);
        }
    });

    scheduledJobs.set(scheduleId, job);
    return job;
}

async function cancelJob(scheduleId) {
    const job = scheduledJobs.get(scheduleId);
    if (!job) {
        return false;
    }

    job.cancel();
    scheduledJobs.delete(scheduleId);
    return true;
}

async function openBrowser() {
    const browser = await puppeteer.launch({
        //executablePath: '/usr/bin/chromium',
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

    await page.type('input[name="Login"]', process.env.CPF);
    await page.click('span[class="login__botao-pronto"]');
    logger.info('Typed login');

    await page.waitForSelector('input[name="Senha"]');
    await page.type('input[name="Senha"]', process.env.SENHA);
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
    const pontoPage = lgPage
    return { pontoPage, iframe };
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

/**
 * Função utilitária para somar horas entre pares de batidas
 */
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

function convertToBrasiliaTime(date) {
    const brasiliaDate = new Date(date);
    brasiliaDate.setHours(brasiliaDate.getHours() + 3);
    return brasiliaDate;
}

function formatDateToISO(date) {
    return date.toISOString();
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    logger.info(`Server running on port ${PORT}`);
});