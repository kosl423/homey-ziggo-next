'use strict';
const Homey = require('homey');
const { MqttHistory } = require('./lib/mqtt-history');
const { text, userError } = require('./lib/ui');
const { DiagnosticCompactor } = require('./lib/diagnostic-compactor');

class ZiggoNextApp extends Homey.App {
  async onInit() {
    // Version comes from the Homey manifest (app.json); test doubles may omit it.
    const version = this.homey?.manifest?.version || 'onbekend';
    this.log(`Ziggo Next v${version} gestart.`);
    this.recordDiag(`APP v${version} gestart`);
    const goToChannel = this.homey.flow.getActionCard('go_to_channel');
    goToChannel.registerRunListener(async args => {
      const channel = Number(args.channel);
      if (!args.device) throw new Error(text(this.homey, 'errors.noDevice'));
      try { await args.device.goToChannel(channel); } catch (error) { throw userError(this.homey, error); }
      return true;
    });
    const returnToLiveTv = this.homey.flow.getActionCard('return_to_live_tv');
    returnToLiveTv.registerRunListener(async args => {
      if (!args.device) throw new Error(text(this.homey, 'errors.noDevice'));
      // TV returns to the last live channel. MediaTopMenu opens Home instead.
      // Await publication; this is not confirmation of the picture on screen.
      try { await args.device.sendKey('TV'); } catch (error) { throw userError(this.homey, error); }
      return true;
    });
  }

  // Manual recovery from the settings page. Only with exactly one paired device,
  // so the target is unambiguous. All safety checks are made by the device.
  recoveryDevice() {
    const devices = this.homey.drivers.getDriver('ziggo_next').getDevices();
    if (devices.length !== 1) return { error: devices.length ? 'multiple_devices' : 'no_device' };
    return { device: devices[0] };
  }

  getRecoveryStatus() {
    const { device, error } = this.recoveryDevice();
    if (error) return { state: 'unavailable', reason: error, at: null };
    const status = device.getRecoveryStatus();
    return { state: status.state, reason: status.reason ?? null, at: status.at ?? null };
  }

  async runRecovery({ confirmed } = {}) {
    if (confirmed !== true) return { outcome: 'not_executed', reason: 'not_confirmed' };
    const { device, error } = this.recoveryDevice();
    if (error) return { outcome: 'not_executed', reason: error };
    const result = await device.runRecovery({ confirmed });
    return { outcome: result.outcome, reason: result.reason };
  }

  recordMqttEvent(device, event, fields) {
    if (!this.mqttHistory) this.mqttHistory = new MqttHistory(this.homey.settings);
    this.mqttHistory.record(device, event, fields);
  }

  async onUninit() {
    await Promise.all([this.mqttHistory?.flush(), this.diagnosticWrite]);
  }

  clearDiagnostics() {
    // Reset memory synchronously so messages accepted after this call use a fresh
    // buffer. The clear itself follows older writes in the same serialized queue.
    this.diagnosticLines = [];
    this.diagnosticCompactor?.reset();
    const write = (this.diagnosticWrite || Promise.resolve())
      .then(() => this.homey.settings.set('diagnosticLog', []));
    this.diagnosticWrite = write.catch(() => {});
    return write;
  }

  recordDiag(message) {
    const now = new Date().toISOString();
    if (!this.diagnosticLines) {
      const current = this.homey.settings.get('diagnosticLog');
      this.diagnosticLines = Array.isArray(current) ? [...current] : [];
    }
    const lines = this.diagnosticLines;
    if (!this.diagnosticCompactor) this.diagnosticCompactor = new DiagnosticCompactor();
    this.diagnosticCompactor.append(lines, message, now);
    while (lines.length > 250) lines.shift();
    const snapshot = [...lines];
    this.diagnosticWrite = (this.diagnosticWrite || Promise.resolve())
      .then(() => this.homey.settings.set('diagnosticLog', snapshot))
      .catch(() => {});
  }
}
module.exports = ZiggoNextApp;
