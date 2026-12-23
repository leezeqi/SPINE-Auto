#!/usr/bin/env node
// Security clean-up (2026-12-01 audit S1/S3/S4): API keys never reach disk, the startup
// npm probe stays offline, and a key held by the Host is only sent to the address it was
// supplied with. The Host is one big module that starts on import, so its route table is
// checked from source; the session store and endpoint guard are exercised directly.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { codeRoot, runTests } from './reskin-test-lib.mjs';

const read = (...parts) => fs.readFileSync(path.join(codeRoot, ...parts), 'utf8');

await runTests({
  'host has no route that writes or reads a settings file'() {
    const host = read('scripts', 'component-workspace-host.mjs');
    for (const forbidden of ['/api/settings/save-config', '/api/settings/load-config', 'api-settings.json']) {
      assert.equal(host.includes(forbidden), false, `host still contains ${forbidden}`);
    }
  },
  'settings store cannot export keys to a file'() {
    const store = read('src', 'domain', 'api-settings', 'apiSettingsStore.ts');
    for (const forbidden of ['saveToFile', 'loadFromFile', '/api/settings/', 'encrypted:${']) {
      assert.equal(store.includes(forbidden), false, `store still contains ${forbidden}`);
    }
  },
  'misleading settings example file is gone'() {
    assert.equal(fs.existsSync(path.join(codeRoot, 'config', 'api-settings.example.json')), false);
  },
  'startup npm probe turns off the npm update check'() {
    const validation = read('scripts', 'toolchain-validation.mjs');
    const probe = validation.split('\n').find((line) => line.includes("'ls', '--depth=0'"));
    assert.ok(probe, 'npm ls probe not found');
    assert.match(probe, /npm_config_update_notifier:\s*'false'/u);
  },
  async 'session store remembers which address a key was supplied for'() {
    const { ProcessSessionStore } = await import('./host/session-store.mjs');
    const token = crypto.randomBytes(32).toString('base64url');
    const sessions = new ProcessSessionStore(token);
    const { cookieValue } = sessions.redeemBootstrapToken(token);
    const sessionHash = sessions.resolveSession(cookieValue);
    sessions.setCredential(sessionHash, 'p1', 'sk-test', 'https://api.hajimi.chat');
    assert.equal(sessions.readCredentialEndpointOrigin(sessionHash, 'p1'), 'https://api.hajimi.chat');
    assert.equal(sessions.readCredential(sessionHash, 'p1'), 'sk-test');
    sessions.setCredential(sessionHash, 'p1', 'sk-test');
    assert.equal(sessions.readCredentialEndpointOrigin(sessionHash, 'p1'), null, 'a key set without an address is bound to none');
    sessions.clearCredential(sessionHash, 'p1');
    assert.equal(sessions.readCredentialEndpointOrigin(sessionHash, 'p1'), null);
  },
  async 'model list only goes to the address its key was supplied for'() {
    const { modelListTargetAllowed } = await import('./host/provider-endpoint-binding.mjs');
    assert.equal(modelListTargetAllowed('https://api.hajimi.chat', 'https://api.hajimi.chat/v1'), true);
    assert.equal(modelListTargetAllowed('https://api.hajimi.chat', 'https://API.hajimi.chat'), true);
    assert.equal(modelListTargetAllowed('https://api.hajimi.chat', 'https://evil.example.com/v1'), false);
    assert.equal(modelListTargetAllowed('https://api.hajimi.chat', 'https://api.hajimi.chat.evil.example.com'), false);
    assert.equal(modelListTargetAllowed(null, 'https://api.hajimi.chat'), false);
    assert.equal(modelListTargetAllowed('https://api.hajimi.chat', 'not a url'), false);
  },
  'host and settings page wire the binding in'() {
    const host = read('scripts', 'component-workspace-host.mjs');
    assert.match(host, /modelListTargetAllowed\(\s*sessions\.readCredentialEndpointOrigin\(/u);
    assert.match(host, /exactBodyKeys\(body, \['providerId', 'credential', 'endpointOrigin'\]/u);
    const fallback = read('src', 'workbench', 'api-settings', 'providerModelListHostFallback.ts');
    assert.match(fallback, /endpointOrigin:\s*new URL\(input\.baseUrl\)\.origin/u);
  },
});
