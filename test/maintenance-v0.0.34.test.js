'use strict';
// Regression tests for the v0.0.34 maintenance update: clearer user texts and
// manifest-based version logging. Behavior of v0.0.31 must remain unchanged.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const PowerController = require('../lib/power-controller');
const ui = require('../lib/ui');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const locales = { en: require('../locales/en.json'), nl: require('../locales/nl.json') };
const lookup = (locale, key) => key.split('.').reduce((v, k) => v?.[k], locales[locale]);
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

const expected = {
  nl: {
    'status.waiting': 'Wachten op de status van je Ziggo Next. Zet de mediabox aan of uit met de originele Ziggo-afstandsbediening. Zodra Homey de status ontvangt, werkt de aan/uit-bediening weer. Blijft de melding staan? Probeer het opnieuw.',
    'status.pending': 'Homey wacht maximaal 10 seconden op de status van je Ziggo Next. Er is nog niets verstuurd.',
    'status.expired': 'Homey heeft de status van je Ziggo Next niet op tijd ontvangen. Er is niets verstuurd. Zet je Ziggo Next aan of uit met de originele Ziggo-afstandsbediening en probeer het daarna opnieuw.',
  },
  en: {
    'status.waiting': "Waiting for your Ziggo Next's status. Turn the box on or off using the original Ziggo remote. Once Homey receives the status, on/off control will work again. If the message remains, try again.",
    'status.pending': "Homey is waiting up to 10 seconds for your Ziggo Next's status. Nothing has been sent yet.",
    'status.expired': "Homey did not receive your Ziggo Next's status in time. Nothing was sent. Turn your Ziggo Next on or off using the original Ziggo remote, then try again.",
  },
};
const updatedKeys = ['status.waiting', 'status.pending', 'status.expired', 'pair.intro', 'pair.done',
  'repair.intro', 'repair.done', 'settings.statusHelp'];

function deviceHarness(locale) {
  const warnings = [];
  const box = { module: { exports: {} }, require: id => id === 'homey' ? { Device: class {} }
    : id === '../../lib/ui' ? ui : id.includes('power-controller') ? PowerController
      : id.includes('/auth') ? require('../lib/auth') : {}, setTimeout, clearTimeout, setInterval, clearInterval };
  vm.runInNewContext(read('drivers/ziggo_next/device.js'), box);
  const device = new box.module.exports(); device.warningQueue = Promise.resolve();
  device.diag = () => {}; device.homey = { __: key => lookup(locale, key) };
  device.setWarning = async message => { warnings.push(message); };
  device.unsetWarning = async () => { warnings.push(null); };
  device.power = { connected: true, tx: null };
  return { device, warnings };
}

function loadApp(homey) {
  const logs = [], diags = [], listeners = {};
  const box = { module: { exports: {} }, require: id => {
    if (id === 'homey') return { App: class { log(line) { logs.push(line); } } };
    if (id === './lib/ui') return ui;
    if (id === './lib/mqtt-history') return require('../lib/mqtt-history');
    if (id === './lib/diagnostic-compactor') return require('../lib/diagnostic-compactor');
    throw Error('Unexpected import: ' + id);
  } };
  vm.runInNewContext(read('app.js'), box);
  const app = new box.module.exports();
  app.homey = { flow: { getActionCard: id => ({ registerRunListener: fn => { listeners[id] = fn; } }) }, ...homey };
  app.recordDiag = line => diags.push(line);
  return { app, logs, diags, listeners };
}

function loadDriver(homey) {
  const logs = [];
  const box = { module: { exports: {} }, require: id => {
    if (id === 'homey') return { Driver: class { log(line) { logs.push(line); } } };
    if (id === '../../lib/ziggo') return {};
    if (id === '../../lib/auth') return require('../lib/auth');
    throw Error('Unexpected import: ' + id);
  } };
  vm.runInNewContext(read('drivers/ziggo_next/driver.js'), box);
  const driver = new box.module.exports(); driver.homey = homey;
  return { driver, logs };
}

for (const locale of ['nl', 'en']) {
  test('initial-status texts are the agreed user wording: ' + locale, () => {
    for (const [key, value] of Object.entries(expected[locale])) assert.equal(lookup(locale, key), value, key);
  });

  test('initial-status texts appear as device warnings: ' + locale, async () => {
    const h = deviceHarness(locale);
    for (const [event, key] of [['connection.ready', 'waiting'], ['status.initialCandidate', 'waiting'],
      ['initialization.waiting', 'pending'], ['initialization.cancelled', 'expired']]) {
      h.device.powerDiagnostic(event, {}); await h.device.warningQueue;
      assert.equal(h.warnings.at(-1), expected[locale]['status.' + key], event);
    }
    h.device.powerDiagnostic('status.accepted', {}); await h.device.warningQueue;
    assert.equal(h.warnings.at(-1), null);
  });

  test('initial-status texts appear as error messages: ' + locale, () => {
    const homey = { __: key => lookup(locale, key) };
    for (const internal of ['Geen betrouwbare actuele Powerstatus. Wacht op live Ziggo-status.',
      'Powerstatus niet meer betrouwbaar.', 'Powerstatus onbekend.']) {
      assert.equal(ui.userError(homey, Error(internal)).message, expected[locale]['status.waiting'], internal);
    }
    assert.equal(ui.userError(homey, Error('Geen betrouwbare beginstatus ontvangen; Power is niet verstuurd.')).message,
      expected[locale]['status.expired']);
  });

  test('updated user texts avoid technical terms and explain the original remote: ' + locale, () => {
    for (const key of updatedKeys) {
      const value = lookup(locale, key);
      assert.equal(typeof value, 'string', key);
      assert.doesNotMatch(value, /live status|live-status|MQTT|retained|Power-opdracht|Power command|Power wordt|sending Power/i, key);
      assert.match(value, /Ziggo Next/, key);
    }
    for (const key of ['status.waiting', 'status.expired', 'pair.intro', 'pair.done', 'repair.intro', 'repair.done', 'settings.statusHelp']) {
      assert.match(lookup(locale, key), locale === 'nl' ? /originele Ziggo-afstandsbediening/ : /original Ziggo remote/, key);
    }
  });
}

test('pair.intro keeps privacy information and explains choosing a Mediabox', () => {
  assert.match(lookup('nl', 'pair.intro'), /^Je wachtwoord wordt alleen gebruikt om aan te melden en wordt niet opgeslagen\. Sessietokens en cookies worden op Homey bewaard om de verbinding te onderhouden\. Heb je meerdere Mediaboxen\? Dan kies je er na het aanmelden één\. /);
  assert.match(lookup('en', 'pair.intro'), /^Your password is used only to sign in and is not stored\. Session tokens and cookies are saved on Homey to maintain the connection\. If you have more than one Mediabox, you choose one after signing in\. /);
});

test('HTML default texts and pairing fallback match the English translations', () => {
  for (const file of ['drivers/ziggo_next/pair/ziggo_login.html', 'drivers/ziggo_next/repair/ziggo_repair.html', 'settings/index.html']) {
    const html = read(file); let checked = 0;
    for (const [, key, inline] of html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<]*)</g)) {
      if (inline) { assert.equal(inline, lookup('en', key), file + ': ' + key); checked++; }
    }
    assert.ok(checked > 1, file);
  }
  const fallback = JSON.parse(read('drivers/ziggo_next/pair/ziggo_login.html').match(/var fallback = (\{.*?\});/)[1]);
  for (const [key, value] of Object.entries(fallback)) assert.equal(value, lookup('en', key), 'fallback ' + key);
  assert.ok(fallback['pair.intro'] && fallback['pair.done']);
});

test('app and driver report the manifest version in startup diagnostics', async () => {
  const version = require('../app.json').version;
  const a = loadApp({ manifest: { version } }); await a.app.onInit();
  assert.deepEqual(a.logs, [`Ziggo Next v${version} gestart.`]);
  assert.deepEqual(a.diags, [`APP v${version} gestart`]);
  const d = loadDriver({ manifest: { version } }); await d.driver.onInit();
  assert.deepEqual(d.logs, [`Ziggo Next-driver v${version} gestart.`]);
});

test('startup logging is safe when manifest data is missing', async () => {
  for (const homey of [{}, { manifest: undefined }, { manifest: {} }, { manifest: { version: '' } }]) {
    const a = loadApp(homey); await a.app.onInit();
    assert.deepEqual(a.diags, ['APP vonbekend gestart']);
    const d = loadDriver(homey); await d.driver.onInit();
    assert.deepEqual(d.logs, ['Ziggo Next-driver vonbekend gestart.']);
  }
  const d = loadDriver(undefined); await d.driver.onInit();
  assert.deepEqual(d.logs, ['Ziggo Next-driver vonbekend gestart.']);
});

test('startup log lines contain no fixed version numbers; all version fields agree', () => {
  assert.doesNotMatch(read('app.js'), /v\d+\.\d+\.\d+/);
  assert.doesNotMatch(read('drivers/ziggo_next/driver.js'), /v\d+\.\d+\.\d+/);
  const lock = require('../package-lock.json');
  const versions = [require('../app.json').version, require('../.homeycompose/app.json').version,
    require('../package.json').version, lock.version, lock.packages[''].version,
    Object.keys(JSON.parse(read('.homeychangelog.json')))[0]];
  assert.deepEqual(new Set(versions).size, 1, versions.join(','));
});

test('Power control is preserved: retained status never sends, live status sends exactly once', async () => {
  const h = deviceHarness('nl'); let sends = 0;
  h.device.power = new PowerController({ timers: { setTimeout() { return 1; }, clearTimeout() {} },
    prepare: async () => async ({ onPublish }) => { if (onPublish()) sends++; }, journal: async () => {},
    log: (event, fields) => h.device.powerDiagnostic(event, fields) });
  const power = h.device.power;
  power.connect(1); await h.device.warningQueue;
  assert.equal(h.warnings.at(-1), expected.nl['status.waiting']);
  power.observe(false, { generation: 1, retain: true });
  const request = power.request(true); await flush(); await h.device.warningQueue;
  assert.equal(sends, 0); assert.equal(h.warnings.at(-1), expected.nl['status.pending']);
  power.observe(false, { generation: 1 }); await flush();
  assert.equal(sends, 1);
  power.observe(true, { generation: 1 }); await request; await flush(); await h.device.warningQueue;
  assert.equal(sends, 1); assert.equal(h.warnings.at(-1), null);
  await power.request(true); assert.equal(sends, 1); // same state: no extra command
  power.close();
});

test('Flow cards, channel capabilities, app ID and driver ID are unchanged', () => {
  const manifest = require('../app.json');
  assert.equal(manifest.id, 'nl.koos.ziggonextpoc');
  assert.equal(manifest.sdk, 3);
  assert.deepEqual(manifest.drivers.map(d => d.id), ['ziggo_next']);
  assert.deepEqual(manifest.drivers[0].capabilities, ['onoff', 'ziggo_power', 'ziggo_channel_up', 'ziggo_channel_down',
    'ziggo_digit_1', 'ziggo_digit_2', 'ziggo_digit_3', 'ziggo_digit_4', 'ziggo_digit_5', 'ziggo_digit_6', 'ziggo_digit_7',
    'ziggo_digit_8', 'ziggo_digit_9', 'ziggo_digit_0', 'ziggo_ok', 'ziggo_back', 'ziggo_nav_up', 'ziggo_nav_down',
    'ziggo_nav_left', 'ziggo_nav_right']);
  assert.deepEqual(Object.keys(manifest.flow), ['actions']);
  assert.deepEqual(manifest.flow.actions.map(a => a.id), ['go_to_channel', 'return_to_live_tv']);
  assert.ok(!manifest.drivers[0].capabilities.some(c => c === 'channel_up' || c === 'channel_down'));
});

test('channel action and live-TV action keep their registered handlers after version logging', async () => {
  const a = loadApp({ manifest: { version: '0.0.34' } }); await a.app.onInit();
  assert.deepEqual(Object.keys(a.listeners).sort(), ['go_to_channel', 'return_to_live_tv']);
  const calls = [];
  const device = { goToChannel: async n => { calls.push(['channel', n]); }, sendKey: async k => { calls.push(['key', k]); } };
  assert.equal(await a.listeners.go_to_channel({ device, channel: '12' }), true);
  assert.equal(await a.listeners.return_to_live_tv({ device }), true);
  assert.deepEqual(calls, [['channel', 12], ['key', 'TV']]);
});
