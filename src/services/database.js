const { MongoClient } = require('mongodb');
const logger = require('../config/logger');
require('dotenv').config();

const url = process.env.MONGODB_URI;
const dbName = 'auto-register-clock';

let client;
let db;

async function connect() {
    try {
        client = await MongoClient.connect(url);
        db = client.db(dbName);
        logger.info('Connected to MongoDB');
        return db;
    } catch (error) {
        logger.error(`MongoDB connection error: ${error.message}`);
        throw error;
    }
}

async function close() {
    if (client) {
        await client.close();
        logger.info('MongoDB connection closed');
    }
}

async function getCollection(collectionName) {
    if (!db) {
        await connect();
    }
    return db.collection(collectionName);
}

module.exports = {
    connect,
    close,
    getCollection
}; 