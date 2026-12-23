'use strict';
// Several Mediaboxes on one Ziggo account: choosing a box while pairing, Repair,
// and strict separation of status, commands, sessions and diagnostics.
// Fully offline: Homey, HTTP, MQTT and WebSocket are mocks with synthetic data.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const Auth = require('../lib/auth'), ui = require('../lib/ui');
const PowerController = require('../lib/power-controller');
const { DiagnosticCompactor } = require('../lib/diagnostic-compactor');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const locales = { en: require('../locales/en.json'), nl: require('../locales/nl.json') };
const lookup = (lang, key) => key.split('.').reduce((v, k) => v?.[k], locales[lang]);
const plain = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
global.fetch = () => { throw Error('External network forbidden'); };

const A = { deviceId: 'SYN-BOX-0000AAAA', name: 'Woonkamer' };
const B = { deviceId: 'SYN-BOX-0000BBBB', name: 'Slaapkamer' };
const C = { deviceId: 'SYN-BOX-0000CCCC', name: 'Zolder' };

function loadDriver(ziggo, added = []) {
  const box = { module: { exports: {} }, require: id => id === 'homey'
    ? { Driver: class { log() {} getDevices() { return added.map(id => ({ getData: () => ({ id }) })); } } }
    : id === '../../lib/ziggo' ? ziggo : Auth };
  vm.runInNewContext(read('drivers/ziggo_next/driver.js'), box);
  const driver = new box.module.exports(), logs = [];
  driver.homey = { app: { recordDiag: line => logs.push(line) } };
  return { driver, logs };
}

function pairing(boxes, { added = [], lang = 'nl', createFails = false, doneFails = false } = {}) {
  const calls = { login: 0, create: 0, done: 0 }, handlers = {}, created = [], options = { doneFails };
  const ziggo = {
    login: async () => { const n = ++calls.login; return { config: {}, cookies: 'sid=SECRET_' + n,
      session: { username: 'user', householdId: 'SECRET_HOUSE', accessToken: 'SECRET_ACCESS_' + n, refreshToken: 'SECRET_REFRESH_' + n } }; },
    getDevices: async () => ({ devices: boxes, customer: {} }),
  };
  const { driver, logs } = loadDriver(ziggo, added);
  const ready = driver.onPair({ setHandler: (name, fn) => { handlers[name] = fn; }, emit: async () => {} });
  const element = () => {
    const e = { value: '', disabled: false, style: {}, children: [], text: '',
      addEventListener: (name, fn) => { e[name] = fn; }, appendChild: child => { e.children.push(child); } };
    Object.defineProperty(e, 'textContent', { get: () => e.text, set: v => { e.text = v; e.children = []; } });
    return e;
  };
  const elements = {}, el = id => (elements[id] ||= element()), screen = [];
  const Homey = { __: key => lookup(lang, key), setTitle() {}, on() {},
    emit: async (name, data) => { await ready; const reply = await handlers[name](data); screen.push(plain(reply)); return reply; },
    createDevice: async device => { calls.create++; if (createFails) throw Error('SECRET_HOST'); created.push(plain(device)); added.push(device.data.id); },
    done: async () => { calls.done++; if (options.doneFails) throw Error('SECRET_DONE'); } };
  const html = read('drivers/ziggo_next/pair/ziggo_login.html');
  vm.runInNewContext(html.match(/<script type="application\/javascript">([\s\S]*?)<\/script>/)[1],
    { Homey, document: { getElementById: el, createElement: element } });
  const signIn = async () => { el('username').value = 'user'; el('password').value = 'SECRET_PASSWORD'; el('pair').click(); await flush(); };
  const choices = () => el('boxes').children.filter(e => e.click);
  const choose = async index => { choices()[index].click(); await flush(); };
  return { calls, handlers, created, logs, screen, el, choices, choose, signIn, options, added };
}

test('one Mediabox pairs directly, exactly as before, without a choice', async () => {
  const h = pairing([A]); await h.signIn();
  assert.equal(h.choices().length, 0); assert.equal(h.calls.login, 1);
  assert.deepEqual(h.created, [{ name: 'Woonkamer', data: { id: A.deviceId }, store: {
    username: 'user', householdId: 'SECRET_HOUSE', accessToken: 'SECRET_ACCESS_1', refreshToken: 'SECRET_REFRESH_1',
    refreshTokenExpiry: null, hashedCustomerId: null, cookieHeader: 'sid=SECRET_1' } }]);
});

for (const lang of ['nl', 'en']) test('several boxes: nothing is added until the user chooses: ' + lang, async () => {
  const h = pairing([A, B, C], { lang }); await h.signIn();
  assert.equal(h.calls.create, 0); assert.equal(h.el('status').textContent, lookup(lang, 'pair.choose'));
  assert.equal(h.el('password').value, ''); assert.equal(h.el('pair').style.display, 'none');
  assert.deepEqual(h.choices().map(e => e.textContent), ['AAAA', 'BBBB', 'CCCC']
    .map((code, i) => `${[A, B, C][i].name} (${lookup(lang, 'pair.boxCode')} ${code})`));
  assert.doesNotMatch(JSON.stringify(h.screen), /SECRET|SYN-BOX/, 'the choice contains no session data or full identifiers');
  await h.choose(1);
  assert.equal(h.created.length, 1); assert.equal(h.created[0].data.id, B.deviceId); assert.equal(h.created[0].name, 'Slaapkamer');
  assert.equal(h.calls.done, 1); assert.equal(h.choices().length, 0);
  assert.doesNotMatch(h.logs.join('\n'), /SECRET|SYN-BOX|Woonkamer|Slaapkamer/);
});

test('each box is added with a sign-in of its own; an added box cannot be chosen again', async () => {
  const added = [], first = pairing([A, B], { added }); await first.signIn(); await first.choose(0);
  const second = pairing([A, B], { added }); second.calls.login = 1; await second.signIn();
  assert.deepEqual(second.choices().map(e => e.disabled), [true, false]);
  assert.match(second.choices()[0].textContent, /staat al in Homey/);
  await second.choose(0); assert.equal(second.calls.create, 0);
  await assert.rejects(second.handlers.select_ziggo({ index: 0 }), /PAIR_ALREADY_ADDED/);
  await second.choose(1); assert.equal(second.created[0].data.id, B.deviceId);
  assert.notEqual(first.created[0].store.refreshToken, second.created[0].store.refreshToken);
  assert.notEqual(first.created[0].store.accessToken, second.created[0].store.accessToken);
});

for (const [boxes, added] of [[[A], [A]], [[A, B], [A, B]]]) test(`all ${boxes.length} box(es) already in Homey: clear message, nothing added`, async () => {
  const h = pairing(boxes, { added: added.map(b => b.deviceId) }); await h.signIn();
  assert.equal(h.el('status').textContent, lookup('nl', 'pair.alreadyAdded')); assert.equal(h.calls.create, 0);
});

test('double click adds one device', async () => {
  const h = pairing([A, B]); await h.signIn(); const [a, b] = h.choices(); a.click(); a.click(); b.click(); await flush();
  assert.equal(h.calls.create, 1); assert.equal(h.created[0].data.id, A.deviceId);
});

test('a choice is valid once, only for listed boxes, and expires when the screen closes', async () => {
  const h = pairing([A, B]);
  await assert.rejects(h.handlers.select_ziggo({ index: 0 }), /PAIR_CHOICE_EXPIRED/);
  await h.signIn();
  for (const data of [undefined, null, {}, { index: -1 }, { index: 2 }, { index: '0' }, { index: 0.5 }, { index: 'constructor' }]) {
    await assert.rejects(h.handlers.select_ziggo(data), /PAIR_CHOICE_EXPIRED/);
  }
  await h.handlers.select_ziggo({ index: 0 });
  await assert.rejects(h.handlers.select_ziggo({ index: 1 }), /PAIR_CHOICE_EXPIRED/, 'one sign-in never serves two boxes');
  const closed = pairing([A, B]); await closed.signIn(); await closed.handlers.disconnect();
  await closed.choose(0);
  assert.equal(closed.calls.create, 0); assert.equal(closed.el('status').textContent, lookup('nl', 'pair.choiceExpired'));
  assert.equal(closed.el('pair').disabled, false); assert.equal(closed.el('pair').style.display, '');
});

test('missing, equal and friendly names stay distinguishable in the list and in Homey', async () => {
  const boxes = [{ deviceId: 'SYN-1-0042' }, { deviceId: 'SYN-2-0042' }, { deviceId: 'SYN-0003', name: 'Tv' }, { deviceId: 'SYN-0004', name: 'Tv' },
    { deviceId: 'SYN-0005', settings: { deviceFriendlyName: ' Keuken ' } }];
  const names = [];
  for (let i = 0; i < boxes.length; i++) {
    const h = pairing(boxes); await h.signIn();
    assert.equal(new Set(h.choices().map(e => e.textContent)).size, boxes.length);
    await h.choose(i); names.push(h.created[0].name);
  }
  assert.equal(new Set(names).size, boxes.length);
  assert.match(names[0], /^Ziggo Next Mini \(.*0042\)$/); assert.match(names[2], /^Tv \(/); assert.equal(names[4], 'Keuken');
});

test('unusable or repeated entries are not offered and never cause an automatic choice', async () => {
  const h = pairing([null, { deviceId: ' ' }, { deviceId: 42 }, A, { ...A }]); await h.signIn();
  assert.equal(h.choices().length, 1); assert.equal(h.calls.create, 0);
  const none = pairing([{}, { deviceId: 42 }]); await none.signIn();
  assert.equal(none.el('status').textContent, lookup('nl', 'pair.invalidDevice'));
});

test('a failed creation after choosing is never retried; a failed close only retries closing', async () => {
  const h = pairing([A, B], { createFails: true }); await h.signIn(); await h.choose(0);
  assert.equal(h.el('status').textContent, lookup('nl', 'pair.addFailed')); assert.equal(h.el('pair').disabled, true);
  const d = pairing([A, B], { doneFails: true }); await d.signIn(); await d.choose(0);
  assert.equal(d.el('status').textContent, lookup('nl', 'pair.finishFailed')); assert.equal(d.el('pair').style.display, '');
  d.options.doneFails = false; d.el('pair').click(); await flush();
  assert.equal(d.calls.create, 1); assert.equal(d.calls.login, 1); assert.equal(d.calls.done, 2);
});

test('Repair finds the box of the device among several and refuses when it is missing', async () => {
  for (const [boxes, ok] of [[[A], true], [[A, B], true], [[B, A], true], [[null, A], true], [[B, C], false], [[B], false], [[], false]]) {
    let handler, saved = null, restarts = 0;
    const { driver } = loadDriver({ login: async () => ({ session: { username: 'u', householdId: 'h', accessToken: 'new', refreshToken: 'r' }, config: {}, cookies: '' }),
      getDevices: async () => ({ devices: boxes, customer: {} }) });
    await driver.onRepair({ setHandler: (_, fn) => { handler = fn; } }, { getData: () => ({ id: A.deviceId }),
      repairSession: async authenticate => { saved = await authenticate(); }, startStatusMonitor: async () => { restarts++; } });
    const repair = handler({ username: 'u', password: 'p' });
    if (ok) { await repair; assert.equal(saved.session.accessToken, 'new'); assert.equal(restarts, 1); }
    else { await assert.rejects(repair, /komt niet overeen/); assert.equal(saved, null); assert.equal(restarts, 0); }
  }
});

// Two real device.js instances on the real ziggo.js, auth.js and power controller.
async function twoDevices(t, { tokens = [['access-a', 'refresh-a'], ['access-b', 'refresh-b']], valid = ['access-a', 'access-b'], refreshable = tokens.map(x => x[1]) } = {}) {
  const clients = [], published = [], server = { valid: new Set(valid), refresh: new Set(refreshable), count: 0 };
  class Client extends EventEmitter {
    constructor() { super(); this.topics = []; clients.push(this); setImmediate(() => this.emit('connect')); }
    subscribe(topic, opts, cb) { this.topics.push(topic); setImmediate(() => cb(null, [{ qos: 0 }])); }
    publish(topic, payload, opts, cb) { published.push({ topic, key: JSON.parse(payload).status.w3cKey, opts: plain(opts) }); setImmediate(() => cb(null)); }
    end() {}
  }
  const reply = (status, data) => ({ status, ok: status < 300, headers: { get: () => null, getSetCookie: () => [] }, text: async () => JSON.stringify(data) });
  const fetch = async (url, options) => {
    if (url.endsWith('backoffice.json')) return reply(200, { authorizationService: { URL: 'https://x.invalid' }, mqttBroker: { URL: 'wss://x.invalid' } });
    if (url.endsWith('/mqtt/token')) return server.valid.has(options.headers['X-OESP-Token']) ? reply(200, { token: 'mqtt' }) : reply(401, {});
    if (!server.refresh.delete(JSON.parse(options.body).refreshToken)) return reply(401, {});
    const n = ++server.count; server.valid.add('access-' + n); server.refresh.add('refresh-' + n);
    return reply(200, { accessToken: 'access-' + n, refreshToken: 'refresh-' + n });
  };
  class AuthClient extends Auth.AuthClient { constructor(options) { super({ ...options, fetch }); } }
  const auth = { ...Auth, AuthClient };
  const load = (file, mocks, globals = {}) => {
    const box = { module: { exports: {} }, require: id => { if (id in mocks) return mocks[id]; throw Error('Unexpected import ' + id); },
      Buffer, URL, setTimeout, clearTimeout, setInterval, clearInterval, ...globals };
    vm.runInNewContext(read(file), box); return box.module.exports;
  };
  const ziggo = load('lib/ziggo.js', { mqtt: { connect: () => new Client() }, ws: class {}, 'node:crypto': require('node:crypto'), './auth': auth });
  const App = load('app.js', { homey: { App: class { log() {} } }, './lib/mqtt-history': require('../lib/mqtt-history'),
    './lib/ui': ui, './lib/diagnostic-compactor': require('../lib/diagnostic-compactor') });
  const settings = {}, app = new App();
  app.homey = { settings: { get: k => settings[k], set: async (k, v) => { settings[k] = v; } } };
  const Device = load('drivers/ziggo_next/device.js', { homey: { Device: class { log() {} } }, '../../lib/ui': ui, '../../lib/ziggo': ziggo,
    '../../lib/power-controller': PowerController, '../../lib/auth': auth });
  const devices = [];
  t.after(() => Promise.all(devices.map(d => d.onDeleted())));
  for (const [i, id] of ['box-a', 'box-b'].entries()) {
    const d = new Device(), store = { username: 'u', householdId: 'house', accessToken: tokens[i][0], refreshToken: tokens[i][1], refreshTokenExpiry: null, hashedCustomerId: null, cookieHeader: '' };
    Object.assign(d, { homey: { app }, store, values: {}, listeners: {}, available: true, getData: () => ({ id }), hasCapability: () => true,
      registerCapabilityListener: (cap, fn) => { d.listeners[cap] = fn; }, getStoreValue: k => store[k], setStoreValue: async (k, v) => { store[k] = v; },
      getCapabilityValue: k => d.values[k], setCapabilityValue: async (k, v) => { d.values[k] = v; }, setWarning: async () => {}, unsetWarning: async () => {},
      setAvailable: async () => { d.available = true; }, setUnavailable: async () => { d.available = false; } });
    devices.push(d); await d.onInit(); await wait(30);
  }
  // The broker offers every status to every connection, like a careless server would.
  const status = async (id, state) => { for (const c of clients) if (c.topics.length) c.emit('message', `house/${id}/status`, Buffer.from(JSON.stringify({ source: id, state })), {}); await wait(5); };
  return { a: devices[0], b: devices[1], clients, published, status, settings, server };
}

test('status and commands of two boxes on one account never cross', async t => {
  const h = await twoDevices(t);
  assert.deepEqual(h.clients.map(c => c.topics), [['house/box-a/status'], ['house/box-b/status']]);
  await h.status('box-a', 'ONLINE_RUNNING'); assert.deepEqual([h.a.values.onoff, h.b.values.onoff], [true, undefined]);
  await h.status('box-b', 'ONLINE_STANDBY'); assert.deepEqual([h.a.values.onoff, h.b.values.onoff], [true, false]);
  let confirmed = false; const on = h.b.listeners.onoff(true).then(() => { confirmed = true; }); await wait(30);
  assert.deepEqual(h.published, [{ topic: 'house/box-b', key: 'Power', opts: { qos: 2, retain: false } }]);
  await h.status('box-a', 'ONLINE_RUNNING'); assert.equal(confirmed, false, 'status of box A cannot confirm a command to box B');
  await h.status('box-b', 'ONLINE_RUNNING'); await on; h.published.length = 0;
  await Promise.all([h.a.goToChannel(12), h.b.goToChannel(34)]); await h.a.sendKey('TV');
  const keys = topic => h.published.filter(p => p.topic === topic).map(p => p.key);
  assert.deepEqual(keys('house/box-a'), ['1', '2', 'TV']); assert.deepEqual(keys('house/box-b'), ['3', '4']);
  assert.ok(h.published.every(p => p.opts.retain === false));
});

test('sessions renew independently when every box has its own sign-in', async t => {
  const h = await twoDevices(t, { valid: [] });
  assert.equal(h.server.count, 2); assert.deepEqual([h.a.available, h.b.available], [true, true]);
  assert.notEqual(h.a.store[Auth.STORE_KEY].session.refreshToken, h.b.store[Auth.STORE_KEY].session.refreshToken);
});

test('a rejected session or removal of one box leaves the other working', async t => {
  const h = await twoDevices(t, { valid: ['access-b'], refreshable: [] });
  assert.deepEqual([h.a.available, h.b.available], [false, true], 'only box A asks for Repair');
  await h.b.sendKey('Enter'); assert.equal(h.published.at(-1).topic, 'house/box-b');
  await h.a.onDeleted(); await h.status('box-b', 'ONLINE_RUNNING'); await h.b.sendKey('Enter');
  assert.equal(h.b.available, true); assert.equal(h.b.values.onoff, true); assert.equal(h.published.at(-1).topic, 'house/box-b');
});

test('a second device is recognisable in the log; the first keeps the existing format; no identifiers', async t => {
  const h = await twoDevices(t); await h.status('box-a', 'ONLINE_RUNNING'); await h.status('box-b', 'ONLINE_STANDBY');
  const accepted = h.settings.diagnosticLog.filter(line => line.includes('status.accepted'));
  assert.match(accepted[0], /^\S+ POWER /); assert.match(accepted[1], /^\S+ \[device 2\] POWER /);
  assert.equal(h.settings.diagnosticLog.filter(l => /AUTH summary/.test(l)).length, 2, 'summaries are kept per device');
  assert.doesNotMatch(JSON.stringify(h.settings), /box-a|box-b|house|access-|refresh-/);
});

test('summaries of two devices sharing one log are never merged', () => {
  const lines = [], one = new DiagnosticCompactor(), two = new DiagnosticCompactor('[device 2] '), time = '2026-12-23T10:00:00.000Z';
  const message = 'AUTH auth.request {"phase":"config"}';
  for (let i = 0; i < 3; i++) { one.append(lines, message, time); two.append(lines, message, time); }
  assert.equal(lines.length, 2); for (const line of lines) assert.match(line, /"request.config":3/);
});
