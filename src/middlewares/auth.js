const logger = require('../config/logger');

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

module.exports = authMiddleware; 