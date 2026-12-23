#!/usr/bin/env node
// Keeps the reskin test server running so the built-in browser can open /reskin-checks.
// Playwright's Chromium is not shipped any more; open the printed URL in the built-in browser and
// read the PASS/FAIL lines (add ?only=name1,name2 to run a subset). Stop with Ctrl+C.
import { startReskinBrowserServer } from './reskin-browser-server.mjs';

const port = Number(process.argv.find((value) => value.startsWith('--port='))?.slice(7) ?? 5190);
const { base } = await startReskinBrowserServer({ port });
console.log(`HARNESS READY ${base}/reskin-checks`);
