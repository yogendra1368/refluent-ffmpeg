// Runs the test files side by side; each is a separate process.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const mocha = path.join(here, '..', 'node_modules', 'mocha', 'bin', 'mocha.js');
const jobs = [
  ...readdirSync(path.join(here, 'upstream')).filter((f) => f.endsWith('.test.js')).map((f) => [
    'upstream/' + f, [mocha, '--require', 'should', '--timeout', '10000', path.join(here, 'upstream', f)]]),
  ...readdirSync(here).filter((f) => f.endsWith('.test.mjs')).map((f) => [f, ['--test', path.join(here, f)]])
];
const width = 3;
let failed = 0;

async function worker() {
  for (let job; (job = jobs.shift());) {
    const [name, args] = job;
    let output = '';
    const child = spawn(process.execPath, args, { cwd: path.join(here, '..'), env: { ...process.env, NODE_ENV: 'test' } });
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    const counts = output.match(/^.*?\b(\d+ (passing|pending|failing)|(pass|fail|skipped) \d+)\b.*$/gm) ?? [];
    console.log(`${code ? 'FAIL' : 'ok  '} ${name}  ${counts.map((c) => c.replace(/^\W+/, '').trim()).join(', ')}`);
    if (code) { failed++; console.log(output); }
  }
}
await Promise.all(Array.from({ length: width }, worker));
process.exitCode = failed ? 1 : 0;
