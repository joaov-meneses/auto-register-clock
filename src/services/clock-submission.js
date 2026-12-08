async function useClockService(panelSelector, contractId, submit, timeout) {
    const panel = document.querySelector(panelSelector);
    const button = panel?.querySelector('button[ng-click="confirmarMarcacao()"]');
    const homeOffice = panel?.querySelector('input[ng-model="marcacaoPonto.marcacaoComLocalizacao"]');
    if (location.origin !== 'https://prd-pt1.lg.com.br' || !button?.getClientRects().length ||
        button.matches(':disabled, [aria-disabled="true"]') || !homeOffice || homeOffice.disabled ||
        !window.angular || typeof window.EhMobileApp !== 'function' || window.EhMobileApp()) return false;

    const element = window.angular.element(button);
    const scope = element.scope();
    const contract = scope?.colaboradores?.[scope.slickCurrentIndex]?.id;
    if (!scope?.clock || typeof scope.confirmarMarcacao !== 'function' || !scope.habilitaLocalizacaoMarcacao ||
        !scope.marcacaoPonto || contract == null || String(contract).toLowerCase() !== contractId.toLowerCase()) return false;

    const service = element.injector()?.get('marcacaoPontoService');
    if (typeof service?.marcarPontoWeb_MPA !== 'function') return false;
    if (!submit) return true;

    // O fluxo anterior marcava a opção Home Office antes de enviar.
    const model = { MarcacaoComLocalizacao: true, EhMobileApp: false, IdContrato: contract };
    const { latitude, longitude } = scope.marcacaoPonto;
    if (latitude != null && longitude != null) {
        model.Latitude = latitude;
        model.Longitude = longitude;
    }

    let timer;
    try {
        const expiry = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout); });
        const response = await Promise.race([service.marcarPontoWeb_MPA(model), expiry]);
        return { accepted: Boolean(response?.item1) };
    } catch (error) {
        return {
            accepted: false,
            status: Number.isInteger(error?.status) ? error.status : null,
            sessionExpired: error?.data?.message === 'SessaoExpirada' || error?.data?.exceptionMessage === 'ID Sessão inválido',
        };
    } finally {
        clearTimeout(timer);
    }
}

function canRetryClockAttempt(error) {
    return !['CLOCK_SUBMISSION_UNCERTAIN', 'CLOCK_SUBMISSION_REJECTED', 'CLOCK_AUTH_UNCONFIRMED'].includes(error?.code);
}

module.exports = { canRetryClockAttempt, useClockService };
