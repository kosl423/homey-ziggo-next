'use strict';
// "Advanced recovery" on the settings page: runs the real page script with a fake
// DOM and Homey object.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'settings', 'index.html'), 'utf8');
const locales = { en: require('../locales/en.json'), nl: require('../locales/nl.json') };
const UNKNOWN = {
  nl: 'Homey heeft nog geen actuele status van je Ziggo Next ontvangen. Zet de Mediabox met de originele Ziggo-afstandsbediening aan en vervolgens weer in stand-by. Probeer het daarna opnieuw.',
  en: 'Homey has not yet received a current status from your Ziggo Next. Turn the set-top box on using the original Ziggo remote, then put it back into standby. Please try again.',
};

function page(status, locale = 'nl') {
  const elements = {}, calls = [], posts = [], dialogs = [], urls = [];
  // Like a browser: the disabled property is reflected as an attribute with an EMPTY value.
  const el = id => {
    if (elements[id]) return elements[id];
    const tag = html.match(new RegExp(`<[^>]*\\sid="${id}"[^>]*>`))?.[0] || '';
    const classes = new Set((tag.match(/\sclass="([^"]*)"/)?.[1] || '').split(/\s+/).filter(Boolean));
    let attribute = /\sdisabled(?=[\s>=])/.test(tag) ? tag.match(/\sdisabled="([^"]*)"/)?.[1] ?? '' : null;
    return elements[id] = { value: '', checked: false, hidden: false, textContent: '', focus() {}, select() {},
      get disabled() { return attribute !== null; }, set disabled(on) { attribute = on ? '' : null; },
      classList: { toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); } },
      // Homey's own style sheet (_homey-button.css) greys out a button only for these two selectors.
      get grey() { return attribute === 'disabled' || classes.has('is-disabled'); } };
  };
  const p = { status, error: null, el, calls, posts, dialogs, urls };
  const Homey = { __: key => key.split('.').reduce((v, k) => v?.[k], locales[locale]), get: (_, cb) => cb(null, []), alert() {}, ready() {},
    openURL: url => urls.push(url),
    // As in the homey.js that Homey serves: text, ICON, callback. The documentation leaves out the icon.
    confirm: (message, icon, cb) => dialogs.push({ message, icon, cb: (...answer) => { if (typeof cb === 'function') cb(...answer); } }),
    api: (method, url, body, cb) => { calls.push(method + ' ' + url); if (method === 'GET') cb(p.error, p.error ? undefined : p.status); else posts.push({ body: JSON.parse(JSON.stringify(body)), cb }); } };
  const box = { document: { getElementById: el }, navigator: {} };
  vm.runInNewContext(html.match(/<script>\s*([\s\S]*?)<\/script>/)[1], box); box.onHomeyReady(Homey);
  p.text = () => el('recovery-status').textContent;
  p.open = () => { el('recovery').open = true; el('recovery').ontoggle(); return p; };
  p.tick = (value = true) => { el('recovery-consent').checked = value; el('recovery-consent').onchange(); };
  p.click = id => el(id).onclick();
  p.locked = () => el('recovery-run').disabled === true;
  // What the user sees and can do: the property and the visible state must always agree.
  p.state = () => {
    for (const id of ['recovery-run', 'recovery-check']) assert.equal(el(id).grey, el(id).disabled, id + ' looks like it behaves');
    return { consent: !el('recovery-consent').disabled, run: !el('recovery-run').disabled };
  };
  return p;
}
const available = { state: 'available', reason: null, at: null };
const notReady = reason => ({ state: 'not_ready', reason, at: null });

test('nothing is requested until the section is opened; the button starts disabled', () => {
  const p = page(available);
  assert.deepEqual(p.calls, []); assert.ok(p.locked()); assert.equal(p.el('recovery-consent').disabled, true);
  p.open(); p.el('recovery').ontoggle();
  assert.deepEqual(p.calls, ['GET /recovery'], 'once, and read only');
  assert.match(html, /<details id="recovery">/, 'collapsed by default');
});

test('unknown or unreliable status: exactly the agreed text in both languages; recovery is blocked', () => {
  for (const locale of ['nl', 'en']) {
    assert.equal(locales[locale].recovery.statusUnknown, UNKNOWN[locale]);
    const p = page(notReady('status_unknown'), locale).open();
    assert.equal(p.text(), UNKNOWN[locale]);
    p.tick(); p.click('recovery-run');
    assert.ok(p.locked()); assert.equal(p.el('recovery-consent').disabled, true);
    assert.deepEqual(p.dialogs, []); assert.deepEqual(p.calls, ['GET /recovery'], 'showing the message sends no command');
    // Without a connection there is no current status either: same text, plus the cause.
    assert.equal(page(notReady('not_connected'), locale).open().text(), locales[locale].recovery.notConnected + '\n\n' + UNKNOWN[locale]);
  }
});

test('box on and Power busy have their own message and block', () => {
  for (const locale of ['nl', 'en']) for (const [reason, key] of [['box_on', 'boxOn'], ['power_busy', 'powerBusy']]) {
    const p = page(notReady(reason), locale).open(), expected = locales[locale].recovery[key];
    assert.equal(p.text(), expected); assert.notEqual(expected, UNKNOWN[locale]);
    p.tick(); p.click('recovery-run'); assert.ok(p.locked()); assert.deepEqual(p.dialogs, []); assert.equal(p.posts.length, 0);
  }
});

test('checkbox not ticked: no dialog and no request', () => {
  const p = page(available).open();
  assert.equal(p.el('recovery-consent').disabled, false); assert.ok(p.locked());
  p.click('recovery-run'); p.tick(); p.tick(false); p.click('recovery-run');
  assert.deepEqual(p.dialogs, []); assert.equal(p.posts.length, 0);
});

test('Cancel in the Homey dialog, or a dialog error, sends nothing and clears the checkbox', () => {
  for (const answer of [[null, false], [null, undefined], [new Error('x'), true], [null, 'true']]) {
    const p = page(available).open(); p.tick(); p.click('recovery-run');
    assert.equal(p.dialogs.length, 1); assert.equal(p.dialogs[0].message, locales.nl.recovery.confirm);
    p.dialogs[0].cb(...answer);
    assert.equal(p.posts.length, 0); assert.equal(p.el('recovery-consent').checked, false); assert.ok(p.locked());
    p.dialogs[0].cb(null, true); assert.equal(p.posts.length, 0, 'a late second answer is ignored');
    p.tick(); p.click('recovery-run'); assert.equal(p.dialogs.length, 2, 'the user may start again');
  }
});

test('double clicks: one dialog and one request', () => {
  const p = page(available).open(); p.tick();
  p.click('recovery-run'); p.click('recovery-run'); assert.equal(p.dialogs.length, 1);
  p.dialogs[0].cb(null, true); p.dialogs[0].cb(null, true); p.click('recovery-run'); p.click('recovery-check');
  assert.deepEqual(p.posts.map(x => x.body), [{ confirmed: true }]); assert.equal(p.dialogs.length, 1);
});

test('confirmed and uncertain: text shown, controls hidden, nothing sent again, also after reopening', () => {
  for (const [state, outcome] of [['confirmed', 'confirmed'], ['uncertain', 'uncertain']]) {
    const p = page(available).open(); p.tick(); p.click('recovery-run'); p.dialogs[0].cb(null, true);
    p.status = { state, reason: null, at: '2026-12-19T12:00:00.000Z' }; p.posts[0].cb(null, { outcome });
    const expected = locales.nl.recovery[state].replace('{date}', new Date('2026-12-19T12:00:00.000Z').toLocaleString());
    for (const q of [p, page(p.status).open()]) {
      assert.equal(q.text(), expected); assert.equal(q.el('recovery-controls').hidden, true);
      q.tick(); q.click('recovery-run'); assert.ok(q.locked());
    }
    assert.equal(p.posts.length, 1);
  }
});

test('a failed request or unreadable status never unlocks by itself; the stored state decides', () => {
  const p = page(available).open(); p.tick(); p.click('recovery-run'); p.dialogs[0].cb(null, true);
  p.error = new Error('PRIVATE'); p.posts[0].cb(new Error('PRIVATE'));
  assert.equal(p.text(), locales.nl.recovery.statusFailed); assert.ok(p.locked()); assert.equal(p.el('recovery-consent').checked, false);
  p.error = null; p.status = { state: 'uncertain', at: null }; p.click('recovery-check');
  assert.equal(p.text(), locales.nl.recovery.uncertain); assert.equal(p.el('recovery-controls').hidden, true);
  for (const [status, key] of [[{ state: 'blocked' }, 'blocked'], [{ state: 'running' }, 'running'], [{ state: 'unavailable', reason: 'no_device' }, 'unavailable'],
    [{ state: 'unavailable', reason: 'error' }, 'statusFailed'], [{ state: 'new' }, 'statusFailed'], [null, 'statusFailed']]) {
    const q = page(status).open(); assert.equal(q.text(), locales.nl.recovery[key]); assert.ok(q.locked());
  }
});

test('not executed: says nothing was sent, shows why, and needs the checkbox again', () => {
  const p = page(available).open(); p.tick(); p.click('recovery-run'); p.dialogs[0].cb(null, true);
  p.status = notReady('status_unknown'); p.posts[0].cb(null, { outcome: 'not_executed', reason: 'status_unknown' });
  assert.equal(p.text(), locales.nl.recovery.notExecuted + '\n\n' + UNKNOWN.nl); assert.ok(p.locked());
  p.status = available; p.click('recovery-check');
  assert.equal(p.text(), locales.nl.recovery.available); assert.ok(p.locked(), 'consent is not remembered');
});

test('the community link opens the topic; page has a label, live region and no fixed colours', () => {
  const p = page(available).open(); p.click('recovery-topic');
  assert.deepEqual(p.urls, ['https://community.homey.app/t/160299']);
  const section = html.slice(html.indexOf('<details id="recovery">'), html.indexOf('<script>', html.indexOf('<details id="recovery">')));
  assert.match(section, /<label class="recovery-consent"><input id="recovery-consent" type="checkbox"/); assert.match(section, /role="status" aria-live="polite"/);
  assert.doesNotMatch(section, /style=|#[0-9a-f]{3,6}\b/i);
});

// The four situations, in what the user can do as well as in how the button looks.
const OFF = { consent: false, run: false };
function cannotStart(p) {
  assert.deepEqual(p.state(), OFF);
  // Other ways in: a direct call of the handlers, and controls unlocked with browser tools.
  p.click('recovery-run'); p.tick(); p.click('recovery-run');
  for (const id of ['recovery-consent', 'recovery-run']) { p.el(id).disabled = false; p.el(id).classList.toggle('is-disabled', false); }
  p.el('recovery-consent').checked = true; p.click('recovery-run');
  assert.deepEqual(p.state(), OFF); assert.equal(p.el('recovery-consent').checked, false);
  assert.deepEqual(p.dialogs, []); assert.equal(p.posts.length, 0);
}

test('situation 1, status unknown: checkbox and button are off and look off, also before the first check', () => {
  assert.deepEqual(page(available).state(), OFF, 'before the section is opened');
  for (const reason of ['status_unknown', 'not_connected', 'power_busy']) cannotStart(page(notReady(reason)).open());
  for (const status of [null, { state: 'unavailable', reason: 'error' }, { state: 'new' }]) cannotStart(page(status).open());
});

test('situation 2, box on: checkbox and button are off and look off', () => cannotStart(page(notReady('box_on')).open()));

test('situation 3, live off status: checkbox first, then the button; both follow a later status', () => {
  const p = page(available).open();
  assert.deepEqual(p.state(), { consent: true, run: false });
  p.tick(); assert.deepEqual(p.state(), { consent: true, run: true });
  p.tick(false); assert.deepEqual(p.state(), { consent: true, run: false });
  p.tick(); p.click('recovery-run'); assert.deepEqual(p.state(), OFF, 'while the dialog is open');
  p.dialogs[0].cb(null, false); assert.deepEqual(p.state(), { consent: true, run: false }, 'after Cancel');
  for (const reason of ['status_unknown', 'box_on']) {
    p.status = available; p.click('recovery-check'); p.tick(); assert.equal(p.state().run, true);
    p.status = notReady(reason); p.click('recovery-check'); assert.deepEqual(p.state(), OFF);
  }
  assert.equal(p.posts.length, 0);
});

test('situation 4, already done or uncertain: checkbox and button are off, look off and are hidden', () => {
  for (const state of ['confirmed', 'uncertain', 'blocked', 'running']) {
    const p = page({ state, reason: null, at: null }).open(); cannotStart(p);
    assert.equal(p.el('recovery-controls').hidden, state !== 'running');
  }
});

test('the checkbox shows that it is disabled; Homey has no style for that', () => {
  assert.match(html, /#recovery-consent:disabled,#recovery-consent:disabled\+span\{opacity:\.5;cursor:not-allowed\}/);
});
