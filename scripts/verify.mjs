import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');
const serverEntry = path.join(root, 'server', 'index.mjs');

assert.ok(fs.existsSync(serverEntry), `Missing server bundle: ${serverEntry}`);
const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-memory-atlas-'));

async function main() {
  const child = spawn(process.execPath, [serverEntry, `--data-dir=${tmpData}`], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString('utf-8'); });

  const pending = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf-8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  });

  let seq = 1;
  const rpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      const timer = setTimeout(() => reject(new Error(`Timeout on ${method}`)), 10000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  try {
    const init = await rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'verify', version: '1.0.0' },
    });
    assert.ok(init.serverInfo?.name, 'Missing serverInfo.name');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

    const tools = await rpc('tools/list');
    assert.equal(tools.tools.length, 25, `Expected 25 tools, got ${tools.tools.length}`);

    const resources = await rpc('resources/list');
    assert.ok(resources.resources.length >= 1, 'Expected at least 1 UI resource');
    const ui = await rpc('resources/read', { uri: resources.resources[0].uri });
    const html = ui.contents?.[0]?.text || '';
    assert.ok(html.includes('<!doctype html>') && html.length > 50_000, 'Bundled UI HTML invalid');

  // Test remember + supersede + recall + consolidate
  await rpc('tools/call', {
    name: 'memory_remember',
    arguments: {
      name: 'Old Caching Approach',
      entityType: 'decision',
      project: 'DemoProject',
      summary: 'Initial in-memory map cache without eviction',
      importance: 3,
      observations: ['OOM risk under burst load'],
    },
  });
  const supRes = await rpc('tools/call', {
    name: 'memory_remember',
    arguments: {
      name: 'LRU Cache Upgrade',
      entityType: 'decision',
      project: 'DemoProject',
      summary: 'Switch to bounded LRU cache with TTL eviction',
      importance: 5,
      supersedes: ['Old Caching Approach'],
      observations: ['Bounded memory footprint under peak traffic'],
    },
  });
  assert.ok(supRes.structuredContent?.superseded?.includes('Old Caching Approach'), 'SUPERSEDES failed');

  const recallRes = await rpc('tools/call', {
    name: 'memory_recall',
    arguments: { query: 'LRU cache eviction', project: 'DemoProject' },
  });
  assert.ok((recallRes.structuredContent?.hits?.length ?? 0) >= 1, 'Recall returned no hits');

  const hookEntry = path.join(root, 'hooks', 'memory_hook.mjs');
  assert.ok(fs.existsSync(hookEntry), 'Missing hooks/memory_hook.mjs');
  const hookRes = spawnSync(process.execPath, [hookEntry], {
    input: JSON.stringify({
      conversationId: 'verify-smoke',
      hookEventName: 'SessionStart',
      workspacePaths: [tmpData],
      cwd: tmpData,
    }),
    encoding: 'utf-8',
    env: { ...process.env, PLUGIN_DATA: tmpData },
    timeout: 8000,
  });
  assert.equal(hookRes.status, 0, `Hook failed: ${hookRes.stderr}`);
  assert.equal(hookRes.stderr.trim(), '', `Hook stderr: ${hookRes.stderr}`);
  JSON.parse(hookRes.stdout.trim());
    assert.equal(stderr.trim(), '', `Unexpected stderr: ${stderr}`);
    console.log('VERIFY_OK:', JSON.stringify({
      plugin: 'memory-atlas',
      tools: tools.tools.length,
      uiKB: Math.round(html.length / 1024),
    }));
  } finally {
    const exited = new Promise((r) => child.once('exit', r));
    child.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 1500))]);
    try {
      fs.rmSync(tmpData, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    } catch {
      // non-fatal cleanup
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
