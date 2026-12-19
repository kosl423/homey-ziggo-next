'use strict';
// Release guard for v0.0.40. Replaces the v0.0.39 guard that forbade all recovery
// code: the permanent, manual recovery is allowed, the experiment stays gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const sources = () => {
  const out = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name).replace(/\\/g, '/');
      if (entry.isDirectory()) { if (!['node_modules', '.homeybuild', 'test', '.git'].includes(entry.name)) walk(rel); }
      else if (/\.(js|html|json)$/.test(entry.name) && entry.name !== 'package-lock.json') out.push(rel);
    }
  };
  walk('.');
  return out;
};

test('version is 0.0.40 everywhere', () => {
  for (const f of ['app.json', '.homeycompose/app.json', 'package.json']) assert.equal(JSON.parse(read(f)).version, '0.0.40', f);
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '0.0.40'); assert.equal(lock.packages[''].version, '0.0.40');
  assert.equal(Object.keys(JSON.parse(read('.homeychangelog.json')))[0], '0.0.40');
});

test('mqtt.js is pinned exactly to the version the queue protection was tested with', () => {
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(JSON.parse(read('package.json')).dependencies.mqtt, '5.16.0');
  assert.equal(lock.packages[''].dependencies.mqtt, '5.16.0');
  assert.equal(lock.packages['node_modules/mqtt'].version, '5.16.0');
  assert.equal(require('mqtt/package.json').version, '5.16.0', 'installed version');
});

test('no confirmation word, own dialog or texts of the v0.0.38 experiment remain in the app', () => {
  const forbidden = /RETAINED_CLEANUP|CLEANUP_WORD|confirmWord|cleanup-dialog|cleanup-word|retainedCheck|retained-check|\bTEST\b|cleanup(Title|Warning|Run|Execute|Dialog)/;
  for (const f of sources().filter(f => f !== '.homeychangelog.json')) assert.doesNotMatch(read(f), forbidden, f);
});

test('retain true exists only in the recovery module; key presses keep retain false', () => {
  const publishing = [];
  for (const f of sources().filter(f => f.endsWith('.js'))) {
    const s = read(f);
    if (f !== 'lib/retained-cleanup.js') assert.doesNotMatch(s, /retain:\s*true/, f);
    for (let i = 0; i < (s.match(/\.publish\(/g) || []).length; i++) publishing.push(f);
  }
  assert.deepEqual(publishing.filter(f => f !== 'lib/retained-cleanup.js'), ['lib/ziggo.js']);
  assert.ok(publishing.length <= 2, 'at most one publish call site for recovery');
  assert.match(read('lib/ziggo.js'), /client\.publish\(topic, payload, \{ qos: 2, retain: false \}/);
});
