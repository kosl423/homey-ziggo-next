'use strict';
// Regression tests for v0.0.35: remote-control key presses are published with
// retain:false. Topic, QoS, payload, Power control and Flow behavior are unchanged.
// Fully offline: MQTT, WebSocket, HTTP and Homey are mocks.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const PowerController = require('../lib/power-controller');
const Auth = require('../lib/auth');
const ui = require('../lib/ui');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
global.fetch = () => { throw new Error('Live HTTP forbidden in regression tests'); };
// Objects created inside the vm sandbox have another realm; compare as plain JSON.
const plain = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const config = { mqttBroker: { URL: 'wss://fake.invalid' } };
const session = { householdId: 'test-household' };

// MQTT mock: connects on the next tick and acknowledges every publish.
function transport() {
  const clients = [], published = [], subscriptions = [];
  class Client extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('connect')); }
    end() { this.ended = true; }
    publish(topic, payload, opts, cb) { published.push({ topic, raw: payload, payload: JSON.parse(payload), opts }); setImmediate(() => cb(null)); }
    subscribe(topic, opts, cb) { subscriptions.push({ topic, opts }); cb(null, [{ topic, qos: 0 }]); }
  }
  const sandbox = { module: { exports: {} }, require: id => {
    if (id === 'mqtt') return { connect: () => { const c = new Client(); clients.push(c); return c; } };
    if (id === 'ws') return class { constructor() { throw new Error('Network forbidden in test'); } };
    if (id === 'node:crypto') return require(id);
    if (id === './auth') return Auth;
    throw new Error('Unexpected import ' + id);
  }, URL, Buffer, setTimeout, clearTimeout };
  vm.runInNewContext(read('lib/ziggo.js'), sandbox);
  return { api: sandbox.module.exports, clients, published, subscriptions };
}

// Real device.js wired to the real ziggo.js publish path on top of the mock.
async function deviceHarness() {
  const t = transport();
  const Ziggo = { ...t.api, getConfig: async () => config };
  const box = { module: { exports: {} }, require: id => id === 'homey' ? { Device: class {} }
    : id === '../../lib/ui' ? ui : id === '../../lib/ziggo' ? Ziggo
      : id.includes('power-controller') ? PowerController : id.includes('/auth') ? Auth : {},
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {} };
  vm.runInNewContext(read('drivers/ziggo_next/device.js'), box);
  const device = new box.module.exports();
  const listeners = {}, store = {}, values = {};
  Object.assign(device, {
    log() {}, diag() {}, powerDiagnostic() {}, authDiagnostic() {}, mqttEvent() {},
    homey: { __: key => key, app: { recordDiag() {}, recordMqttEvent() {} } },
    getData: () => ({ id: 'box' }), hasCapability: () => true, addCapability: async () => {},
    registerCapabilityListener: (cap, fn) => { listeners[cap] = fn; },
    getStoreValue: key => store[key], setStoreValue: async (key, value) => { store[key] = value; },
    getCapabilityValue: cap => values[cap], setCapabilityValue: async (cap, value) => { values[cap] = value; },
    setWarning: async () => {}, unsetWarning: async () => {},
    startStatusMonitor: async () => {},
    ensureSessionLocked: async cfg => ({ config: cfg, session, mqttToken: 'mock-token', cookies: '', refreshed: false }),
  });
  await device.onInit();
  return { device, listeners, store, ...t };
}

const assertKey = (entry, key) => {
  assert.equal(entry.topic, 'test-household/box');
  assert.deepEqual(plain(entry.opts), { qos: 2, retain: false });
  assert.deepEqual(Object.keys(entry.payload), ['source', 'type', 'runtimeType', 'id', 'status']);
  assert.equal(entry.payload.type, 'CPE.KeyEvent');
  assert.equal(entry.payload.runtimeType, 'key');
  assert.match(entry.payload.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(entry.payload.status, { w3cKey: key, uniCodeChar: null, eventType: 'keyDownUp' });
};

test('every key used by the app is published once with retain:false, qos 2, same topic and payload', async () => {
  const keys = ['Power', 'ChannelUp', 'ChannelDown', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    'Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'TV'];
  const t = transport();
  for (const key of keys) await t.api.sendKey(config, session, 'box', 'mock-token', key);
  assert.equal(t.published.length, keys.length);
  t.published.forEach((entry, i) => assertKey(entry, keys[i]));
  // The payload source is this connection's own client and never a retained replay marker.
  t.published.forEach(entry => assert.equal(typeof entry.payload.source, 'string'));
  assert.ok(t.clients.every(c => c.ended), 'each key uses a short-lived connection');
  assert.equal(t.subscriptions.length, 0, 'sending a key never subscribes');
});

test('capability buttons publish their keys without retain', async () => {
  const h = await deviceHarness();
  const expected = [['ziggo_channel_up', 'ChannelUp'], ['ziggo_channel_down', 'ChannelDown'],
    ...[...'1234567890'].map(d => [`ziggo_digit_${d}`, d]), ['ziggo_ok', 'Enter'], ['ziggo_back', 'Escape'],
    ['ziggo_nav_up', 'ArrowUp'], ['ziggo_nav_down', 'ArrowDown'], ['ziggo_nav_left', 'ArrowLeft'], ['ziggo_nav_right', 'ArrowRight']];
  for (const [cap] of expected) await h.listeners[cap](true);
  assert.equal(h.published.length, expected.length);
  h.published.forEach((entry, i) => assertKey(entry, expected[i][1]));
});

test('go to channel sends its digits and live TV sends TV, all without retain', async () => {
  const h = await deviceHarness();
  await h.device.goToChannel(12);
  await h.device.sendKey('TV'); // the return_to_live_tv Flow card calls device.sendKey('TV')
  assert.deepEqual(h.published.map(e => e.payload.status.w3cKey), ['1', '2', 'TV']);
  h.published.forEach(e => assertKey(e, e.payload.status.w3cKey));
});

test('Power via onoff is sent once without retain after live status and confirmed by live status', async () => {
  const h = await deviceHarness();
  const power = h.device.power;
  power.connect(1);
  power.observe(false, { generation: 1, retain: true }); // retained snapshot: never authority to send
  assert.equal(h.published.length, 0);
  power.observe(false, { generation: 1 });
  const request = h.listeners.onoff(true);
  await new Promise(resolve => setImmediate(resolve)); await flush();
  await new Promise(resolve => setImmediate(resolve)); await flush();
  assert.equal(h.published.length, 1);
  assertKey(h.published[0], 'Power');
  assert.ok(h.store.pendingPower, 'journal is written before publication');
  power.observe(true, { generation: 1 });
  await request; await flush();
  assert.equal(h.store.pendingPower, null);
  await h.listeners.onoff(true); // same state: no command
  assert.equal(h.published.length, 1);
  power.close();
});

test('Power toggle button is sent without retain when live status is known', async () => {
  const h = await deviceHarness();
  const power = h.device.power;
  power.connect(1); power.observe(true, { generation: 1 });
  const pressed = h.listeners.ziggo_power(true);
  await new Promise(resolve => setImmediate(resolve)); await flush();
  await new Promise(resolve => setImmediate(resolve)); await flush();
  assert.equal(h.published.length, 1); assertKey(h.published[0], 'Power');
  power.observe(false, { generation: 1 }); await pressed; power.close();
});

test('status monitoring is unchanged: subscribes to the status topic only and never publishes', async () => {
  const t = transport();
  const statuses = [];
  const client = t.api.monitorStatus(config, session, 'box', 'mock-token', { onStatus: (m, meta) => statuses.push([m.state, meta.retain]) });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(plain(t.subscriptions), [{ topic: 'test-household/box/status', opts: { qos: 0 } }]);
  client.emit('message', 'test-household/box/status', Buffer.from('{"state":"ONLINE_RUNNING"}'), { retain: false, qos: 0 });
  client.emit('message', 'test-household/box', Buffer.from('{"type":"CPE.KeyEvent"}'), { retain: true, qos: 0 });
  assert.deepEqual(statuses, [['ONLINE_RUNNING', false]]);
  assert.equal(t.published.length, 0);
});

test('no code path publishes retained messages or performs a retained clean-up', () => {
  const sources = ['lib/ziggo.js', 'lib/auth.js', 'lib/power-controller.js', 'lib/mqtt-history.js', 'lib/diagnostic-compactor.js',
    'lib/ui.js', 'app.js', 'api.js', 'drivers/ziggo_next/device.js', 'drivers/ziggo_next/driver.js'].map(read).join('\n');
  assert.equal((sources.match(/\.publish\(/g) || []).length, 1, 'exactly one publish call (sendKey)');
  assert.doesNotMatch(sources, /retain\s*:\s*true/);
  assert.doesNotMatch(sources, /publish\([^)]*(''|""|Buffer\.alloc\(0\)|null\s*,)/);
  assert.match(read('lib/ziggo.js'), /client\.publish\(topic, payload, \{ qos: 2, retain: false \}/);
});

test('manifest, capabilities, Flow cards and dependencies are unchanged', () => {
  const manifest = require('../app.json'), pkg = require('../package.json');
  assert.equal(manifest.id, 'nl.koos.ziggonextpoc');
  assert.deepEqual(manifest.drivers.map(d => d.id), ['ziggo_next']);
  assert.equal(manifest.drivers[0].capabilities.length, 20);
  assert.ok(manifest.drivers[0].capabilities.includes('ziggo_channel_up'));
  assert.ok(!manifest.drivers[0].capabilities.some(c => c === 'channel_up' || c === 'channel_down'));
  assert.deepEqual(manifest.flow.actions.map(a => a.id), ['go_to_channel', 'return_to_live_tv']);
  assert.deepEqual(pkg.dependencies, { mqtt: '^5.14.1', ws: '^8.18.3' });
  assert.deepEqual(pkg.devDependencies, { homey: '4.6.2' });
});
