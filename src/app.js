const express = require('express');
const swaggerUi = require('swagger-ui-express');
const swaggerConfig = require('./config/swagger');
const logger = require('./config/logger');
const routes = require('./routes/routes');
const { connect, close } = require('./services/database');
const { loadScheduledJobs } = require('./services/scheduler');
require('dotenv').config();

const app = express();
app.use(express.json());

app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerConfig));
app.use('/', routes);

// Error handling middleware
app.use((err, req, res, next) => {
    logger.error(`Unhandled error: ${err.message}`);
    res.status(500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 3000;

async function startServer() {
    try {
        await connect();
        await loadScheduledJobs();
        
        app.listen(PORT, () => {
            logger.info(`Server is running on port ${PORT}`);
        });
    } catch (error) {
        logger.error(`Error starting server: ${error.message}`);
        process.exit(1);
    }
}

process.on('SIGINT', async () => {
    logger.info('Shutting down server...');
    await close();
    process.exit(0);
});

startServer();

module.exports = app; 