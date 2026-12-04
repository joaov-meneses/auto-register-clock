const axios = require('axios');
const logger = require('../config/logger');

class TelegramService {
    constructor() {
        this.botToken = process.env.TELEGRAM_BOT_TOKEN;
        this.chatId = process.env.TELEGRAM_CHAT_ID;
        this.baseUrl = `https://api.telegram.org/bot${this.botToken}`;
    }

    async sendMessage(message, { parseMode } = {}) {
        if (!this.botToken || !this.chatId) {
            throw new Error('Configuração do Telegram incompleta');
        }

        try {
            const response = await axios.post(`${this.baseUrl}/sendMessage`, {
                chat_id: this.chatId,
                text: message,
                ...(parseMode && { parse_mode: parseMode })
            }, { timeout: 10000 });

            logger.info('Message sent successfully to Telegram');
            return response.data;
        } catch (error) {
            const status = error.response?.status;
            // Axios inclui a URL com o token e o corpo da requisição no erro original.
            throw new Error(Number.isInteger(status)
                ? `Telegram rejeitou o aviso (HTTP ${status})`
                : 'Falha de comunicação com o Telegram');
        }
    }
}

module.exports = new TelegramService();
