const express = require('express');
const router = express.Router();
const logger = require('../config/logger');
const authMiddleware = require('../middlewares/auth');
const { openBrowser, openLgPage, registerPonto } = require('../services/puppeteer');
const { canRetryClockAttempt } = require('../services/clock-submission');
const { convertToBrasiliaTime, formatDateToISO, scheduleJob, cancelJob, getActiveSchedules, scheduleBulkJobs } = require('../services/scheduler');
const { isBRDateFormat, toAmericanFormat, generateReport } = require('../services/report');
const { v4: uuidv4 } = require('uuid');
const telegramService = require('../services/telegram');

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
router.post('/clock', authMiddleware, async (req, res) => {
    logger.info('Received POST /clock request');
    let browser;
    try {
        browser = await openBrowser();
        const maxAttempts = 5;
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            let lgPage;
            try {
                lgPage = await openLgPage(browser);
                await registerPonto(lgPage);
                break;
            } catch (error) {
                if (attempt === maxAttempts || !canRetryClockAttempt(error)) throw error;
                logger.warn(`Retry ${attempt}/${maxAttempts} failed for POST /clock request: ${error.message}`);
            } finally {
                await lgPage?.close().catch(() => {});
            }
        }
        res.status(200).json({ message: 'Clock-in registered successfully' });
    } catch (error) {
        logger.error(`Error on POST /clock: ${error.message}`);
        res.status(500).json({ error: 'Error registering clock-in' });
    } finally {
        await browser?.close().catch(error => logger.warn(`Could not close browser: ${error.message}`));
    }
});

/**
 * @swagger
 * /schedule:
 *   post:
 *     summary: Schedule clock-in/out
 *     description: This endpoint schedules the clock-in/out for the user.
 *     tags:
 *       - Schedule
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
 *                 localTime:
 *                   type: string
 *                   example: "20/03/2024 10:00:00"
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
router.post('/schedule', authMiddleware, async (req, res) => {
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
 * /schedules:
 *   get:
 *     summary: List all active schedules
 *     description: This endpoint returns a list of all active scheduled jobs.
 *     tags:
 *       - Schedule
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of active schedules
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   scheduleId:
 *                     type: string
 *                     example: "123e4567-e89b-12d3-a456-426614174000"
 *                   scheduledDate:
 *                     type: string
 *                     format: date-time
 *                     example: "2024-02-20T09:00:00.000Z"
 *                   createdAt:
 *                     type: string
 *                     format: date-time
 *                     example: "2024-02-19T15:30:00.000Z"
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
router.get('/schedules', authMiddleware, async (req, res) => {
    try {
        const schedules = await getActiveSchedules();
        res.status(200).json(schedules);
    } catch (error) {
        logger.error(`Error getting schedules: ${error.message}`);
        res.status(500).json({ error: 'Error getting schedules' });
    }
});

/**
 * @swagger
 * /schedule:
 *   delete:
 *     summary: Cancel scheduled clock-in/out
 *     description: This endpoint cancels a previously scheduled clock-in/out.
 *     tags:
 *       - Schedule
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               schedules:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     scheduleId:
 *                       type: string
 *     responses:
 *       200:
 *         description: Jobs cancelled successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                   example: Jobs cancelled successfully
 *       400:
 *         description: Bad request - Missing required fields
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Missing required fields: schedules"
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
router.delete('/schedule', authMiddleware, async (req, res) => {
    const { schedules } = req.body;
    logger.info(`Received DELETE /schedule request for schedules: ${JSON.stringify(schedules)}`);

    if (!Array.isArray(schedules)) {
        return res.status(400).json({ error: 'schedules must be an array' });
    }

    try {
        const results = await Promise.all(schedules.map(schedule => cancelJob(schedule.scheduleId)));
        const success = results.every(result => result === true);

        if (!success) {
            logger.warn(`Some jobs were not found for cancellation`);
            return res.status(404).json({ error: 'Some jobs were not found' });
        }

        logger.info(`Jobs cancelled successfully`);
        res.status(200).json({ message: 'Jobs cancelled successfully' });
    } catch (error) {
        logger.error(`Error cancelling jobs: ${error.message}`);
        res.status(500).json({ error: 'Error cancelling jobs' });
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
 *       - in: query
 *         name: sendTelegram
 *         schema:
 *           type: boolean
 *         required: false
 *         description: Whether to send the report to Telegram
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
router.get('/report', authMiddleware, async (req, res) => {
    let { startDate, endDate, sendTelegram } = req.query;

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

    if (!startDate || !endDate) {
        logger.warn('Invalid date format for report');
        return res.status(400).json({ error: 'Date format must be DD/MM/YYYY' });
    }

    try {
        const { report, reportText } = await generateReport(startDate, endDate);
        if (sendTelegram === 'true' || sendTelegram === true) {
            await telegramService.sendMessage(reportText, { parseMode: 'MarkdownV2' }).catch(error => {
                logger.error(`Falha ao enviar o relatório ao Telegram: ${error.message}`);
            });
        }
        res.status(200).json(report);
    } catch (error) {
        logger.error(`Error generating report: ${error.message}`);
        res.status(500).json({ error: 'Error generating report' });
    }
});

/**
 * @swagger
 * /schedule/bulk:
 *   post:
 *     summary: Create multiple schedule jobs for a date range
 *     tags: [Schedule]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - startDate
 *               - endDate
 *               - enableWeekends
 *               - enableRandomTimes
 *               - dailyWorkingHours
 *             properties:
 *               startDate:
 *                 type: string
 *                 format: date
 *                 example: "19/05/2025"
 *                 description: Start date in DD/MM/YYYY format
 *               endDate:
 *                 type: string
 *                 format: date
 *                 example: "15/06/2025"
 *                 description: End date in DD/MM/YYYY format
 *               enableWeekends:
 *                 type: boolean
 *                 example: false
 *                 description: Whether to enable scheduling on weekends
 *               enableRandomTimes:
 *                 type: boolean
 *                 example: true
 *                 description: Whether to generate random times within the working hours
 *               dailyWorkingHours:
 *                 type: string
 *                 example: "09:36"
 *                 description: Daily working hours in HH:mm format
 *               blackList:
 *                 type: array
 *                 items:
 *                   type: string
 *                 example: ["26/05", "27/05", "28/05", "29/05", "30/05"]
 *                 description: List of dates to exclude from scheduling in DD/MM format
 *     responses:
 *       200:
 *         description: Successfully created bulk schedules
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Bulk scheduling completed successfully"
 *                 scheduledJobs:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       scheduleId:
 *                         type: string
 *                         example: "123e4567-e89b-12d3-a456-426614174000"
 *                       date:
 *                         type: string
 *                         format: date-time
 *                         example: "2025-05-19T09:36:00.000Z"
 *       400:
 *         description: Bad request - Missing required fields
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Missing required fields: startDate, endDate"
 *       500:
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: false
 *                 message:
 *                   type: string
 *                   example: "Error message"
 */
router.post('/schedule/bulk', authMiddleware, async (req, res) => {
    try {
        const scheduleData = req.body;

        const requiredFields = ['startDate', 'endDate', 'enableWeekends', 'enableRandomTimes', 'dailyWorkingHours'];
        const missingFields = requiredFields.filter(field => scheduleData[field] === undefined);

        if (missingFields.length > 0) {
            return res.status(400).json({
                success: false,
                message: `Missing required fields: ${missingFields.join(', ')}`
            });
        }

        const result = await scheduleBulkJobs(scheduleData);
        res.json(result);
    } catch (error) {
        logger.error(`Error in bulk schedule endpoint: ${error.message}`);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

module.exports = router;
