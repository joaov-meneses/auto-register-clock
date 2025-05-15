const schedule = require('node-schedule');
const logger = require('../config/logger');
const { openBrowser, openLgPage, registerPonto } = require('./puppeteer');

const scheduledJobs = new Map();

function convertToBrasiliaTime(date) {
    const brasiliaDate = new Date(date);
    brasiliaDate.setHours(brasiliaDate.getHours() + 3);
    return brasiliaDate;
}

function formatDateToISO(date) {
    return date.toISOString();
}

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

module.exports = {
    convertToBrasiliaTime,
    formatDateToISO,
    scheduleJob,
    cancelJob
}; 