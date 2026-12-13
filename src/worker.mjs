import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, utcNow } from './db.mjs';
import { JOBS_DIR, JOB_TIMEOUT_MS } from './config.mjs';

const PROCESS_JOB = fileURLToPath(new URL('./process-job.mjs', import.meta.url));
const configuredConcurrency = Number.parseInt(process.env.MAX_CONCURRENT_JOBS || '1', 10);
const CONCURRENCY = Number.isInteger(configuredConcurrency) && configuredConcurrency >= 1 && configuredConcurrency <= 8
  ? configuredConcurrency : 1;
const active = new Set();
let stopping = false;

function log(event, details = {}) {
  console.log(JSON.stringify({ time: utcNow(), service: 'worker', event, ...details }));
}

function markInterruptedJobs() {
  const now = utcNow();
  const rows = db.prepare("SELECT id FROM jobs WHERE state = 'running'").all();
  const update = db.prepare(`UPDATE jobs SET state = 'failed', finished_at = ?,
    error_json = ?, updated_at = ? WHERE id = ? AND state = 'running'`);
  for (const row of rows) {
    update.run(now, JSON.stringify({ code: 'interrupted', message: 'Обработка была прервана при остановке worker. Отправьте задание повторно.' }), now, row.id);
    log('job_marked_interrupted', { jobId: row.id });
  }
}

function claimNextJob() {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = db.prepare("SELECT id, params_json FROM jobs WHERE state = 'queued' ORDER BY created_at ASC, id ASC LIMIT 1").get();
    if (!row) {
      db.exec('COMMIT');
      return null;
    }
    const now = utcNow();
    const result = db.prepare(`UPDATE jobs SET state = 'running', started_at = ?, finished_at = NULL,
      error_json = NULL, results_json = '[]', pid = NULL, updated_at = ?
      WHERE id = ? AND state = 'queued'`).run(now, now, row.id);
    db.exec('COMMIT');
    if (Number(result.changes) !== 1) return null;
    return row;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction may already have rolled back */ }
    throw error;
  }
}

function updateChildPid(id, pid) {
  db.prepare("UPDATE jobs SET pid = ?, updated_at = ? WHERE id = ? AND state = 'running'").run(pid ?? null, utcNow(), id);
}

function runChild(id) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timeout;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        resolve({ ...result, timedOut });
      }
    };
    const child = spawn(process.execPath, [PROCESS_JOB, id], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    timeout = setTimeout(() => {
      timedOut = true;
      log('job_timeout', { jobId: id, pid: child.pid, timeoutMs: JOB_TIMEOUT_MS });
      child.kill('SIGKILL');
    }, JOB_TIMEOUT_MS);
    let stdout = '';
    let stderr = '';
    const maxCapture = 32 * 1024;
    child.stdout.on('data', (chunk) => { if (stdout.length < maxCapture) stdout += chunk.toString('utf8').slice(0, maxCapture - stdout.length); });
    child.stderr.on('data', (chunk) => { if (stderr.length < maxCapture) stderr += chunk.toString('utf8').slice(0, maxCapture - stderr.length); });
    child.once('spawn', () => {
      updateChildPid(id, child.pid);
      log('child_started', { jobId: id, pid: child.pid });
    });
    child.once('error', (error) => finish({ code: -1, signal: null, pid: child.pid ?? null, stdout, stderr: `${stderr}\n${error.message}` }));
    child.once('exit', (code, signal) => finish({ code, signal, pid: child.pid ?? null, stdout, stderr }));
  });
}

async function processJob(job) {
  const id = job.id;
  log('job_started', { jobId: id });
  try {
    const outcome = await runChild(id);
    const resultPath = join(JOBS_DIR, id, 'results', 'route.json');
    if (outcome.code === 0) {
      const resultText = await readFile(resultPath, 'utf8');
      const parsed = JSON.parse(resultText);
      if (!Object.hasOwn(parsed, 'route') || !Object.hasOwn(parsed, 'cost')) {
        throw new Error('Файл route.json не соответствует схеме результата.');
      }
      const fileInfo = await stat(resultPath);
      const resultList = [{ name: 'route.json', size: fileInfo.size, url: `/api/jobs/${id}/results/route.json` }];
      const now = utcNow();
      db.prepare(`UPDATE jobs SET state = 'succeeded', finished_at = ?, error_json = NULL,
        results_json = ?, updated_at = ? WHERE id = ? AND state = 'running'`)
        .run(now, JSON.stringify(resultList), now, id);
      log('job_succeeded', { jobId: id, pid: outcome.pid, routeFound: parsed.route !== null, cost: parsed.cost });
      if (outcome.stdout.trim()) log('child_output', { jobId: id, text: outcome.stdout.trim().slice(0, 1000) });
      return;
    }

    let error = outcome.timedOut
      ? { code: 'job_timeout', message: `Время выполнения задания превысило лимит ${JOB_TIMEOUT_MS} мс.` }
      : { code: 'processing_error', message: 'Обработчик завершился с ошибкой. Подробности доступны в журнале службы.' };
    try {
      if (outcome.timedOut) throw new Error('timeout');
      const parsedError = JSON.parse(outcome.stderr.trim().split('\n').at(-1));
      if (typeof parsedError.code === 'string' && typeof parsedError.message === 'string') {
        error = { code: parsedError.code, message: parsedError.message };
      }
    } catch { /* retain safe generic error */ }
    const now = utcNow();
    db.prepare(`UPDATE jobs SET state = 'failed', finished_at = ?, error_json = ?, results_json = '[]', updated_at = ?
      WHERE id = ? AND state = 'running'`).run(now, JSON.stringify(error), now, id);
    log('job_failed', { jobId: id, exitCode: outcome.code, signal: outcome.signal, error, stderr: outcome.stderr.slice(0, 3000) });
  } catch (error) {
    const now = utcNow();
    const safeError = { code: 'worker_error', message: 'Ошибка фонового обработчика. Подробности доступны в журнале службы.' };
    db.prepare(`UPDATE jobs SET state = 'failed', finished_at = ?, error_json = ?, results_json = '[]', updated_at = ?
      WHERE id = ? AND state = 'running'`).run(now, JSON.stringify(safeError), now, id);
    log('job_failed', { jobId: id, error: error?.stack || error?.message || String(error) });
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

markInterruptedJobs();
log('started', { concurrency: CONCURRENCY, timeoutMs: JOB_TIMEOUT_MS, dataDirectory: JOBS_DIR });
process.once('SIGTERM', () => { stopping = true; log('stopping', { signal: 'SIGTERM' }); });
process.once('SIGINT', () => { stopping = true; log('stopping', { signal: 'SIGINT' }); });

while (!stopping) {
  while (!stopping && active.size < CONCURRENCY) {
    const job = claimNextJob();
    if (!job) break;
    let promise;
    promise = processJob(job).catch((error) => log('unexpected_worker_error', { jobId: job.id, error: error?.stack || String(error) }))
      .finally(() => active.delete(promise));
    active.add(promise);
  }
  await sleep(active.size > 0 ? 200 : 750);
}

await Promise.allSettled([...active]);
log('stopped');
db.close();
