'use strict';
// Safety of the retained-command removal under mqtt.js 5.16.0 timeouts and
// disconnects. Real mqtt.js client against a local in-memory MQTT 3.1.1 broker.
const test = require('node:test'), assert = require('node:assert/strict');
const { Duplex } = require('node:stream');
const { MqttClient } = require('mqtt');
const mqttPacket = require('mqtt-packet');
const { clearRetainedCommand } = require('../lib/retained-cleanup');
const T = { timeout: 8000 };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const TOPIC = 'PRIVATE_HOUSEHOLD/PRIVATE_BOX';
const OTHER = 'PRIVATE_HOUSEHOLD/OTHER_BOX';
const STATUS = TOPIC + '/status';

// policy(publishPacket) → 'ack' | 'silent' | 'drop' | { pubrecDelay } | { pubcompDelay } | 'drop_on_pubrel'
function localBroker(policy) {
  const b = { policy, publishes: [], pubrels: [], connects: 0, streams: [], retained: new Map([[TOPIC, Buffer.from('{"w3cKey":"Power"}')]]) };
  const kind = new Map(); // messageId → policy result of its PUBLISH
  b.streamBuilder = () => {
    const parser = mqttPacket.parser({ protocolVersion: 4 });
    const s = new Duplex({ read() {}, write(chunk, _e, cb) { parser.parse(chunk); cb(); } });
    const send = p => { if (!s.destroyed) s.push(mqttPacket.generate(p, { protocolVersion: 4 })); };
    b.streams.push(s);
    b.sendStatus = state => send({ cmd: 'publish', topic: STATUS, payload: JSON.stringify({ state }), qos: 0, retain: false });
    parser.on('packet', p => {
      if (p.cmd === 'connect') { b.connects++; send({ cmd: 'connack', returnCode: 0, sessionPresent: false }); return; }
      if (p.cmd === 'subscribe') { send({ cmd: 'suback', messageId: p.messageId, granted: p.subscriptions.map(x => (x.topic === TOPIC ? 128 : 0)) }); return; }
      if (p.cmd === 'pubrel') {
        b.pubrels.push(p.messageId);
        const k = kind.get(p.messageId);
        if (k === 'drop_on_pubrel') { s.destroy(); return; }
        if (k?.pubcompDelay) { setTimeout(() => send({ cmd: 'pubcomp', messageId: p.messageId }), k.pubcompDelay); return; }
        send({ cmd: 'pubcomp', messageId: p.messageId });
        return;
      }
      if (p.cmd !== 'publish') return;
      b.publishes.push({ topic: p.topic, size: p.payload.length, qos: p.qos, retain: p.retain, dup: p.dup });
      const k = b.policy(p);
      kind.set(p.messageId, k);
      if (k === 'drop') { s.destroy(); return; }
      if (k === 'silent') return;
      if (p.retain) { if (p.payload.length === 0) b.retained.delete(p.topic); else b.retained.set(p.topic, p.payload); }
      const ack = () => send(p.qos === 2 ? { cmd: 'pubrec', messageId: p.messageId } : { cmd: 'puback', messageId: p.messageId });
      if (p.qos === 0) return;
      if (k?.pubrecDelay) setTimeout(ack, k.pubrecDelay); else ack();
    });
    return s;
  };
  return b;
}
const isCleanup = p => p.topic === TOPIC && p.payload.length === 0 && p.retain;
async function connectedClient(broker, reconnectPeriod = 40) {
  const client = new MqttClient(broker.streamBuilder, { protocolVersion: 4, reconnectPeriod, clientId: 'safety', keepalive: 0 });
  const errors = [];
  client.on('error', e => errors.push(e.message));
  await new Promise(resolve => client.once('connect', resolve));
  return { client, errors };
}
const publishCb = (client, topic, payload, opts) => {
  const r = { done: false, err: undefined };
  r.promise = new Promise(resolve => client.publish(topic, payload, opts, err => { r.done = true; r.err = err ? err.message : null; resolve(); }));
  return r;
};
const reconnect = async (broker, client) => { broker.streams.at(-1).destroy(); await new Promise(resolve => client.once('connect', resolve)); await wait(80); };
const count = (broker, pred) => broker.publishes.filter(pred).length;
const cleanupPub = p => p.topic === TOPIC && p.size === 0 && p.retain;

test('1+2+5: only the cleanup message is withdrawn; another in-flight publish survives, is redelivered and acknowledged; cleanup is never resent', T, async () => {
  const broker = localBroker(() => 'silent');
  const { client, errors } = await connectedClient(broker);
  const other = publishCb(client, OTHER, Buffer.from('{"w3cKey":"4"}'), { qos: 2, retain: false });
  const otherQos1 = publishCb(client, OTHER, Buffer.from('x'), { qos: 1, retain: false });
  await wait(20);
  const before = Object.keys(client.outgoing).map(Number);
  assert.equal(before.length, 2);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 80 });
  assert.deepEqual(r, { outcome: 'uncertain', reason: 'timeout', withdrawn: true });
  assert.deepEqual(Object.keys(client.outgoing).map(Number).sort(), before.sort(), 'exactly the other two remain in flight');
  assert.equal(other.done, false); assert.equal(otherQos1.done, false, 'other callbacks untouched');
  broker.policy = () => 'ack';
  await reconnect(broker, client);
  await Promise.all([other.promise, otherQos1.promise]);
  assert.equal(other.err, null); assert.equal(otherQos1.err, null, 'other publishes complete normally after reconnect');
  assert.equal(count(broker, cleanupPub), 1, 'cleanup published exactly once, never resent');
  assert.ok(count(broker, p => p.topic === OTHER) >= 4, 'other publishes were redelivered by mqtt.js as usual');
  assert.deepEqual(Object.keys(client.outgoing), []);
  assert.deepEqual(errors, []);
  client.end(true);
});

test('1+2: connection loss withdraws only the cleanup message; the other publish is redelivered', T, async () => {
  const broker = localBroker(p => (isCleanup(p) ? 'drop' : 'silent'));
  const { client, errors } = await connectedClient(broker);
  const other = publishCb(client, OTHER, Buffer.from('y'), { qos: 2, retain: false });
  await wait(20);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 2000 });
  assert.deepEqual(r, { outcome: 'uncertain', reason: 'connection_lost', withdrawn: true });
  broker.policy = () => 'ack';
  await new Promise(resolve => client.once('connect', resolve)); await other.promise; await wait(80);
  assert.equal(other.err, null);
  assert.equal(count(broker, cleanupPub), 1);
  assert.deepEqual(errors, []);
  client.end(true);
});

test('3: a late PUBREC after the timeout causes no PUBREL, no new publish, no error and no changed result', T, async () => {
  const broker = localBroker(p => (isCleanup(p) ? { pubrecDelay: 200 } : 'ack'));
  const { client, errors } = await connectedClient(broker);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 60 });
  assert.deepEqual(r, { outcome: 'uncertain', reason: 'timeout', withdrawn: true });
  await wait(300);
  assert.deepEqual(broker.pubrels, [], 'late PUBREC for a withdrawn id is ignored by mqtt.js');
  assert.equal(count(broker, cleanupPub), 1);
  assert.deepEqual(errors, [], 'no client error event (would reach the status monitor)');
  assert.deepEqual(r, { outcome: 'uncertain', reason: 'timeout', withdrawn: true }, 'result unchanged');
  const next = publishCb(client, OTHER, Buffer.from('z'), { qos: 2, retain: false });
  await next.promise; assert.equal(next.err, null, 'next publish gets its own acknowledgement');
  client.end(true);
});

test('3: a late PUBCOMP after the timeout is ignored as well', T, async () => {
  const broker = localBroker(p => (isCleanup(p) ? { pubcompDelay: 200 } : 'ack'));
  const { client, errors } = await connectedClient(broker);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 80 });
  assert.equal(r.outcome, 'uncertain'); assert.equal(r.withdrawn, true);
  await wait(300);
  assert.equal(count(broker, cleanupPub), 1); assert.equal(broker.pubrels.length, 1);
  assert.deepEqual(errors, []); assert.deepEqual(Object.keys(client.outgoing), []);
  client.end(true);
});

test('5: disconnect in the PUBREL stage → neither PUBLISH nor PUBREL of the cleanup is resent after reconnect', T, async () => {
  const broker = localBroker(p => (isCleanup(p) ? 'drop_on_pubrel' : 'ack'));
  const { client, errors } = await connectedClient(broker);
  const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 2000 });
  assert.deepEqual(r, { outcome: 'uncertain', reason: 'connection_lost', withdrawn: true });
  await new Promise(resolve => client.once('connect', resolve)); await wait(100);
  assert.equal(count(broker, cleanupPub), 1); assert.equal(broker.pubrels.length, 1, 'no PUBREL replay');
  assert.deepEqual(errors, []);
  client.end(true);
});

test('4: after confirmed, timeout and lost-connection cases the client keeps working (status, subscribe, publish)', T, async () => {
  for (const policy of [() => 'ack', p => (isCleanup(p) ? 'silent' : 'ack'), p => (isCleanup(p) ? 'drop' : 'ack')]) {
    const broker = localBroker(policy);
    const { client, errors } = await connectedClient(broker);
    const statuses = [];
    client.on('message', (topic, payload) => { if (topic === STATUS) statuses.push(JSON.parse(payload).state); });
    await new Promise((resolve, reject) => client.subscribe(STATUS, { qos: 0 }, err => (err ? reject(err) : resolve())));
    const r = await clearRetainedCommand(client, TOPIC, { timeoutMs: 80 });
    if (r.reason === 'connection_lost') await new Promise(resolve => client.once('connect', resolve));
    await wait(60);
    broker.sendStatus('ONLINE_RUNNING'); await wait(20);
    assert.deepEqual(statuses, ['ONLINE_RUNNING'], `${r.outcome}/${r.reason}: status subscription works`);
    const key = publishCb(client, OTHER, Buffer.from('{"w3cKey":"Power"}'), { qos: 2, retain: false });
    await key.promise; assert.equal(key.err, null, `${r.reason}: a normal QoS 2 publish works`);
    assert.equal(count(broker, cleanupPub), 1);
    assert.equal(client.connected, true);
    assert.deepEqual(errors, []);
    client.end(true);
  }
});
