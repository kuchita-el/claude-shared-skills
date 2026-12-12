#!/usr/bin/env node
// 試作: 仕事を1つ走らせ、状態を仕事の記録へ書く。サーバから切り離して起動され、サーバやホストが落ちても走り続ける。
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, openSync, renameSync } from 'node:fs';

const jf = process.argv[2];
const read = () => JSON.parse(readFileSync(jf, 'utf8'));
const write = (j) => { writeFileSync(`${jf}.tmp`, JSON.stringify(j, null, 2)); renameSync(`${jf}.tmp`, jf); };
const start = readFileSync(`/proc/${process.pid}/stat`, 'utf8').split(') ')[1].split(' ')[19];
const j = read();
const out = openSync(jf.replace(/\.json$/, '.out'), 'a');
write({ ...j, state: 'running', runner_pid: process.pid, runner_start: start, started: new Date().toISOString() });
const child = spawn(j.cmd[0], j.cmd.slice(1), { cwd: j.cwd, stdio: ['ignore', out, out] });
child.on('exit', (code, signal) => {
  write({ ...read(), state: code === 0 ? 'done' : 'failed', exit_code: code, signal, finished: new Date().toISOString() });
  process.exit(0);
});
