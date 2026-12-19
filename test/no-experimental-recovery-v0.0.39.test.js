'use strict';
// v0.0.39: the experimental MQTT recovery option of v0.0.38 must be gone completely.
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
      const rel = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!['node_modules', '.homeybuild', 'test', '.git'].includes(entry.name)) walk(rel); }
      else if (/\.(js|html|json)$/.test(entry.name) && entry.name !== 'package-lock.json') out.push(rel);
    }
  };
  walk('.');
  return out;
};

test('version is 0.0.39 everywhere', () => {
  for (const f of ['app.json', '.homeycompose/app.json', 'package.json']) assert.equal(JSON.parse(read(f)).version, '0.0.39', f);
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, '0.0.39'); assert.equal(lock.packages[''].version, '0.0.39');
  assert.equal(Object.keys(JSON.parse(read('.homeychangelog.json')))[0], '0.0.39');
});

test('no recovery code, route, word, dialog or texts remain in the app', () => {
  assert.equal(fs.existsSync(path.join(root, 'lib/retained-cleanup.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'lib/retained-check.js')), false);
  const forbidden = /retainedCleanup|retained-cleanup|clearRetainedCommand|RETAINED_CLEANUP|CLEANUP_WORD|confirmWord|cleanup-dialog|cleanup-word|retainedCheck|retained-check|\bTEST\b|cleanup(Title|Warning|Run|Execute|Dialog)/;
  for (const f of sources().filter(f => !f.startsWith('.homeychangelog'))) assert.doesNotMatch(read(f), forbidden, f);
  const api = JSON.parse(read('app.json')).api || {};
  assert.deepEqual(Object.keys(api).filter(k => /retain|cleanup/i.test(k)), []);
});

test('the only MQTT publish is the key press, with retain false; nothing publishes with retain true', () => {
  let publishes = 0;
  for (const f of sources().filter(f => f.endsWith('.js'))) {
    const s = read(f);
    assert.doesNotMatch(s, /retain:\s*true/, f);
    publishes += (s.match(/\.publish\(/g) || []).length;
  }
  assert.equal(publishes, 1);
  assert.match(read('lib/ziggo.js'), /client\.publish\(topic, payload, \{ qos: 2, retain: false \}/);
});
