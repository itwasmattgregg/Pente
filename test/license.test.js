const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const readLicense = () => fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');

test('LICENSE exists at the repo root and is titled MIT License', () => {
  assert.match(readLicense(), /^MIT License\r?\n/);
});

test('LICENSE names a copyright year and holder', () => {
  assert.match(readLicense(), /^Copyright \(c\) \d{4} \S.*$/m);
});

test('LICENSE contains the key MIT terms', () => {
  // Ignore where the lines happen to wrap
  const text = readLicense().replace(/\s+/g, ' ');
  for (const phrase of [
    'Permission is hereby granted, free of charge',
    'The above copyright notice and this permission notice shall be included',
    'THE SOFTWARE IS PROVIDED "AS IS"',
  ]) {
    assert.ok(text.includes(phrase), `missing: ${phrase}`);
  }
});

test('package.json declares the same license', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.license, 'MIT');
});

test('the bundled font keeps its own license file', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'marketing', 'fonts', 'OFL.txt')));
});
