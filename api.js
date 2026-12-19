'use strict';
const { text } = require('./lib/ui');

module.exports = {
  async recoveryStatus({ homey }) {
    try {
      return homey.app.getRecoveryStatus();
    } catch (_) {
      return { state: 'unavailable', reason: 'error', at: null };
    }
  },
  async runRecovery({ homey, body }) {
    // The checkbox and dialog in the page are not enough: require explicit consent here too.
    if (body?.confirmed !== true) return { outcome: 'not_executed', reason: 'not_confirmed' };
    try {
      return await homey.app.runRecovery({ confirmed: true });
    } catch (_) {
      // The outcome is unknown; never retry and never expose connection details.
      return { outcome: 'uncertain', reason: 'error' };
    }
  },
  async clearDiagnostics({ homey }) {
    try {
      await homey.app.clearDiagnostics();
      return { cleared: true };
    } catch (_) {
      // Never expose storage exceptions or device credentials through the API.
      throw new Error(text(homey, 'settings.clearFailed'));
    }
  },
};
