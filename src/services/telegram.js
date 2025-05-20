const axios = require('axios');
const logger = require('../config/logger');

class TelegramService {
    constructor() {
        this.botToken = process.env.TELEGRAM_BOT_TOKEN;
        this.chatId = process.env.TELEGRAM_CHAT_ID;
        this.baseUrl = `https://api.telegram.org/bot${this.botToken}`;
    }

    async sendMessage(message) {
        try {
            const response = await axios.post(`${this.baseUrl}/sendMessage`, {
                chat_id: this.chatId,
                text: message,
                parse_mode: 'MarkdownV2'
            });

            logger.info('Message sent successfully to Telegram');
            return response.data;
        } catch (error) {
            logger.error(`Error sending message to Telegram: ${error.message}`);
            throw error;
        }
    }
}

module.exports = new TelegramService(); 