const schedule = require('node-schedule');
const logger = require('../config/logger');
const { openBrowser, openLgPage, registerPonto } = require('./puppeteer');
const { getCollection } = require('./database');

const scheduledJobs = new Map();

function convertToBrasiliaTime(date) {
    return new Date(date.getTime() + (3 * 60 * 60 * 1000));
}

function formatDateToISO(date) {
    return date.toISOString();
}

function formatDateToBR(date) {
    const brDate = new Date(date.getTime() - (3 * 60 * 60 * 1000));
    const day = String(brDate.getDate()).padStart(2, '0');
    const month = String(brDate.getMonth() + 1).padStart(2, '0');
    const year = brDate.getFullYear();
    const hours = String(brDate.getHours()).padStart(2, '0');
    const minutes = String(brDate.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hours}:${minutes}`;
}

async function getActiveSchedules() {
    const schedules = [];
    for (const [scheduleId, job] of scheduledJobs.entries()) {
        const nextInvocation = job.nextInvocation();
        schedules.push({
            scheduleId,
            formattedBrDate: formatDateToBR(nextInvocation),
            scheduledDate: nextInvocation,
            createdAt: nextInvocation
        });
    }
    return schedules;
}

async function loadScheduledJobs() {
    try {
        const collection = await getCollection('schedules');
        const schedules = await collection.find({}).toArray();
        
        for (const scheduleInfo of schedules) {
            const job = await runClockSchedule(scheduleInfo);
            scheduledJobs.set(scheduleInfo.scheduleId, job);
            logger.info(`Loaded scheduled job: ${scheduleInfo.scheduleId} for ${scheduleInfo.scheduledDate}`);
        }
    } catch (error) {
        logger.error(`Error loading scheduled jobs: ${error.message}`);
    }
}

async function scheduleJob(scheduledDate, scheduleId) {
    try {
        const collection = await getCollection('schedules');
        
        let scheduleInfo = await collection.findOne({ scheduleId });
        if (!scheduleInfo) {
            scheduleInfo = {
                scheduleId,
                formattedBrDate: formatDateToBR(scheduledDate),
                scheduledDate,
                createdAt: new Date()
            }
            await collection.insertOne(scheduleInfo);
        }

        const job = await runClockSchedule(scheduleInfo);

        scheduledJobs.set(scheduleId, job);
        logger.info(`Scheduled job created: ${scheduleId} for ${scheduleInfo.formattedBrDate}`);
        return job;
    } catch (error) {
        logger.error(`Error scheduling job: ${error.message}`);
        throw error;
    }
}

async function runClockSchedule(scheduleInfo) {
    return schedule.scheduleJob(scheduleInfo.scheduledDate, async () => {
        logger.info(`Executing scheduled job: ${scheduleInfo.scheduleId}`);
        try {
            const browser = await openBrowser();
            const lgPage = await openLgPage(browser);
            await registerPonto(lgPage);
            await browser.close();
            logger.info(`Scheduled job completed: ${scheduleInfo.scheduleId}`);
        } catch (error) {
            logger.error(`Error executing scheduled job: ${error.message}`);
        } finally {
            await cancelJob(scheduleInfo.scheduleId);
        }
    });
}

async function cancelJob(scheduleId) {
    try {
        const job = scheduledJobs.get(scheduleId);
        if (job) {
            job.cancel();
            scheduledJobs.delete(scheduleId);
            
            const collection = await getCollection('schedules');
            await collection.deleteOne({ scheduleId });
            
            logger.info(`Scheduled job cancelled: ${scheduleId}`);
        }
        return true;
    } catch (error) {
        logger.error(`Error cancelling job: ${error.message}`);
        throw error;
    }
}

module.exports = {
    convertToBrasiliaTime,
    formatDateToISO,
    scheduleJob,
    cancelJob,
    loadScheduledJobs,
    getActiveSchedules
}; 