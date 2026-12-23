#!/usr/bin/env node
// Image generation only goes to DMXAPI or explicitly allowed DMXAPI-compatible relays.
// api.hajimi.chat was added at the user's request on 2026-12-01; nothing else is widened.
import assert from 'node:assert/strict';
import { buildCallableEndpoint, supportsDmxImageExecution } from '../src/domain/api-settings/providerEndpoint.ts';

const allowed = [
  ['dmxapi', 'https://anything.example'],
  ['openai-compatible', 'https://www.dmxapi.cn'],
  ['openai-compatible', 'https://api.hajimi.chat'],
  ['openai-compatible', 'https://api.hajimi.chat/'],
  ['openai-compatible', 'https://api.hajimi.chat/v1'],
];
const refused = [
  ['openai-compatible', 'http://api.hajimi.chat'],
  ['openai-compatible', 'https://evil.hajimi.chat'],
  ['openai-compatible', 'https://hajimi.chat'],
  ['openai-compatible', 'https://api.hajimi.chat.evil.com'],
  ['openai-compatible', 'https://user:secret@api.hajimi.chat'],
  ['openai-compatible', 'https://api.hajimi.chat?x=1'],
  ['openai-compatible', 'https://api.example.com'],
  ['custom', 'https://api.hajimi.chat'],
];
for (const [profile, url] of allowed) assert.equal(supportsDmxImageExecution(profile, url), true, `allowed: ${profile} ${url}`);
for (const [profile, url] of refused) assert.equal(supportsDmxImageExecution(profile, url), false, `refused: ${profile} ${url}`);
assert.equal(buildCallableEndpoint('https://api.hajimi.chat', '/v1/images/edits', 'openai-compatible'), 'https://api.hajimi.chat/v1/images/edits');
console.log(JSON.stringify({ passed: true, allowed: allowed.length, refused: refused.length }));
