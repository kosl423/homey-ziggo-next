'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ui = require('../lib/ui');

async function harness(locale = 'nl', transport = async () => {}) {
  const listeners = {}, calls = [];
  const homey = {
    __: key => key.split('.').reduce((value, part) => value?.[part], require('../locales/' + locale + '.json')),
    flow: { getActionCard: id => ({ registerRunListener: fn => { listeners[id] = fn; } }) },
  };
  const appBox = { module: { exports: {} }, require: id => {
    if (id === 'homey') return { App: class { log() {} recordDiag() {} } };
    if (id === './lib/ui') return ui;
    if (id === './lib/mqtt-history') return require('../lib/mqtt-history');
    if (id === './lib/diagnostic-compactor') return require('../lib/diagnostic-compactor');
    throw Error('Unexpected import: ' + id);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8'), appBox);
  const app = new appBox.module.exports(); app.homey = homey;
  app.recordDiag = () => {}; await app.onInit();
  const ziggo = { getConfig: async () => ({}), sendKey: async (...args) => { calls.push(args[4]); await transport(); } };
  const deviceBox = { module: { exports: {} }, require: id => {
    if (id === 'homey') return { Device: class { log() {} getData() { return { id: 'test-box' }; } } };
    if (id === '../../lib/ziggo') return ziggo;
    if (id === '../../lib/ui') return ui;
    if (id === '../../lib/auth') return require('../lib/auth');
    if (id === '../../lib/power-controller') return require('../lib/power-controller');
    throw Error('Unexpected import: ' + id);
  } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../drivers/ziggo_next/device.js'), 'utf8'), deviceBox);
  const device = new deviceBox.module.exports(); device.homey = homey;
  device.ensureSessionLocked = async () => ({ session: {}, mqttToken: 'mock', refreshed: false });
  return { listeners, calls, device, homey };
}

test('live-TV action uses actual device route, sends only TV, and waits for transport', async () => {
  let finish; const pending = new Promise(resolve => { finish = resolve; });
  const h = await harness('nl', () => pending); let completed = false;
  const result = h.listeners.return_to_live_tv({ device: h.device }).then(value => { completed = true; return value; });
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(h.calls, ['TV']); assert.equal(completed, false);
  finish(); assert.equal(await result, true); assert.deepEqual(h.calls, ['TV']);
});

for (const locale of ['en', 'nl']) {
  test('missing live-TV device reports localized error without transmission: ' + locale, async () => {
    const h = await harness(locale);
    await assert.rejects(h.listeners.return_to_live_tv({}), { message: h.homey.__('errors.noDevice') });
    assert.deepEqual(h.calls, []);
  });
  test('failed TV publication reports safe localized error and does not retry: ' + locale, async () => {
    const h = await harness(locale, async () => { throw Error('PRIVATE_TRANSPORT_DETAILS'); });
    await assert.rejects(h.listeners.return_to_live_tv({ device: h.device }), { message: h.homey.__('errors.commandFailed') });
    assert.deepEqual(h.calls, ['TV']);
  });
}

test('failed authentication sends no key and preserves repair metadata', async () => {
  const h = await harness();
  h.device.ensureSessionLocked = async () => { throw Object.assign(Error('PRIVATE_AUTH'), { kind: 'refresh_rejected', phase: 'refresh', requiresRepair: true }); };
  await assert.rejects(h.listeners.return_to_live_tv({ device: h.device }), error => {
    assert.equal(error.message, h.homey.__('auth.refresh_rejected'));
    assert.equal(error.requiresRepair, true); assert.equal(error.phase, 'refresh'); return true;
  });
  assert.deepEqual(h.calls, []);
});

test('existing channel action remains registered and operates separately', async () => {
  const h = await harness();
  assert.equal(await h.listeners.go_to_channel({ device: h.device, channel: 4 }), true);
  assert.deepEqual(h.calls, ['4']);
});

test('composed and generated live-TV cards target the existing driver', () => {
  const card = require('../.homeycompose/flow/actions/return_to_live_tv.json');
  const manifest = require('../app.json');
  const generated = manifest.flow.actions.find(action => action.id === 'return_to_live_tv');
  assert.deepEqual(generated, { id: 'return_to_live_tv', ...card });
  assert.equal(card.title.nl, 'Terug naar live-tv'); assert.equal(card.title.en, 'Return to live TV');
  assert.equal(card.args.length, 1); assert.equal(card.args[0].filter, 'driver_id=ziggo_next');
  assert.equal(manifest.id, 'nl.koos.ziggonextpoc'); assert.equal(manifest.drivers[0].id, 'ziggo_next');
});
