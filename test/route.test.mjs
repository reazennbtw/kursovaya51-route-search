import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import {
  InputError,
  findShortestRoute,
  parseEdgesCsv,
  parseNodesCsv,
  solveFromCsv,
} from '../src/route.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nodesCsv = await readFile(resolve(root, 'fixtures/51/nodes.csv'));
const edgesCsv = await readFile(resolve(root, 'fixtures/51/edges.csv'));
const expected = JSON.parse(await readFile(resolve(root, 'cases/51/expected.json'), 'utf8'));

function throwsCode(fn, code) {
  assert.throws(fn, (error) => error instanceof InputError && error.code === code);
}

test('контрольный случай: A -> D даёт A,B,C,D со стоимостью 6', () => {
  const actual = solveFromCsv(nodesCsv, edgesCsv, { source: 'A', target: 'D' });
  assert.deepEqual(actual, expected.facts);
});

test('недостижимая вершина E возвращает null в обоих полях', () => {
  assert.deepEqual(
    solveFromCsv(nodesCsv, edgesCsv, { source: 'A', target: 'E' }),
    { route: null, cost: null },
  );
});

test('B -> D имеет стоимость 4', () => {
  assert.deepEqual(
    solveFromCsv(nodesCsv, edgesCsv, { source: 'B', target: 'D' }),
    { route: ['B', 'C', 'D'], cost: 4 },
  );
});

test('начало и цель совпадают: маршрут состоит из одной вершины', () => {
  assert.deepEqual(
    solveFromCsv(nodesCsv, edgesCsv, { source: 'A', target: 'A' }),
    { route: ['A'], cost: 0 },
  );
});

test('рёбра направленные: наличие A -> B не создаёт B -> A', () => {
  assert.deepEqual(findShortestRoute(['A', 'B'], [{ from: 'A', to: 'B', cost: 1 }], 'B', 'A'), {
    route: null,
    cost: null,
  });
});

test('при равных кратчайших путях возвращается один из допустимых маршрутов', () => {
  const result = findShortestRoute(
    ['A', 'B', 'C', 'D'],
    [
      { from: 'A', to: 'B', cost: 1 },
      { from: 'B', to: 'D', cost: 1 },
      { from: 'A', to: 'C', cost: 1 },
      { from: 'C', to: 'D', cost: 1 },
    ],
    'A',
    'D',
  );
  assert.equal(result.cost, 2);
  assert.equal(result.route[0], 'A');
  assert.equal(result.route.at(-1), 'D');
  assert.ok(['B', 'C'].includes(result.route[1]));
});

test('CSV поддерживает запятую внутри поля в кавычках', () => {
  assert.deepEqual(parseNodesCsv('id\r\n"A,1"\r\nB\r\n'), ['A,1', 'B']);
});

test('CSV поддерживает экранированную кавычку внутри поля', () => {
  assert.deepEqual(parseNodesCsv('id\n"A""B"\n'), ['A"B']);
});

test('CSV не теряет перевод строки внутри quoted field, но отклоняет его как ID', () => {
  throwsCode(() => parseNodesCsv('id\n"A\nB"\n'), 'invalid_vertex_id');
});

test('пустой файл отклоняется', () => {
  throwsCode(() => parseNodesCsv(''), 'empty_file');
});

test('неправильный заголовок отклоняется', () => {
  throwsCode(() => parseNodesCsv('node\nA\n'), 'invalid_header');
});

test('повторяющиеся ID вершин отклоняются', () => {
  throwsCode(() => parseNodesCsv('id\nA\nA\n'), 'duplicate_vertex');
});

test('пустой ID вершины отклоняется', () => {
  throwsCode(() => parseNodesCsv('id\nA\n""\n'), 'empty_vertex_id');
});

test('лимит вершин 200 соблюдается', () => {
  const data = `id\n${Array.from({ length: 201 }, (_, i) => `N${i}`).join('\n')}\n`;
  throwsCode(() => parseNodesCsv(data), 'too_many_vertices');
});

test('ребро со ссылкой на отсутствующую вершину отклоняется', () => {
  throwsCode(
    () => findShortestRoute(['A'], [{ from: 'A', to: 'B', cost: 1 }], 'A', 'A'),
    'unknown_vertex',
  );
});

test('нулевая стоимость отклоняется', () => {
  throwsCode(() => parseEdgesCsv('from,to,cost\nA,B,0\n'), 'invalid_cost');
});

test('отрицательная стоимость отклоняется', () => {
  throwsCode(() => parseEdgesCsv('from,to,cost\nA,B,-1\n'), 'invalid_cost');
});

test('дробная стоимость отклоняется', () => {
  throwsCode(() => parseEdgesCsv('from,to,cost\nA,B,1.5\n'), 'invalid_cost');
});

test('небезопасное целое отклоняется', () => {
  throwsCode(() => parseEdgesCsv('from,to,cost\nA,B,9007199254740992\n'), 'invalid_cost');
});

test('незакрытая кавычка отклоняется', () => {
  throwsCode(() => parseNodesCsv('id\n"A\n'), 'invalid_csv');
});

test('кавычка в середине неэкранированного поля отклоняется', () => {
  throwsCode(() => parseNodesCsv('id\nAB"C\n'), 'invalid_csv');
});

test('некорректный UTF-8 отклоняется', () => {
  throwsCode(() => parseNodesCsv(Buffer.from([0x69, 0x64, 0x0a, 0xff])), 'invalid_encoding');
});

test('переполнение итоговой стоимости обнаруживается, а не округляется', () => {
  throwsCode(
    () => findShortestRoute(
      ['A', 'B', 'C'],
      [
        { from: 'A', to: 'B', cost: Number.MAX_SAFE_INTEGER },
        { from: 'B', to: 'C', cost: 1 },
      ],
      'A',
      'C',
    ),
    'cost_overflow',
  );
});

test('неизвестная начальная или конечная вершина отклоняется', () => {
  throwsCode(() => solveFromCsv(nodesCsv, edgesCsv, { source: 'X', target: 'D' }), 'unknown_vertex');
  throwsCode(() => solveFromCsv(nodesCsv, edgesCsv, { source: 'A', target: 'X' }), 'unknown_vertex');
});
