const schedule = require('node-schedule');
const logger = require('../config/logger');
const { openBrowser, openLgPage, registerPonto } = require('./puppeteer');
const { getCollection } = require('./database');
const { v4: uuidv4 } = require('uuid');
const telegramService = require('../services/telegram');

const scheduledJobs = new Map();
let noSchedulesMessageSent = false;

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
        if (!job) {
            logger.warn(`Scheduled job is null for scheduleId: ${scheduleId}`);
            continue;
        }
        const nextInvocation = job.nextInvocation();
        if (!nextInvocation) {
            logger.warn(`No nextInvocation for scheduleId: ${scheduleId}`);
            continue;
        }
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
            if (job) {
                scheduledJobs.set(scheduleInfo.scheduleId, job);
                logger.info(`Loaded scheduled job: ${scheduleInfo.scheduleId} for ${scheduleInfo.scheduledDate}`);
            } else {
                logger.warn(`Skipped loading job (null) for scheduleId: ${scheduleInfo.scheduleId}`);
            }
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
                formattedBrDate: scheduledDate.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
                scheduledDate,
                createdAt: new Date()
            }
            await collection.insertOne(scheduleInfo);
        }

        const job = await runClockSchedule(scheduleInfo);

        scheduledJobs.set(scheduleId, job);
        noSchedulesMessageSent = false;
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
        let notification;
        try {
            const collection = await getCollection('schedules');
            const existingSchedule = await collection.findOne({ scheduleId: scheduleInfo.scheduleId });
            if (!existingSchedule) {
                logger.warn(`Schedule not found in DB, skipping execution: ${scheduleInfo.scheduleId}`);
                return;
            }
            const maxAttempts = 5;
            for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
                let browser;
                try {
                    browser = await openBrowser();
                    const lgPage = await openLgPage(browser);
                    await registerPonto(lgPage);
                    break;
                } catch (error) {
                    if (attempt === maxAttempts || error?.code === 'CLOCK_SUBMISSION_UNCERTAIN' || error?.code === 'CLOCK_SUBMISSION_REJECTED' || error?.code === 'CLOCK_AUTH_UNCONFIRMED') {
                        throw error;
                    }
                    logger.warn(`Retry ${attempt}/${maxAttempts} failed for schedule ${scheduleInfo.scheduleId}: ${error?.message ?? 'erro sem detalhes'}`);
                } finally {
                    if (browser) {
                        await browser.close().catch(error => logger.warn(`Could not close browser: ${error.message}`));
                    }
                }
                await new Promise(resolve => setTimeout(resolve, attempt * 1000));
            }

            notification = `✅ Ponto registrado com sucesso: ${scheduleInfo.formattedBrDate}`;
            logger.info(`Scheduled job completed: ${scheduleInfo.scheduleId}`);
        } catch (error) {
            const message = error?.message ?? 'erro sem detalhes';
            notification = `❌ Erro ao registrar ponto (${scheduleInfo.formattedBrDate}): ${message}`;
            logger.error(`Error executing scheduled job: ${message}`);
        } finally {
            if (notification) {
                try {
                    await telegramService.sendMessage(notification);
                } catch (error) {
                    logger.error(`Falha ao enviar o aviso do agendamento ${scheduleInfo.scheduleId}: ${error.message}`);
                }
            }
            await cancelJob(scheduleInfo.scheduleId).catch(() => {}); // cancelJob já registra o erro.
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

            await notifyWhenNoSchedulesRemain(collection);
        }
        return true;
    } catch (error) {
        logger.error(`Error cancelling job: ${error.message}`);
        throw error;
    }
}

async function notifyWhenNoSchedulesRemain(collection) {
    const remainingSchedules = await collection.countDocuments({});
    if (scheduledJobs.size > 0 || remainingSchedules > 0 || noSchedulesMessageSent) {
        return;
    }

    noSchedulesMessageSent = true;
    try {
        await telegramService.sendMessage('Nao ha mais agendamentos para executar');
    } catch (error) {
        logger.error(`Error sending no schedules remaining message: ${error.message}`);
    }
}

function parseDate(dateStr) {
    const [day, month, year] = dateStr.split('/');
    return new Date(year, month - 1, day);
}

function isWeekend(date) {
    const day = date.getDay();
    return day === 0 || day === 6;
}

function isBlacklisted(date, blackList) {
    const dayMonth = `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;
    return blackList.includes(dayMonth);
}


function calculateWorkingHours(entry1, exit1, entry2, exit2) {
    const firstPeriod = (new Date(exit1) - new Date(entry1)) / (1000 * 60 * 60);
    const secondPeriod = (new Date(exit2) - new Date(entry2)) / (1000 * 60 * 60);
    return firstPeriod + secondPeriod;
}

function generateDailySchedule(date, dailyWorkingHours, enableRandomTimes) {
    const [targetHours, targetMinutes] = dailyWorkingHours.split(':').map(Number);
    const targetTotalMinutes = targetHours * 60 + targetMinutes;

    const dateStr = date.toISOString().split('T')[0];

    if (enableRandomTimes) {
        let attempts = 0;
        const maxAttempts = 10;

        while (attempts < maxAttempts) {
            const firstEntryHour = 8 + Math.floor(Math.random() * 2);
            const firstEntryMinute = Math.floor(Math.random() * 30);

            const firstEntry = new Date(`${dateStr}T${String(firstEntryHour).padStart(2, '0')}:${String(firstEntryMinute).padStart(2, '0')}:00`);
            firstEntry.setHours(firstEntry.getHours() + 3);

            const firstPeriodMinutes = Math.floor(targetTotalMinutes * 0.4);
            const firstExit = new Date(firstEntry.getTime() + firstPeriodMinutes * 60000);

            const lunchBreak = 60 + Math.floor(Math.random() * 30);
            const secondEntry = new Date(firstExit.getTime() + lunchBreak * 60000);

            const secondPeriodMinutes = targetTotalMinutes - firstPeriodMinutes;
            const secondExit = new Date(secondEntry.getTime() + secondPeriodMinutes * 60000);

            const totalWorkingHours = calculateWorkingHours(firstEntry, firstExit, secondEntry, secondExit);
            const totalWorkingMinutes = totalWorkingHours * 60;

            if (Math.abs(totalWorkingMinutes - targetTotalMinutes) <= 10) {
                logger.info(`Generated schedule with ${totalWorkingMinutes} minutes (target: ${targetTotalMinutes})`);
                return [firstEntry, firstExit, secondEntry, secondExit];
            }

            attempts++;
        }

        logger.warn(`Could not generate exact working hours after ${maxAttempts} attempts, using default schedule`);
        return generateDefaultSchedule(dateStr);
    } else {
        return generateDefaultSchedule(dateStr);
    }
}

function generateDefaultSchedule(dateStr) {
    const firstEntry = new Date(`${dateStr}T09:00:00`);
    firstEntry.setHours(firstEntry.getHours() + 3);
    const firstExit = new Date(`${dateStr}T12:00:00`);
    firstExit.setHours(firstExit.getHours() + 3);
    const secondEntry = new Date(`${dateStr}T13:00:00`);
    secondEntry.setHours(secondEntry.getHours() + 3);
    const secondExit = new Date(`${dateStr}T18:00:00`);
    secondExit.setHours(secondExit.getHours() + 3);

    return [firstEntry, firstExit, secondEntry, secondExit];
}

async function scheduleBulkJobs(scheduleData) {
    try {
        const startDate = parseDate(scheduleData.startDate);
        const endDate = parseDate(scheduleData.endDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        if (endDate < today) {
            throw new Error('End date cannot be in the past');
        }

        const actualStartDate = startDate < today ? today : startDate;
        const scheduledJobs = [];

        for (let date = new Date(actualStartDate); date <= endDate; date.setDate(date.getDate() + 1)) {
            if (!scheduleData.enableWeekends && isWeekend(date)) {
                continue;
            }

            if (isBlacklisted(date, scheduleData.blackList)) {
                continue;
            }

            const [firstEntry, firstExit, secondEntry, secondExit] = generateDailySchedule(
                date,
                scheduleData.dailyWorkingHours,
                scheduleData.enableRandomTimes
            );

            const scheduleId1 = uuidv4();
            const scheduleId2 = uuidv4();
            const scheduleId3 = uuidv4();
            const scheduleId4 = uuidv4();

            scheduleJob(firstEntry, scheduleId1);
            scheduleJob(firstExit, scheduleId2);
            scheduleJob(secondEntry, scheduleId3);
            scheduleJob(secondExit, scheduleId4);

            scheduledJobs.push(
                {
                    scheduleId: scheduleId1,
                    date: firstEntry.toISOString(),
                    type: 'entry'
                },
                {
                    scheduleId: scheduleId2,
                    date: firstExit.toISOString(),
                    type: 'exit'
                },
                {
                    scheduleId: scheduleId3,
                    date: secondEntry.toISOString(),
                    type: 'entry'
                },
                {
                    scheduleId: scheduleId4,
                    date: secondExit.toISOString(),
                    type: 'exit'
                }
            );

            logger.info(`Bulk schedule created for date: ${date.toISOString()}`);
        }

        return {
            success: true,
            message: 'Bulk scheduling completed successfully',
            scheduledJobs
        };
    } catch (error) {
        logger.error(`Error in bulk scheduling: ${error.message}`);
        throw error;
    }
}

module.exports = {
    convertToBrasiliaTime,
    formatDateToISO,
    scheduleJob,
    cancelJob,
    loadScheduledJobs,
    getActiveSchedules,
    scheduleBulkJobs
}; 
