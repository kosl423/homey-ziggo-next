'use strict';
// Manual recovery (v0.0.40), full chain: api.js -> app.js -> device.js -> the real
// Power controller, real status monitor and real mqtt.js, on an in-memory broker.
// No network, no Ziggo, no Homey.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { Duplex } = require('node:stream');
const { MqttClient } = require('mqtt');
const mqttPacket = require('mqtt-packet');
const Auth = require('../lib/auth'), PowerController = require('../lib/power-controller'), ui = require('../lib/ui');
const cleanup = require('../lib/retained-cleanup'), api = require('../api');
const root = path.join(__dirname, '..'), read = file => fs.readFileSync(path.join(root, file), 'utf8');
global.fetch = () => { throw new Error('Live HTTP forbidden in regression tests'); };
const T = { timeout: 8000 };
const plain = v => JSON.parse(JSON.stringify(v));
const wait = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
const TOPIC = 'PRIVATE_HOUSEHOLD/PRIVATE_BOX', STATUS = TOPIC + '/status';
const YES = { confirmed: true };

// mode: 'normal' | 'silent' (no PUBREC) | 'drop' (closes on PUBLISH)
function localBroker(mode = 'normal') {
  const b = { mode, publishes: [], connects: 0, subscribers: [], retainedKey: true, retainedStatus: null };
  b.stream = () => {
    const parser = mqttPacket.parser({ protocolVersion: 4 });
    const s = new Duplex({ read() {}, write(chunk, _e, cb) { parser.parse(chunk); cb(); } });
    const send = p => { if (!s.destroyed) s.push(mqttPacket.generate(p, { protocolVersion: 4 })); };
    s.send = send;
    parser.on('packet', p => {
      if (p.cmd === 'connect') { b.connects++; send({ cmd: 'connack', returnCode: 0, sessionPresent: false }); }
      if (p.cmd === 'subscribe') {
        send({ cmd: 'suback', messageId: p.messageId, granted: [0] }); b.subscribers.push(s);
        if (b.retainedStatus) send({ cmd: 'publish', topic: STATUS, payload: b.retainedStatus, qos: 0, retain: true });
      }
      if (p.cmd === 'pubrel') send({ cmd: 'pubcomp', messageId: p.messageId });
      if (p.cmd !== 'publish') return;
      const key = p.payload.length ? JSON.parse(p.payload).status.w3cKey : null;
      b.publishes.push({ topic: p.topic, key, size: p.payload.length, qos: p.qos, retain: p.retain });
      if (b.mode === 'drop') { s.destroy(); return; }
      if (b.mode === 'silent') return;
      if (p.retain && !p.payload.length) b.retainedKey = false;
      send({ cmd: 'pubrec', messageId: p.messageId });
    });
    return s;
  };
  b.status = (state, flags = {}) => b.subscribers.at(-1).send({ cmd: 'publish', topic: STATUS, payload: JSON.stringify({ state }), qos: 0, retain: false, ...flags });
  b.recoveries = () => b.publishes.filter(p => p.size === 0);
  return b;
}
const deviceStore = (data = {}) => ({ data, writes: [], fail: false, onWrite: null });

async function boot(t, { broker = localBroker(), store = deviceStore(), timeoutMs = 60, connect = true } = {}) {
  const zbox = { module: { exports: {} }, URL, Buffer, setTimeout, clearTimeout, require: id => {
    if (id === 'mqtt') return { connect: () => { const c = new MqttClient(broker.stream, { protocolVersion: 4, reconnectPeriod: 0, keepalive: 0 }); c.on('error', () => {}); return c; } };
    if (id === 'ws') return class { constructor() { throw new Error('Network forbidden in test'); } };
    if (id === './auth') return Auth;
    if (id === 'node:crypto') return require(id);
    throw new Error('Unexpected import ' + id);
  } };
  vm.runInNewContext(read('lib/ziggo.js'), zbox);
  const config = { mqttBroker: { URL: 'wss://fake.invalid' } };
  const Ziggo = { ...zbox.module.exports, getConfig: async () => config };
  const dbox = { module: { exports: {} }, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, require: id => ({
    homey: { Device: class {} }, '../../lib/ui': ui, '../../lib/ziggo': Ziggo, '../../lib/power-controller': PowerController, '../../lib/auth': Auth,
    '../../lib/retained-cleanup': { clearRetainedCommand: (c, topic) => cleanup.clearRetainedCommand(c, topic, { timeoutMs }) } })[id] };
  vm.runInNewContext(read('drivers/ziggo_next/device.js'), dbox);
  const abox = { module: { exports: {} }, require: id => ({ homey: { App: class {} }, './lib/ui': ui })[id] || { MqttHistory: class {}, DiagnosticCompactor: class {} } };
  vm.runInNewContext(read('app.js'), abox);
  const device = new dbox.module.exports(), app = new abox.module.exports();
  const values = {}, listeners = {}, lines = [];
  app.homey = { drivers: { getDriver: () => ({ getDevices: () => [device] }) } };
  app.recordDiag = line => lines.push(line); app.recordMqttEvent = () => {};
  const session = { householdId: 'PRIVATE_HOUSEHOLD', accessToken: 'PRIVATE_TOKEN' };
  Object.assign(device, { log() {}, homey: { app, __: k => k }, getData: () => ({ id: 'PRIVATE_BOX' }), getStoredSession: () => session,
    hasCapability: () => true, registerCapabilityListener: (c, fn) => { listeners[c] = fn; },
    getCapabilityValue: c => values[c], setCapabilityValue: async (c, v) => { values[c] = v; }, setWarning: async () => {}, unsetWarning: async () => {},
    getStoreValue: k => store.data[k] ?? null,
    setStoreValue: async (k, v) => {
      if (store.fail) throw new Error('store');
      if (k === 'retainedCleanup') store.writes.push(v?.state ?? null);
      store.data[k] = v === null ? null : plain(v); await store.onWrite?.(k, v);
    },
    ensureSessionLocked: async () => ({ config, session, mqttToken: 'mock', cookies: '', refreshed: false }) });
  if (!connect) { const real = device.startStatusMonitor; device.startStatusMonitor = async () => {}; await device.onInit(); device.startStatusMonitor = real; }
  else { await device.onInit(); await wait(); }
  t.after(() => device.onUninit());
  const homey = { app };
  return { device, broker, store, values, listeners, lines, homey,
    status: async () => plain(await api.recoveryStatus({ homey })), run: async (body = YES) => plain(await api.runRecovery({ homey, body })) };
}
async function standby(t, options) { const h = await boot(t, options); h.broker.status('ONLINE_STANDBY'); await wait(); return h; }
const nothingSent = h => { assert.deepEqual(h.broker.publishes, []); assert.deepEqual(h.store.writes, []); };
// Everything in the controller that could change behaviour.
const snapshot = p => plain({ state: p.state, observed: p.observed, connected: p.connected, generation: p.generation, sequence: p.sequence,
  tx: p.tx && { target: p.tx.target, published: p.tx.published }, desired: p.desired, waiters: p.waiters.length, candidate: p.initialCandidate, closed: p.closed });

// ---- Reliable current off status --------------------------------------------
test('live off status: available, and one confirmed recovery with the exact MQTT message', T, async t => {
  const h = await standby(t);
  assert.deepEqual(await h.status(), { state: 'available', reason: null, at: null });
  const connects = h.broker.connects;
  assert.deepEqual(await h.run(), { outcome: 'confirmed', reason: 'broker_ack' });
  assert.deepEqual(h.broker.publishes, [{ topic: TOPIC, key: null, size: 0, qos: 2, retain: true }]);
  assert.equal(h.broker.retainedKey, false);
  assert.equal(h.broker.connects, connects, 'existing status connection; no extra connection');
  assert.deepEqual(h.store.writes, ['pending', 'confirmed']);
  assert.doesNotMatch(JSON.stringify([h.lines, h.store.data]), /PRIVATE/);
});

async function refused(h, reason) {
  const before = snapshot(h.device.power);
  assert.deepEqual(await h.status(), { state: 'not_ready', reason, at: null });
  assert.deepEqual(await h.run(), { outcome: 'not_executed', reason });
  await wait();
  nothingSent(h);
  assert.deepEqual(snapshot(h.device.power), before, 'Power controller unchanged');
}

test('unknown status: refused, nothing sent, Power controller unchanged', T, async t => { await refused(await boot(t), 'status_unknown'); });

test('only a retained status: never sufficient, also when Homey itself shows off', T, async t => {
  const broker = localBroker(); broker.retainedStatus = '{"state":"ONLINE_STANDBY"}';
  const h = await boot(t, { broker }); h.values.onoff = false; h.device.actualPowerState = false;
  h.broker.status('ONLINE_STANDBY', { retain: true }); await wait();
  assert.equal(h.device.power.initialCandidate.value, false, 'the retained status did arrive');
  await refused(h, 'status_unknown');
});

test('a status from an older connection or a duplicate delivery is not a current status', T, async t => {
  const h = await boot(t), generation = h.device.connectionSequence;
  h.device.power.observe(false, { generation: generation - 1 });
  h.device.power.observe(false, { generation, dup: true });
  await refused(h, 'status_unknown');
});

test('box is on: separate refusal; after a live standby status recovery becomes available', T, async t => {
  const h = await boot(t); h.broker.status('ONLINE_RUNNING'); await wait();
  await refused(h, 'box_on');
  h.broker.status('ONLINE_STANDBY'); await wait();
  assert.equal((await h.status()).state, 'available');
  nothingSent(h);
});

test('connection loss discards the off status; reconnecting alone does not restore it', T, async t => {
  const h = await standby(t);
  h.broker.subscribers.at(-1).destroy(); await wait();
  await refused(h, 'not_connected');
  await h.device.startStatusMonitor(); await wait();
  await refused(h, 'status_unknown');
  h.broker.status('ONLINE_STANDBY'); await wait();
  assert.equal((await h.status()).state, 'available');
});

test('not yet connected, client gone or socket down: refused', T, async t => {
  await refused(await boot(t, { connect: false }), 'not_connected');
  const h = await standby(t); h.device.statusClient.connected = false;
  await refused(h, 'not_connected');
});

test('running, queued or uncertain Power transaction: refused', T, async t => {
  const h = await standby(t); h.device.power.prepare = () => new Promise(() => {});
  h.device.power.request(true).catch(() => {});
  await refused(h, 'power_busy');
  const q = await boot(t); q.device.power.request(true).catch(() => {});
  await refused(q, 'status_unknown');
  // A Power command whose outcome was never confirmed, restored after a restart.
  const u = await standby(t, { store: deviceStore({ pendingPower: { id: 'x', target: true } }) });
  await refused(u, 'power_busy');
  u.broker.status('ONLINE_RUNNING'); await wait(); u.broker.status('ONLINE_STANDBY'); await wait();
  assert.equal((await u.status()).state, 'available', 'released by using the original remote');
});

// ---- Second check, immediately before publishing -------------------------------
test('anything that changes while the lock is written stops recovery; nothing is sent and the lock is released', T, async t => {
  const changes = {
    box_on: async h => { h.broker.status('ONLINE_RUNNING'); await wait(); },
    not_connected: async h => { h.broker.subscribers.at(-1).destroy(); await wait(); },
    status_unknown: async h => { h.broker.subscribers.at(-1).destroy(); await wait(); await h.device.startStatusMonitor(); await wait(); },
    power_busy: async h => { h.device.power.prepare = () => new Promise(() => {}); h.device.power.request(true).catch(() => {}); },
    stopped: async h => { h.device.deleted = true; },
  };
  for (const [reason, change] of Object.entries(changes)) {
    const h = await standby(t);
    h.store.onWrite = async (key, value) => { if (key === 'retainedCleanup' && value?.state === 'pending') await change(h); };
    assert.deepEqual(await h.run(), { outcome: 'not_executed', reason });
    assert.deepEqual(h.broker.publishes, [], reason);
    assert.deepEqual(h.store.writes, ['pending', null], reason);
  }
});

test('the second check is the last step before publishing', T, () => {
  const s = read('drivers/ziggo_next/device.js'), body = s.slice(s.indexOf('async executeRecovery('), s.indexOf('diag(message) {'));
  assert.match(body, /const refusal = this\.recoveryRefusal\(\);\n\s+const result = refusal \? refuse\(refusal\)\n\s+: await clearRetainedCommand\(/);
  assert.ok(body.indexOf("state: 'pending'") < body.indexOf('this.recoveryRefusal()'));
});

// ---- Consent ------------------------------------------------------------------
test('without exact consent nothing happens, in every layer', T, async t => {
  const h = await standby(t);
  for (const body of [undefined, null, {}, { confirmed: false }, { confirmed: 'true' }, { confirmed: 1 }, { confirmed: [true] }, { confirmWord: 'TEST' }, true]) {
    // Called directly: h.run() would replace undefined by valid consent.
    assert.deepEqual(plain(await api.runRecovery({ homey: h.homey, body })), { outcome: 'not_executed', reason: 'not_confirmed' });
    assert.deepEqual(plain(await h.homey.app.runRecovery(body ?? undefined)), { outcome: 'not_executed', reason: 'not_confirmed' });
    assert.deepEqual(plain(await h.device.runRecovery(body ?? undefined)), { outcome: 'not_executed', reason: 'not_confirmed' });
  }
  nothingSent(h);
});

test('double click: one message; the second request is refused and the state shows running', T, async t => {
  const h = await standby(t);
  const first = h.run(), second = h.run(), during = h.status();
  assert.equal((await during).state, 'running');
  assert.deepEqual(await second, { outcome: 'not_executed', reason: 'busy' });
  assert.equal((await first).outcome, 'confirmed');
  assert.equal(h.broker.recoveries().length, 1);
});

// ---- One-off lock --------------------------------------------------------------
async function staysBlocked(t, h, state) {
  assert.equal((await h.status()).state, state);
  assert.equal((await h.run()).outcome, 'not_executed');
  const realNow = Date.now; Date.now = () => realNow() + 10 * 365 * 86400000;
  try {
    const again = await standby(t, { store: h.store });
    assert.equal((await again.status()).state, state, 'after restart and ten years');
    assert.equal((await again.run()).outcome, 'not_executed');
    assert.deepEqual(again.broker.publishes, []);
  } finally { Date.now = realNow; }
}

test('confirmed: blocked for good, also after restart and in time', T, async t => {
  const h = await standby(t); await h.run();
  assert.ok(Date.parse((await h.status()).at));
  await staysBlocked(t, h, 'confirmed'); assert.equal(h.broker.recoveries().length, 1);
});

test('timeout and lost connection are uncertain: blocked, and never sent again after reconnecting', T, async t => {
  for (const [mode, reason] of [['silent', 'timeout'], ['drop', 'connection_lost']]) {
    const h = await standby(t, { broker: localBroker(mode) });
    assert.deepEqual(await h.run(), { outcome: 'uncertain', reason });
    assert.equal(h.store.data.retainedCleanup.state, 'uncertain');
    h.broker.mode = 'normal';
    await h.device.startStatusMonitor(); await wait(); h.broker.status('ONLINE_STANDBY'); await wait(60);
    assert.equal(h.broker.recoveries().length, 1, reason + ': not resent');
    await staysBlocked(t, h, 'uncertain');
  }
});

test('app restart during execution: the stored pending state blocks as uncertain', T, async t => {
  const broker = localBroker('silent'), h = await standby(t, { broker, timeoutMs: 5000 });
  h.run(); await wait();
  assert.equal(broker.recoveries().length, 1);
  const crashed = deviceStore(plain(h.store.data)); // what is on disk at the moment of the crash
  assert.equal(crashed.data.retainedCleanup.state, 'pending');
  const again = await standby(t, { store: crashed });
  assert.equal((await again.status()).state, 'uncertain'); assert.equal((await again.status()).reason, 'interrupted');
  assert.equal((await again.run()).outcome, 'not_executed'); assert.deepEqual(again.broker.publishes, []);
});

test('storage failures: no lock means nothing sent; a lost result keeps the lock', T, async t => {
  const h = await standby(t); h.store.fail = true;
  assert.deepEqual(await h.run(), { outcome: 'not_executed', reason: 'state_write_failed' }); nothingSent(h);
  const k = await standby(t, { broker: localBroker('silent') });
  const p = k.run(); await wait(); k.store.fail = true; await p; k.store.fail = false;
  assert.equal(k.store.data.retainedCleanup.state, 'pending'); await staysBlocked(t, k, 'uncertain');
});

test('records of v0.0.38 are honoured; unreadable or unknown records block', T, async t => {
  const at = '2026-12-18T22:08:57.000Z';
  for (const [record, state] of [[{ state: 'confirmed', at, reason: 'broker_ack' }, 'confirmed'], [{ state: 'uncertain', at, reason: 'timeout' }, 'uncertain'],
    [{ state: 'pending', at }, 'uncertain'], [{ state: 'weird' }, 'blocked'], ['x', 'blocked'], [1, 'blocked'], [false, 'blocked']]) {
    const h = await standby(t, { store: deviceStore({ retainedCleanup: record }) });
    assert.equal((await h.status()).state, state); assert.equal((await h.run()).outcome, 'not_executed'); nothingSent(h);
  }
  const h = await standby(t), real = h.device.getStoreValue;
  h.device.getStoreValue = k => { if (k === 'retainedCleanup') throw new Error('PRIVATE'); return real(k); };
  assert.deepEqual(await h.status(), { state: 'blocked', reason: 'state_unavailable', at: null });
  assert.equal((await h.run()).outcome, 'not_executed'); nothingSent(h);
});

test('after "not executed" a new manual attempt is allowed', T, async t => {
  const h = await boot(t);
  assert.equal((await h.run()).outcome, 'not_executed');
  h.broker.status('ONLINE_STANDBY'); await wait();
  assert.equal(h.broker.publishes.length, 0, 'nothing starts by itself');
  assert.equal((await h.run()).outcome, 'confirmed');
});

// ---- Never automatic, other behaviour unchanged ----------------------------------
test('start, reconnect, status changes and opening the status never start recovery or a Power command', T, async t => {
  const h = await boot(t);
  for (const s of ['ONLINE_STANDBY', 'ONLINE_RUNNING', 'ONLINE_STANDBY']) { h.broker.status(s); await wait(10); await h.status(); }
  await h.device.startStatusMonitor(); await wait(); await h.status();
  h.broker.status('ONLINE_STANDBY'); await wait(); await h.device.runSessionWatchdog().catch(() => {});
  nothingSent(h);
});

test('the only caller is the page: one POST, one API route, one app call; no Flow card or capability', T, () => {
  const count = (f, re) => (read(f).match(re) || []).length;
  assert.equal(count('settings/index.html', /'POST', '\/recovery'/g), 1);
  assert.equal(count('api.js', /app\.runRecovery\(/g), 1); assert.equal(count('app.js', /device\.runRecovery\(/g), 1);
  assert.equal(count('drivers/ziggo_next/device.js', /[Rr]unRecovery\(/g), 1, 'definition only');
  assert.doesNotMatch(read('drivers/ziggo_next/driver.js'), /[Rr]ecovery\(/);
  const m = require('../app.json');
  assert.deepEqual(m.api, { recoveryStatus: { method: 'GET', path: '/recovery', public: false }, runRecovery: { method: 'POST', path: '/recovery', public: false },
    clearDiagnostics: { method: 'POST', path: '/diagnostics/clear', public: false } });
  assert.deepEqual(m.flow.actions.map(a => a.id), ['go_to_channel', 'return_to_live_tv']); assert.equal(m.drivers[0].capabilities.length, 20);
});

test('control and status keep working after recovery; every key is sent without retain', T, async t => {
  const h = await standby(t); await h.run();
  const on = h.listeners.onoff(true); await wait(60); h.broker.status('ONLINE_RUNNING'); await on; await wait();
  assert.equal(h.values.onoff, true);
  await h.listeners.ziggo_channel_up(); await h.device.sendKey('TV'); await h.device.goToChannel(1);
  h.broker.status('ONLINE_STANDBY'); await wait(); assert.equal(h.values.onoff, false);
  const keys = h.broker.publishes.filter(p => p.size > 0);
  assert.deepEqual(keys.map(k => k.key), ['Power', 'ChannelUp', 'TV', '1']);
  assert.ok(keys.every(k => k.retain === false && k.qos === 2 && k.topic === TOPIC));
  assert.equal(h.broker.recoveries().length, 1);
});

test('no device, several devices and internal errors are reported without details', T, async () => {
  const box = { module: { exports: {} }, require: id => id === 'homey' ? { App: class {} } : id === './lib/ui' ? ui : {} };
  vm.runInNewContext(read('app.js'), box);
  for (const [devices, reason] of [[[], 'no_device'], [[{}, {}], 'multiple_devices']]) {
    const app = new box.module.exports(); app.homey = { drivers: { getDriver: () => ({ getDevices: () => devices }) } };
    assert.deepEqual(plain(await api.recoveryStatus({ homey: { app } })), { state: 'unavailable', reason, at: null });
    assert.deepEqual(plain(await api.runRecovery({ homey: { app }, body: YES })), { outcome: 'not_executed', reason });
  }
  const broken = { app: { getRecoveryStatus() { throw new Error('PRIVATE'); }, async runRecovery() { throw new Error('PRIVATE'); } } };
  assert.deepEqual(await api.recoveryStatus({ homey: broken }), { state: 'unavailable', reason: 'error', at: null });
  assert.deepEqual(await api.runRecovery({ homey: broken, body: YES }), { outcome: 'uncertain', reason: 'error' });
});
