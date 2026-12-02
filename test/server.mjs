import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function serverFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'todo-test-'));
  const processes = [];
  t.after(async () => {
    await Promise.all(processes.map((stop) => stop()));
    await rm(dir, { recursive: true, force: true });
  });
  return (port = 0) => startServer(join(dir, 'tasks.sqlite'), processes, port);
}

async function startServer(dbPath, processes, port) {
  const child = spawn(process.execPath, ['server/index.ts'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DB_PATH: dbPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'close');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  processes.push(stop);

  let output = '';
  let timer;
  const origin = await Promise.race([
    new Promise((resolve) => {
      child.stdout.on('data', (data) => {
        output += data;
        const match = /Listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
        if (match) resolve(match[1]);
      });
      child.stderr.on('data', (data) => { output += data; });
    }),
    exited.then(([code]) => { throw new Error(`Server exited (${code}): ${output}`); }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 5000);
    }),
  ]).finally(() => clearTimeout(timer));
  return { origin, stop };
}
