#!/usr/bin/env node
// 試作: サーバを直接起動し、MCP の客として道具を呼ぶ。LLM を介さず、サーバの論理だけを確かめる。
// usage: direct.mjs <シナリオ名>  （環境変数 ORGSPIKE_STATE を一時領域に向けて使う）
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugin', 'server', 'server.mjs');

export function client({ elicit = null, env = {} } = {}) {
  const p = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
  const waiters = new Map();
  let seq = 1;
  createInterface({ input: p.stdout }).on('line', async (line) => {
    const m = JSON.parse(line);
    if (m.method === 'elicitation/create') {
      const ans = elicit ? await elicit(m.params) : null;
      if (ans !== 'silent') p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: m.id, result: ans })}\n`);
      return;
    }
    if (m.id !== undefined && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
  });
  const rpc = (method, params) => new Promise((res) => { const id = seq++; waiters.set(id, res); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  const ready = rpc('initialize', { protocolVersion: '2025-06-18', capabilities: elicit ? { elicitation: { form: {} } } : {}, clientInfo: { name: 'direct', version: '0' } });
  const call = async (name, args) => { await ready; const r = await rpc('tools/call', { name, arguments: args }); const t = r.result?.content?.[0]?.text ?? JSON.stringify(r.error); return { error: !!r.result?.isError || !!r.error, text: t, json: (() => { try { return JSON.parse(t); } catch { return null; } })() }; };
  return { call, proc: p, close: () => p.stdin.end() };
}

export const git = (repo, ...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=spike', '-c', 'user.email=s@x.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).stdout.trim();
