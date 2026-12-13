import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

async function getFreePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const { port } = server.address();
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

function spawnService(file, env) {
  const child = spawn(process.execPath, [join(ROOT, 'src', file)], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output = `${output}${chunk}`.slice(-16_000); });
  child.stderr.on('data', (chunk) => { output = `${output}${chunk}`.slice(-16_000); });
  child.outputTail = () => output;
  return child;
}

async function waitFor(check, { timeoutMs = 10_000, description = 'condition' } = {}) {
  const end = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < end) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ''}`);
}

async function stopService(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolveDone) => child.once('exit', resolveDone));
  child.kill('SIGTERM');
  const gracefullyStopped = await Promise.race([
    exited.then(() => true),
    delay(5000).then(() => false),
  ]);
  if (!gracefullyStopped) {
    child.kill('SIGKILL');
    await exited;
  }
}

async function submitFiles(baseUrl, { nodes, edges, params }) {
  const form = new FormData();
  form.append('files', new Blob([nodes], { type: 'text/csv' }), 'nodes.csv');
  form.append('files', new Blob([edges], { type: 'text/csv' }), 'edges.csv');
  form.append('params', JSON.stringify(params));
  return fetch(`${baseUrl}/api/jobs`, { method: 'POST', body: form });
}

async function awaitJob(baseUrl, id, desiredStates = ['succeeded', 'failed']) {
  return waitFor(async () => {
    const response = await fetch(`${baseUrl}/api/jobs/${id}`);
    if (!response.ok) throw new Error(`GET job returned ${response.status}`);
    const job = await response.json();
    return desiredStates.includes(job.state) ? job : null;
  }, { timeoutMs: 12_000, description: `job ${id} to finish` });
}

test('API + SQLite + worker: successful job, failure job, and persisted state after API restart', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'coursework51-test-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const env = { FILELAB_DATA_DIR: dataDir, HOST: '127.0.0.1', PORT: String(port), MAX_CONCURRENT_JOBS: '1', JOB_TIMEOUT_MS: '1000', NODE_ENV: 'test', FILELAB_TEST_DELAY_MS: '0' };
  let api = spawnService('server.mjs', env);
  let worker = spawnService('worker.mjs', env);
  t.after(async () => {
    await stopService(worker);
    await stopService(api);
    await rm(dataDir, { recursive: true, force: true });
  });

  await waitFor(async () => {
    if (api.exitCode !== null) throw new Error(`API exited early: ${api.outputTail()}`);
    const response = await fetch(`${baseUrl}/api/health`);
    if (!response.ok) return null;
    return response.json();
  }, { description: 'API health endpoint' }).then((health) => {
    assert.deepEqual(health, { status: 'ok', version: '0.2.0', topic: '51' });
  });

  const nodes = 'id\nA\nB\nC\nD\nE\n';
  const edges = 'from,to,cost\nA,B,2\nB,C,3\nA,C,9\nC,D,1\nB,D,8\n';
  const accepted = await submitFiles(baseUrl, { nodes, edges, params: { source: 'A', target: 'D' } });
  assert.equal(accepted.status, 202);
  const { id } = await accepted.json();
  assert.match(id, /^[0-9a-f-]{36}$/i);

  const completed = await awaitJob(baseUrl, id);
  assert.equal(completed.state, 'succeeded', `worker logs: ${worker.outputTail()}`);
  assert.equal(completed.error, null);
  assert.equal(completed.results.length, 1);
  assert.equal(completed.results[0].name, 'route.json');

  const downloaded = await fetch(`${baseUrl}${completed.results[0].url}`);
  assert.equal(downloaded.status, 200);
  assert.deepEqual(await downloaded.json(), { route: ['A', 'B', 'C', 'D'], cost: 6 });

  // Verify that an overlong job is terminated by the worker timeout.
  await stopService(worker);
  env.FILELAB_TEST_DELAY_MS = "2000";
  worker = spawnService("worker.mjs", env);
  await waitFor(() => worker.outputTail().includes("event") && worker.outputTail().includes("started"), { description: "worker with test delay" });
  const timeoutAccepted = await submitFiles(baseUrl, { nodes, edges, params: { source: "A", target: "D" } });
  assert.equal(timeoutAccepted.status, 202);
  const timeoutId = (await timeoutAccepted.json()).id;
  const timeoutJob = await awaitJob(baseUrl, timeoutId);
  assert.equal(timeoutJob.state, "failed");
  assert.equal(timeoutJob.error.code, "job_timeout");
  assert.deepEqual(timeoutJob.results, []);
  await stopService(worker);
  env.FILELAB_TEST_DELAY_MS = "0";
  worker = spawnService("worker.mjs", env);
  await waitFor(() => worker.outputTail().includes("event") && worker.outputTail().includes("started"), { description: "worker restored" });

  // Verify that two jobs can be processed simultaneously.
  await stopService(worker);
  env.MAX_CONCURRENT_JOBS = "2";
  env.JOB_TIMEOUT_MS = "5000";
  env.FILELAB_TEST_DELAY_MS = "2000";
  worker = spawnService("worker.mjs", env);
  await waitFor(() => worker.outputTail().includes("started"), { description: "worker with concurrency 2" });
  const parallelAccepted1 = await submitFiles(baseUrl, { nodes, edges, params: { source: "A", target: "D" } });
  const parallelAccepted2 = await submitFiles(baseUrl, { nodes, edges, params: { source: "A", target: "D" } });
  assert.equal(parallelAccepted1.status, 202);
  assert.equal(parallelAccepted2.status, 202);
  const parallelId1 = (await parallelAccepted1.json()).id;
  const parallelId2 = (await parallelAccepted2.json()).id;
  await waitFor(async () => {
    const [r1, r2] = await Promise.all([
      fetch(`${baseUrl}/api/jobs/${parallelId1}`),
      fetch(`${baseUrl}/api/jobs/${parallelId2}`),
    ]);
    const [j1, j2] = await Promise.all([r1.json(), r2.json()]);
    return j1.state === "running" && j2.state === "running" ? true : null;
  }, { timeoutMs: 5000, description: "both jobs running simultaneously" });
  const parallelJobs = await Promise.all([
    awaitJob(baseUrl, parallelId1),
    awaitJob(baseUrl, parallelId2),
  ]);
  assert.ok(parallelJobs.every((job) => job.state === "succeeded"));
  await stopService(worker);
  env.MAX_CONCURRENT_JOBS = "1";
  env.JOB_TIMEOUT_MS = "1000";
  env.FILELAB_TEST_DELAY_MS = "0";
  worker = spawnService("worker.mjs", env);
  await waitFor(() => worker.outputTail().includes("started"), { description: "worker restored after concurrency test" });

  // Verify recovery after an unexpected worker crash.
  await stopService(worker);
  env.FILELAB_TEST_DELAY_MS = "5000";
  worker = spawnService("worker.mjs", env);
  await waitFor(() => worker.outputTail().includes("started"), { description: "worker before crash test" });
  const crashAccepted = await submitFiles(baseUrl, { nodes, edges, params: { source: "A", target: "D" } });
  assert.equal(crashAccepted.status, 202);
  const crashId = (await crashAccepted.json()).id;
  await waitFor(async () => {
    const response = await fetch(`${baseUrl}/api/jobs/${crashId}`);
    const job = await response.json();
    return job.state === "running" ? true : null;
  }, { timeoutMs: 3000, description: "job running before worker crash" });
  worker.kill("SIGKILL");
  await new Promise((resolve) => worker.once("exit", resolve));
  env.FILELAB_TEST_DELAY_MS = "0";
  worker = spawnService("worker.mjs", env);
  await waitFor(() => worker.outputTail().includes("started"), { description: "replacement worker after crash" });
  const interruptedJob = await awaitJob(baseUrl, crashId);
  assert.equal(interruptedJob.state, "failed");
  assert.equal(interruptedJob.error.code, "interrupted");
  await stopService(worker);
  worker = spawnService("worker.mjs", env);
  await waitFor(() => worker.outputTail().includes("started"), { description: "worker restored after crash test" });

  const invalid = await submitFiles(baseUrl, {
    nodes: 'id\nA\nB\n',
    edges: 'from,to,cost\nA,Z,1\n',
    params: { source: 'A', target: 'B' },
  });
  assert.equal(invalid.status, 202);
  const invalidJobId = (await invalid.json()).id;
  const failed = await awaitJob(baseUrl, invalidJobId);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.error.code, 'unknown_vertex');
  assert.deepEqual(failed.results, []);

  const badParams = await submitFiles(baseUrl, { nodes, edges, params: { source: '', target: 'D' } });
  assert.equal(badParams.status, 400);

  const unknownParameter = await submitFiles(baseUrl, {
    nodes, edges, params: { source: 'A', target: 'D', unexpected: true },
  });
  assert.equal(unknownParameter.status, 400);
  assert.equal((await unknownParameter.json()).error.code, 'unknown_parameter');

  // Invalid UTF-8 bytes must remain Buffers until strict decoding in the route parser.
  const invalidUtf8 = await submitFiles(baseUrl, {
    nodes: Buffer.from([0x69, 0x64, 0x0a, 0xff]),
    edges,
    params: { source: 'A', target: 'D' },
  });
  assert.equal(invalidUtf8.status, 202);
  const invalidUtf8Id = (await invalidUtf8.json()).id;
  const invalidUtf8Job = await awaitJob(baseUrl, invalidUtf8Id);
  assert.equal(invalidUtf8Job.state, 'failed');
  assert.equal(invalidUtf8Job.error.code, 'invalid_encoding');

  // Oversized uploads return a readable JSON error rather than a silent failure.
  const oversized = await submitFiles(baseUrl, {
    nodes: Buffer.alloc(10 * 1024 * 1024 + 1, 0x41),
    edges,
    params: { source: 'A', target: 'D' },
  });
  assert.equal(oversized.status, 413);
  const oversizedBody = await oversized.json();
  assert.equal(oversizedBody.error.code, 'file_too_large');
  assert.match(oversizedBody.error.message, /10 MiB/);

  await stopService(api);
  api = spawnService('server.mjs', env);
  await waitFor(async () => {
    if (api.exitCode !== null) throw new Error(`API restart exited early: ${api.outputTail()}`);
    const response = await fetch(`${baseUrl}/api/jobs/${id}`);
    if (!response.ok) return null;
    return response.json();
  }, { description: 'job state after API restart' }).then((job) => {
    assert.equal(job.state, 'succeeded');
    assert.equal(job.id, id);
  });
  const listAfterRestart = await fetch(`${baseUrl}/api/jobs`);
  assert.equal(listAfterRestart.status, 200);
  const listBody = await listAfterRestart.json();
  assert.ok(Array.isArray(listBody.jobs));
  const listedJob = listBody.jobs.find((job) => job.id === id);
  assert.equal(listedJob.state, 'succeeded');
  assert.equal(listedJob.results[0].name, 'route.json');
  const afterRestartResult = await fetch(`${baseUrl}/api/jobs/${id}/results/route.json`);
  assert.equal(afterRestartResult.status, 200);
  assert.deepEqual(await afterRestartResult.json(), { route: ['A', 'B', 'C', 'D'], cost: 6 });
});
