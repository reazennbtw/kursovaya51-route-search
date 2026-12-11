#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { InputError, solveFromCsv } from './route.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const options = {
  nodes: resolve(projectRoot, 'fixtures/51/nodes.csv'),
  edges: resolve(projectRoot, 'fixtures/51/edges.csv'),
  source: 'A',
  target: 'D',
  out: resolve(process.cwd(), 'route.json'),
};

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const key = args[i];
  if (!['--nodes', '--edges', '--source', '--target', '--out'].includes(key)) {
    console.error(`Неизвестный аргумент: ${key}`);
    console.error('Использование: node src/solve-case.mjs [--nodes FILE] [--edges FILE] [--source ID] [--target ID] [--out FILE]');
    process.exit(2);
  }
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    console.error(`Для ${key} нужно указать значение.`);
    process.exit(2);
  }
  const property = key.slice(2);
  options[property] = property === 'nodes' || property === 'edges' || property === 'out'
    ? resolve(process.cwd(), value)
    : value;
  i += 1;
}

try {
  const [nodesCsv, edgesCsv] = await Promise.all([
    readFile(options.nodes),
    readFile(options.edges),
  ]);
  const result = solveFromCsv(nodesCsv, edgesCsv, {
    source: options.source,
    target: options.target,
  });
  await writeFile(options.out, `${JSON.stringify(result, null, 2)}\n`, { flag: 'w' });
  console.log(`Маршрут: ${result.route === null ? 'не найден' : result.route.join(' -> ')}`);
  console.log(`Стоимость: ${result.cost === null ? 'null' : result.cost}`);
  console.log(`Результат записан в: ${options.out}`);
} catch (error) {
  if (error instanceof InputError) {
    console.error(`[${error.code}] ${error.message}`);
  } else {
    console.error(`[error] ${error.message}`);
  }
  process.exitCode = 1;
}
