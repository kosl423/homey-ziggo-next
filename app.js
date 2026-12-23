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

  getMqttHistory() {
    if (!this.mqttHistory) this.mqttHistory = new MqttHistory(this.homey.settings);
    return this.mqttHistory;
  }

  recordMqttEvent(device, event, fields) {
    this.getMqttHistory().record(device, event, fields);
  }

  async onUninit() {
    await Promise.all([this.mqttHistory?.flush(), this.diagnosticWrite]);
  }

  clearDiagnostics() {
    // Reset memory synchronously so messages accepted after this call use a fresh
    // buffer. The clear itself follows older writes in the same serialized queue.
    this.diagnosticLines = [];
    this.diagnosticCompactors?.clear();
    const write = (this.diagnosticWrite || Promise.resolve())
      .then(() => this.homey.settings.set('diagnosticLog', []));
    this.diagnosticWrite = write.catch(() => {});
    return write;
  }

  recordDiag(message, device = null) {
    // Same anonymous number as the MQTT history. The first device stays
    // unlabelled, so the log of a single Mediabox keeps its existing format.
    const number = device ? this.getMqttHistory().deviceNumber(device) : 1;
    const label = number > 1 ? `[device ${number}] ` : '';
    const now = new Date().toISOString();
    if (!this.diagnosticLines) {
      const current = this.homey.settings.get('diagnosticLog');
      this.diagnosticLines = Array.isArray(current) ? [...current] : [];
    }
    const lines = this.diagnosticLines;
    if (!this.diagnosticCompactors) this.diagnosticCompactors = new Map();
    if (!this.diagnosticCompactors.has(label)) this.diagnosticCompactors.set(label, new DiagnosticCompactor(label));
    this.diagnosticCompactors.get(label).append(lines, message, now);
    while (lines.length > 250) lines.shift();
    const snapshot = [...lines];
    this.diagnosticWrite = (this.diagnosticWrite || Promise.resolve())
      .then(() => this.homey.settings.set('diagnosticLog', snapshot))
      .catch(() => {});
  }
}
module.exports = ZiggoNextApp;
