import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { InputError, solveFromCsv } from './route.mjs';
import { JOBS_DIR } from './config.mjs';

const id = process.argv[2];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

try {
  if (!UUID_RE.test(id || '')) throw new InputError('invalid_job_id', 'Некорректный идентификатор задания.');
  const jobDir = join(JOBS_DIR, id);
  if (process.env.NODE_ENV === 'test') {
    const testDelay = Number.parseInt(process.env.FILELAB_TEST_DELAY_MS || '0', 10);
    if (Number.isSafeInteger(testDelay) && testDelay > 0 && testDelay <= 10000) {
      await new Promise((resolve) => setTimeout(resolve, testDelay));
    }
  }
  const [nodesCsv, edgesCsv, paramsText] = await Promise.all([
    readFile(join(jobDir, 'input', 'nodes.csv')),
    readFile(join(jobDir, 'input', 'edges.csv')),
    readFile(join(jobDir, 'params.json'), 'utf8'),
  ]);
  let params;
  try { params = JSON.parse(paramsText); } catch {
    throw new InputError('invalid_params', 'Не удалось прочитать параметры задания.');
  }
  const result = solveFromCsv(nodesCsv, edgesCsv, params);
  const resultsDir = join(jobDir, 'results');
  await mkdir(resultsDir, { recursive: true, mode: 0o750 });
  const destination = join(resultsDir, 'route.json');
  const temporary = join(resultsDir, `.route.json.tmp-${process.pid}`);
  await writeFile(temporary, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx', mode: 0o640 });
  await rename(temporary, destination);
  console.log(JSON.stringify({ event: 'processing_succeeded', jobId: id, result: 'route.json', routeFound: result.route !== null, cost: result.cost }));
} catch (error) {
  const known = error instanceof InputError;
  const payload = {
    code: known ? error.code : 'processing_error',
    message: known ? error.message : 'Внутренняя ошибка обработчика. Подробности доступны в журнале службы.',
    ...(known ? {} : { debug: error?.stack || String(error) }),
  };
  console.error(JSON.stringify(payload));
  process.exitCode = 1;
}
