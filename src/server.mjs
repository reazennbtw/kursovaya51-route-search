import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, rm, stat } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, toPublicJob, utcNow } from './db.mjs';
import { API_HOST, API_PORT, JOBS_DIR, MAX_FILE_BYTES, MAX_UPLOAD_FILES, PROJECT_ROOT, ensureDataDirectories } from './config.mjs';

ensureDataDirectories();
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: MAX_UPLOAD_FILES,
    fields: 1,
    fieldSize: 16 * 1024,
    parts: MAX_UPLOAD_FILES + 1,
    fieldNameSize: 100,
  },
});

function isJobId(value) {
  return typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function validateParams(value) {
  if (typeof value !== 'string') {
    return { error: { code: 'invalid_params', message: 'Поле params должно содержать JSON-строку с source и target.' } };
  }
  let parsed;
  try { parsed = JSON.parse(value); } catch {
    return { error: { code: 'invalid_params', message: 'Поле params содержит некорректный JSON.' } };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: { code: 'invalid_params', message: 'Параметры должны быть JSON-объектом.' } };
  }
  const allowedParams = new Set(['source', 'target']);
  const unknownParams = Object.keys(parsed).filter((key) => !allowedParams.has(key));
  if (unknownParams.length > 0) {
    const names = unknownParams.map((key) => `«${key}»`).join(', ');
    return { error: { code: 'unknown_parameter', message: `Неизвестный параметр: ${names}. Допустимы только source и target.` } };
  }
  const source = typeof parsed.source === 'string' ? parsed.source.trim() : '';
  const target = typeof parsed.target === 'string' ? parsed.target.trim() : '';
  if (!source || !target || source.length > 128 || target.length > 128) {
    return { error: { code: 'invalid_params', message: 'source и target должны быть непустыми строками длиной не более 128 символов.' } };
  }
  return { params: { source, target } };
}

function requestLog(req, res, next) {
  const started = Date.now();
  res.on('finish', () => {
    console.log(JSON.stringify({
      time: utcNow(), service: 'api', event: 'http_request',
      method: req.method, path: req.path, status: res.statusCode,
      durationMs: Date.now() - started,
    }));
  });
  next();
}
app.use(requestLog);

app.get('/api/health', (_req, res) => {
  res.status(200).json({ status: 'ok', version: '0.2.0', topic: '51' });
});

app.post('/api/jobs', upload.array('files', MAX_UPLOAD_FILES), async (req, res, next) => {
  let jobDir;
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length !== 2) {
      return res.status(400).json({ error: { code: 'invalid_files', message: 'Нужно передать ровно два файла: сначала nodes.csv, затем edges.csv; оба в поле files.' } });
    }

    const validation = validateParams(req.body?.params);
    if (validation.error) return res.status(400).json({ error: validation.error });

    const id = randomUUID();
    jobDir = join(JOBS_DIR, id);
    await mkdir(join(jobDir, 'input'), { recursive: true, mode: 0o750 });
    await mkdir(join(jobDir, 'results'), { recursive: true, mode: 0o750 });
    // The files' roles are defined by submission order, not by an untrusted client path.
    await writeFile(join(jobDir, 'input', 'nodes.csv'), files[0].buffer, { flag: 'wx', mode: 0o640 });
    await writeFile(join(jobDir, 'input', 'edges.csv'), files[1].buffer, { flag: 'wx', mode: 0o640 });
    await writeFile(join(jobDir, 'params.json'), `${JSON.stringify(validation.params, null, 2)}\n`, { flag: 'wx', mode: 0o640 });

    const now = utcNow();
    db.prepare(`INSERT INTO jobs
      (id, state, created_at, started_at, finished_at, params_json, error_json, results_json, pid, updated_at)
      VALUES (?, 'queued', ?, NULL, NULL, ?, NULL, '[]', NULL, ?)`)
      .run(id, now, JSON.stringify(validation.params), now);

    console.log(JSON.stringify({ time: now, service: 'api', event: 'job_accepted', jobId: id }));
    return res.status(202).json({ id, state: 'queued' });
  } catch (error) {
    if (jobDir) await rm(jobDir, { recursive: true, force: true }).catch(() => {});
    return next(error);
  }
});

app.get('/api/jobs', (_req, res) => {
  const rows = db.prepare('SELECT * FROM jobs ORDER BY created_at DESC, id DESC LIMIT 100').all();
  res.status(200).json({ jobs: rows.map(toPublicJob) });
});

app.get('/api/jobs/:id', (req, res) => {
  if (!isJobId(req.params.id)) return res.status(404).json({ error: { code: 'job_not_found', message: 'Задание не найдено.' } });
  const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: { code: 'job_not_found', message: 'Задание не найдено.' } });
  return res.status(200).json(toPublicJob(row));
});

app.get('/api/jobs/:id/results/:name', async (req, res, next) => {
  try {
    if (!isJobId(req.params.id)) return res.status(404).json({ error: { code: 'job_not_found', message: 'Задание не найдено.' } });
    const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: { code: 'job_not_found', message: 'Задание не найдено.' } });
    if (row.state !== 'succeeded') {
      return res.status(409).json({ error: { code: 'result_not_ready', message: 'Результат ещё не готов.' } });
    }
    let results;
    try { results = JSON.parse(row.results_json); } catch { results = []; }
    const requested = results.find((item) => item.name === req.params.name && item.name === 'route.json');
    if (!requested) return res.status(404).json({ error: { code: 'result_not_found', message: 'Результат не найден.' } });
    const outputPath = resolve(JOBS_DIR, req.params.id, 'results', 'route.json');
    const fileInfo = await stat(outputPath);
    if (!fileInfo.isFile()) return res.status(404).json({ error: { code: 'result_not_found', message: 'Файл результата отсутствует.' } });
    return res.download(outputPath, 'route.json');
  } catch (error) {
    if (error?.code === 'ENOENT') return res.status(404).json({ error: { code: 'result_not_found', message: 'Файл результата отсутствует.' } });
    return next(error);
  }
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: { code: 'endpoint_not_found', message: 'API-адрес не найден.' } });
});

app.use(express.static(resolve(PROJECT_ROOT, 'public'), { index: 'index.html', maxAge: 0 }));
app.use((req, res) => {
  res.status(404).json({ error: { code: 'not_found', message: 'Страница не найдена.' } });
});

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    const status = tooLarge ? 413 : 400;
    const code = tooLarge ? 'file_too_large' : 'upload_error';
    const message = tooLarge
      ? 'Размер одного файла превышает 10 MiB.'
      : 'Не удалось принять загрузку. Проверьте, что загружаются два файла в поле files.';
    return res.status(status).json({ error: { code, message } });
  }
  console.error(JSON.stringify({ time: utcNow(), service: 'api', event: 'request_error', message: error?.message || 'Unknown error' }));
  return res.status(500).json({ error: { code: 'internal_error', message: 'Внутренняя ошибка сервера. Подробности доступны в журнале службы.' } });
});

const server = app.listen(API_PORT, API_HOST, () => {
  console.log(JSON.stringify({ time: utcNow(), service: 'api', event: 'started', host: API_HOST, port: API_PORT, topic: '51', db: '(SQLite)' }));
});

function shutdown(signal) {
  console.log(JSON.stringify({ time: utcNow(), service: 'api', event: 'stopping', signal }));
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
