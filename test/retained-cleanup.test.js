'use strict';
// Manual retained-command removal. Offline only: mocks and a local in-memory
// MQTT 3.1.1 test broker driven by the real mqtt.js client. No network.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { Duplex } = require('node:stream');
const { MqttClient } = require('mqtt');
const mqttPacket = require('mqtt-packet');
const { clearRetainedCommand, validCommandTopic } = require('../lib/retained-cleanup');
const Auth = require('../lib/auth');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
global.fetch = () => { throw new Error('Live HTTP forbidden in regression tests'); };
const T = { timeout: 5000 };
const plain = v => JSON.parse(JSON.stringify(v));
const tick = () => new Promise(resolve => setImmediate(resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const TOPIC = 'PRIVATE_HOUSEHOLD/PRIVATE_BOX';
const STATUS = TOPIC + '/status';
const POWER = Buffer.from(JSON.stringify({ type: 'CPE.KeyEvent', status: { w3cKey: 'Power' } }));

// ---- Local in-memory MQTT 3.1.1 broker ------------------------------------
// mode: 'normal' | 'silent' (no PUBREC) | 'drop' (close on PUBLISH) | 'no_pubcomp'
function localBroker(mode = 'normal') {
  const b = { mode, retained: new Map([[TOPIC, POWER], ['OTHER/BOX', POWER]]), publishes: [], connects: 0, pubrels: 0, streams: [] };
  b.streamBuilder = () => {
    const parser = mqttPacket.parser({ protocolVersion: 4 });
    const s = new Duplex({ read() {}, write(chunk, _e, cb) { parser.parse(chunk); cb(); } });
    const send = p => { if (!s.destroyed) s.push(mqttPacket.generate(p, { protocolVersion: 4 })); };
    b.streams.push(s);
    parser.on('packet', p => {
      if (p.cmd === 'connect') { b.connects++; send({ cmd: 'connack', returnCode: 0, sessionPresent: false }); return; }
      if (p.cmd === 'subscribe') {
        send({ cmd: 'suback', messageId: p.messageId, granted: p.subscriptions.map(x => (x.topic === TOPIC ? 128 : 0)) });
        return;
      }
      if (p.cmd === 'pingreq') { send({ cmd: 'pingresp' }); return; }
      if (p.cmd === 'pubrel') { b.pubrels++; if (b.mode !== 'no_pubcomp') send({ cmd: 'pubcomp', messageId: p.messageId }); return; }
      if (p.cmd !== 'publish') return;
      b.publishes.push({ topic: p.topic, size: p.payload.length, qos: p.qos, retain: p.retain, dup: p.dup });
      if (b.mode === 'drop') { s.destroy(); return; }
      if (b.mode === 'silent') return;
      if (p.retain) { if (p.payload.length === 0) b.retained.delete(p.topic); else b.retained.set(p.topic, p.payload); }
      if (p.qos === 2) send({ cmd: 'pubrec', messageId: p.messageId });
    });
    return s;
  };
  return b;
}
async function connectedClient(broker, reconnectPeriod = 0) {
  const client = new MqttClient(broker.streamBuilder, { protocolVersion: 4, reconnectPeriod, clientId: 'test', keepalive: 0 });
  client.on('error', () => {});
  await new Promise(resolve => client.once('connect', resolve));
  return client;
}

test('local broker: exactly one 0-byte retained QoS 2 publish on the command topic removes only that retained message', T, async () => {
  const broker = localBroker(); const client = await connectedClient(broker);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 1000 });
  assert.deepEqual(r, { outcome: 'confirmed', reason: 'broker_ack' });
  assert.deepEqual(broker.publishes, [{ topic: TOPIC, size: 0, qos: 2, retain: true, dup: false }]);
  assert.equal(broker.retained.has(TOPIC), false);
  assert.equal(broker.retained.has('OTHER/BOX'), true, 'other topics untouched');
  assert.equal(client.listenerCount('close') >= 0, true);
  assert.deepEqual(Object.keys(client.outgoing), [], 'nothing left in flight');
  client.end(true);
});

test('local broker: no PUBREC → uncertain timeout, withdrawn, and NOT resent after automatic reconnect', T, async () => {
  const broker = localBroker('silent'); const client = await connectedClient(broker, 30);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 100 });
  assert.deepEqual(r, { outcome: 'uncertain', reason: 'timeout', withdrawn: true });
  broker.mode = 'normal';
  broker.streams.at(-1).destroy();                       // force the status connection to reconnect
  await new Promise(resolve => client.once('connect', resolve)); await wait(100);
  assert.equal(broker.connects, 2);
  assert.equal(broker.publishes.length, 1, 'no automatic second publication');
  client.end(true);
});

test('local broker: connection lost after PUBLISH → uncertain connection_lost, and NOT resent after reconnect', T, async () => {
  const broker = localBroker('drop'); const client = await connectedClient(broker, 30);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 2000 });
  assert.deepEqual(r, { outcome: 'uncertain', reason: 'connection_lost', withdrawn: true });
  broker.mode = 'normal';
  await new Promise(resolve => client.once('connect', resolve)); await wait(100);
  assert.equal(broker.publishes.length, 1, 'no automatic second publication');
  client.end(true);
});

test('local broker: PUBREC without PUBCOMP → uncertain (processed by broker, not confirmed), no second PUBLISH', T, async () => {
  const broker = localBroker('no_pubcomp'); const client = await connectedClient(broker, 30);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 150 });
  assert.equal(r.outcome, 'uncertain'); assert.equal(r.reason, 'timeout');
  assert.equal(broker.retained.has(TOPIC), false, 'broker may have processed it although unconfirmed');
  broker.streams.at(-1).destroy();
  await new Promise(resolve => client.once('connect', resolve)); await wait(100);
  assert.equal(broker.publishes.length, 1);
  client.end(true);
});

test('local broker: the status subscription keeps working on the shared connection', T, async () => {
  const broker = localBroker(); const client = await connectedClient(broker);
  const statuses = [];
  client.on('message', (topic, payload) => { if (topic === STATUS) statuses.push(payload.toString()); });
  await new Promise((resolve, reject) => client.subscribe(STATUS, { qos: 0 }, err => (err ? reject(err) : resolve())));
  await clearRetainedCommand(client, TOPIC, { timeoutMs: 1000 });
  broker.streams.at(-1).push(mqttPacket.generate({ cmd: 'publish', topic: STATUS, payload: '{"state":"ONLINE_RUNNING"}', qos: 0, retain: false }));
  await wait(20);
  assert.deepEqual(statuses, ['{"state":"ONLINE_RUNNING"}']);
  assert.equal(broker.publishes.length, 1);
  client.end(true);
});

// ---- Mock client ------------------------------------------------------------
function mockClient({ connected = true, disconnecting = false, ack = 'ok', throwPublish = false, storeProcessing = false } = {}) {
  const c = new EventEmitter();
  Object.assign(c, { connected, disconnecting, outgoing: {}, publishes: [], removed: [], _storeProcessing: storeProcessing, _storeProcessingQueue: [] });
  let id = 0;
  c.publish = (topic, payload, opts, cb) => {
    if (throwPublish) throw new Error('boom');
    const messageId = ++id; c.outgoing[messageId] = { cb };
    c.publishes.push({ topic, payload, opts: { qos: opts.qos, retain: opts.retain } });
    if (ack === 'ok') setImmediate(() => { delete c.outgoing[messageId]; cb(null); });
    if (ack === 'error') setImmediate(() => cb(new Error('PRIVATE broker error')));
  };
  c.removeOutgoingMessage = messageId => { c.removed.push(messageId); delete c.outgoing[messageId]; };
  c.subscribe = () => { throw new Error('subscribe not expected'); };
  c.unsubscribe = () => { throw new Error('unsubscribe not expected'); };
  return c;
}
function manualTimers() {
  const pending = new Map(); let next = 1;
  return { timers: { setTimeout: (fn, ms) => { const i = next++; pending.set(i, fn); return i; }, clearTimeout: i => pending.delete(i) },
    fireAll() { for (const [i, fn] of [...pending]) { pending.delete(i); fn(); } }, get count() { return pending.size; } };
}

test('payload is exactly 0 bytes, retain true, qos 2, on the given command topic only', T, async () => {
  const c = mockClient();
  assert.deepEqual(await clearRetainedCommand(c, TOPIC), { outcome: 'confirmed', reason: 'broker_ack' });
  assert.equal(c.publishes.length, 1);
  assert.equal(c.publishes[0].topic, TOPIC);
  assert.ok(Buffer.isBuffer(c.publishes[0].payload)); assert.equal(c.publishes[0].payload.length, 0);
  assert.deepEqual(c.publishes[0].opts, { qos: 2, retain: true });
  assert.equal(c.listenerCount('close'), 0);
});

test('not executed (nothing published) without connection, while disconnecting, while mqtt.js replays its store, or with a bad topic', T, async () => {
  const cases = [[mockClient({ connected: false }), TOPIC, 'not_connected'], [null, TOPIC, 'not_connected'],
    [mockClient({ disconnecting: true }), TOPIC, 'not_connected'], [mockClient({ storeProcessing: true }), TOPIC, 'connection_busy'],
    [mockClient(), STATUS, 'invalid_topic'], [mockClient(), 'PRIVATE_HOUSEHOLD/#', 'invalid_topic'], [mockClient(), 'PRIVATE_HOUSEHOLD/+', 'invalid_topic'],
    [mockClient(), '', 'invalid_topic'], [mockClient(), 'PRIVATE_HOUSEHOLD/', 'invalid_topic'], [mockClient(), '/PRIVATE_BOX', 'invalid_topic'], [mockClient(), undefined, 'invalid_topic']];
  for (const [client, topic, reason] of cases) {
    assert.deepEqual(await clearRetainedCommand(client, topic), { outcome: 'not_executed', reason });
    if (client) assert.equal(client.publishes.length, 0, reason);
  }
  assert.equal(validCommandTopic(TOPIC), true);
});

test('MQTT error, exception and timeout are uncertain, withdrawn, and never retried', T, async () => {
  let c = mockClient({ ack: 'error' });
  assert.deepEqual(await clearRetainedCommand(c, TOPIC), { outcome: 'uncertain', reason: 'mqtt_error', withdrawn: true });
  assert.equal(c.publishes.length, 1); assert.deepEqual(c.removed, [1]);
  c = mockClient({ throwPublish: true });
  assert.equal((await clearRetainedCommand(c, TOPIC)).outcome, 'uncertain');
  c = mockClient({ ack: 'never' }); const t = manualTimers();
  const p = clearRetainedCommand(c, TOPIC, { timers: t.timers });
  t.fireAll();
  assert.deepEqual(await p, { outcome: 'uncertain', reason: 'timeout', withdrawn: true });
  assert.equal(c.publishes.length, 1); assert.deepEqual(c.removed, [1]); assert.equal(t.count, 0);
  assert.equal(c.listenerCount('close'), 0);
});

test('connection close during publish is uncertain and withdrawn; a late ack changes nothing', T, async () => {
  const c = mockClient({ ack: 'never' }); const t = manualTimers();
  const p = clearRetainedCommand(c, TOPIC, { timers: t.timers });
  const cb = c.outgoing[1].cb;
  c.emit('close');
  assert.deepEqual(await p, { outcome: 'uncertain', reason: 'connection_lost', withdrawn: true });
  cb(null); await flush();
  assert.equal(c.publishes.length, 1); assert.equal(t.count, 0);
});

// ---- Real monitorStatus on a mock MQTT library ------------------------------
function realStatusMonitor() {
  const clients = [];
  class Client extends EventEmitter {
    constructor() { super(); this.connected = false; this.outgoing = {}; this.publishes = []; this.subscribes = []; this.unsubscribes = []; }
    end() { this.ended = true; }
    publish(topic, payload, opts, cb) { this.publishes.push({ topic, size: payload.length, ...opts }); setImmediate(() => cb(null)); }
    subscribe(topic, opts, cb) { this.subscribes.push(topic); setImmediate(() => cb(null, [{ topic, qos: 0 }])); }
    unsubscribe(topic, cb) { this.unsubscribes.push(topic); setImmediate(() => cb(null)); }
  }
  const sandbox = { module: { exports: {} }, require: id => {
    if (id === 'mqtt') return { connect: () => { const c = new Client(); clients.push(c); return c; } };
    if (id === 'ws') return class { constructor() { throw new Error('Network forbidden in test'); } };
    if (id === 'node:crypto') return require(id);
    if (id === './auth') return Auth;
    throw new Error('Unexpected import ' + id);
  }, URL, Buffer, setTimeout, clearTimeout };
  vm.runInNewContext(read('lib/ziggo.js'), sandbox);
  return { api: sandbox.module.exports, clients };
}

test('status processing continues during and after the cleanup on the shared status connection', T, async () => {
  const z = realStatusMonitor(); const statuses = []; let errors = 0;
  const client = z.api.monitorStatus({ mqttBroker: { URL: 'wss://fake.invalid' } }, { householdId: 'PRIVATE_HOUSEHOLD' }, 'PRIVATE_BOX', 'mock',
    { onStatus: m => statuses.push(m.state), onSubscribed: () => {}, onError: () => errors++ });
  client.connected = true; client.emit('connect'); await tick(); await flush();
  const p = clearRetainedCommand(client, TOPIC);
  client.emit('message', STATUS, Buffer.from('{"state":"ONLINE_RUNNING"}'), { retain: false });
  assert.equal((await p).outcome, 'confirmed');
  client.emit('message', STATUS, Buffer.from('{"state":"ONLINE_STANDBY"}'), { retain: false });
  assert.deepEqual(statuses, ['ONLINE_RUNNING', 'ONLINE_STANDBY']);
  assert.deepEqual(client.subscribes, [STATUS]); assert.deepEqual(client.unsubscribes, []);
  assert.deepEqual(plain(client.publishes), [{ topic: TOPIC, size: 0, qos: 2, retain: true }]);
  assert.equal(errors, 0); assert.equal(z.clients.length, 1, 'no extra connection');
});

