#!/usr/bin/env node
// Image generation only goes to DMXAPI or explicitly allowed DMXAPI-compatible relays.
// api.hajimi.chat was added at the user's request on 2026-12-01; nothing else is widened.
import assert from 'node:assert/strict';
import {
  buildCallableEndpoint,
  GEMINI_OFFICIAL_BASE_URL,
  supportsDmxImageExecution,
  supportsGeminiImageExecution,
  supportsProviderImageExecution,
} from '../src/domain/api-settings/providerEndpoint.ts';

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
  ['custom', GEMINI_OFFICIAL_BASE_URL],
];
for (const [profile, url] of allowed) assert.equal(supportsDmxImageExecution(profile, url), true, `allowed: ${profile} ${url}`);
for (const [profile, url] of refused) assert.equal(supportsDmxImageExecution(profile, url), false, `refused: ${profile} ${url}`);

const geminiAllowed = [
  ['gemini', GEMINI_OFFICIAL_BASE_URL],
  ['gemini', `${GEMINI_OFFICIAL_BASE_URL}/`],
  ['gemini', `${GEMINI_OFFICIAL_BASE_URL}/v1beta`],
  ['gemini', 'https://gemini-proxy.example.com/v1beta'],
];
const geminiRefused = [
  ['gemini', 'http://generativelanguage.googleapis.com'],
  ['gemini', 'https://user:secret@generativelanguage.googleapis.com'],
  ['gemini', 'https://generativelanguage.googleapis.com?key=abc'],
  ['gemini', 'https://generativelanguage.googleapis.com#frag'],
  ['openai-compatible', GEMINI_OFFICIAL_BASE_URL],
];
for (const [profile, url] of geminiAllowed) {
  assert.equal(supportsGeminiImageExecution(profile, url), true, `gemini allowed: ${profile} ${url}`);
  assert.equal(supportsProviderImageExecution(profile, url, 'gemini-generate-content'), true, `gemini codec allowed: ${url}`);
  assert.equal(supportsProviderImageExecution(profile, url, 'openai-images-json'), false, `non-gemini codec refused: ${url}`);
}
for (const [profile, url] of geminiRefused) {
  assert.equal(supportsGeminiImageExecution(profile, url), false, `gemini refused: ${profile} ${url}`);
}

assert.equal(buildCallableEndpoint('https://api.hajimi.chat', '/v1/images/edits', 'openai-compatible'), 'https://api.hajimi.chat/v1/images/edits');
assert.equal(
  buildCallableEndpoint(GEMINI_OFFICIAL_BASE_URL, '/v1beta/models/gemini-nano-banana-3:generateContent', 'gemini'),
  `${GEMINI_OFFICIAL_BASE_URL}/v1beta/models/gemini-nano-banana-3:generateContent`,
);
assert.equal(
  buildCallableEndpoint(`${GEMINI_OFFICIAL_BASE_URL}/v1beta`, '/v1beta/models/gemini-nano-banana-3:generateContent', 'gemini'),
  `${GEMINI_OFFICIAL_BASE_URL}/v1beta/models/gemini-nano-banana-3:generateContent`,
);
console.log(JSON.stringify({ passed: true, allowed: allowed.length, refused: refused.length, geminiAllowed: geminiAllowed.length, geminiRefused: geminiRefused.length }));
