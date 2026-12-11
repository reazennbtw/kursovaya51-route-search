/**
 * Core logic for coursework topic 51:
 * "Поиск маршрута в файловом описании сети".
 *
 * No network requests are performed here. CSV is parsed with a small state
 * machine (quoted fields, escaped quotes, and embedded newlines are supported),
 * rather than by splitting lines or fields on commas.
 */

export class InputError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'InputError';
    this.code = code;
  }
}

const MAX_VERTICES = 200;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

function decodeUtf8(input, fileName) {
  if (typeof input === 'string') {
    return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  }

  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    let decoded;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(input);
    } catch {
      throw new InputError('invalid_encoding', `${fileName}: файл должен быть в корректной кодировке UTF-8.`);
    }
    return decoded.charCodeAt(0) === 0xfeff ? decoded.slice(1) : decoded;
  }

  throw new InputError('invalid_input', `${fileName}: ожидалась строка или последовательность байтов.`);
}

/** Parse RFC-4180-style CSV records, including commas and newlines in quotes. */
function parseCsvRows(input, fileName) {
  const text = decodeUtf8(input, fileName);
  if (text.includes('\0')) {
    throw new InputError('invalid_csv', `${fileName}: обнаружен нулевой байт.`);
  }

  const rows = [];
  let fields = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let recordTouched = false;

  const pushField = () => {
    fields.push(field);
    field = '';
    afterClosingQuote = false;
  };

  const pushRecord = () => {
    const hadContent = recordTouched || fields.length > 0 || field.length > 0;
    pushField();
    // Ignore blank physical lines, but preserve an explicit empty quoted field (\"\").
    if (hadContent) rows.push(fields);
    fields = [];
    recordTouched = false;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
          afterClosingQuote = true;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (afterClosingQuote) {
      if (ch === ',') {
        pushField();
        recordTouched = true;
      } else if (ch === '\n' || ch === '\r') {
        pushRecord();
        if (ch === '\r' && text[i + 1] === '\n') i += 1;
      } else {
        throw new InputError('invalid_csv', `${fileName}: недопустимый символ после закрывающей кавычки (позиция ${i + 1}).`);
      }
      continue;
    }

    if (ch === '"') {
      if (field.length !== 0) {
        throw new InputError('invalid_csv', `${fileName}: кавычка внутри неэкранированного поля (позиция ${i + 1}).`);
      }
      inQuotes = true;
      recordTouched = true;
    } else if (ch === ',') {
      pushField();
      recordTouched = true;
    } else if (ch === '\n' || ch === '\r') {
      if (recordTouched || fields.length > 0 || field.length > 0) pushRecord();
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else {
      field += ch;
      recordTouched = true;
    }
  }

  if (inQuotes) {
    throw new InputError('invalid_csv', `${fileName}: не закрыта кавычка в конце файла.`);
  }
  if (recordTouched || fields.length > 0 || field.length > 0 || afterClosingQuote) {
    pushRecord();
  }

  return rows;
}

function trimRow(row) {
  return row.map((value) => value.trim());
}

function requireHeader(rows, expected, fileName) {
  if (rows.length === 0) {
    throw new InputError('empty_file', `${fileName}: файл пустой или не содержит заголовок.`);
  }
  const header = trimRow(rows[0]);
  if (header.length !== expected.length || header.some((name, i) => name !== expected[i])) {
    throw new InputError(
      'invalid_header',
      `${fileName}: ожидается заголовок ${expected.join(',')}.`,
    );
  }
  return rows.slice(1);
}

export function parseNodesCsv(input) {
  const rows = parseCsvRows(input, 'nodes.csv');
  const records = requireHeader(rows, ['id'], 'nodes.csv');

  if (records.length === 0) {
    throw new InputError('empty_graph', 'nodes.csv: в графе должна быть хотя бы одна вершина.');
  }
  if (records.length > MAX_VERTICES) {
    throw new InputError('too_many_vertices', `nodes.csv: допустимо не более ${MAX_VERTICES} вершин.`);
  }

  const ids = [];
  const seen = new Set();
  for (let i = 0; i < records.length; i += 1) {
    const row = trimRow(records[i]);
    if (row.length !== 1) {
      throw new InputError('invalid_node_row', `nodes.csv: строка ${i + 2} должна содержать один столбец id.`);
    }
    const id = row[0];
    if (!id) {
      throw new InputError('empty_vertex_id', `nodes.csv: пустой id в строке ${i + 2}.`);
    }
    if (id.includes('\n') || id.includes('\r')) {
      throw new InputError('invalid_vertex_id', `nodes.csv: id в строке ${i + 2} не может содержать перевод строки.`);
    }
    if (seen.has(id)) {
      throw new InputError('duplicate_vertex', `nodes.csv: вершина «${id}» встречается больше одного раза.`);
    }
    seen.add(id);
    ids.push(id);
  }

  return ids;
}

export function parseEdgesCsv(input) {
  const rows = parseCsvRows(input, 'edges.csv');
  const records = requireHeader(rows, ['from', 'to', 'cost'], 'edges.csv');
  const edges = [];

  for (let i = 0; i < records.length; i += 1) {
    const row = trimRow(records[i]);
    if (row.length !== 3) {
      throw new InputError('invalid_edge_row', `edges.csv: строка ${i + 2} должна содержать from,to,cost.`);
    }

    const [from, to, costText] = row;
    if (!from || !to) {
      throw new InputError('empty_edge_endpoint', `edges.csv: пустой from или to в строке ${i + 2}.`);
    }
    if (!/^\d+$/.test(costText)) {
      throw new InputError('invalid_cost', `edges.csv: стоимость в строке ${i + 2} должна быть положительным целым числом.`);
    }

    const cost = Number(costText);
    if (!Number.isSafeInteger(cost) || cost <= 0) {
      throw new InputError('invalid_cost', `edges.csv: стоимость в строке ${i + 2} должна быть положительным безопасным целым числом.`);
    }

    edges.push({ from, to, cost });
  }

  return edges;
}

/** Find a cheapest route in a directed graph using Dijkstra's algorithm. */
export function findShortestRoute(nodes, edges, source, target) {
  if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > MAX_VERTICES) {
    throw new InputError('invalid_graph', `Граф должен содержать от 1 до ${MAX_VERTICES} вершин.`);
  }

  const nodeSet = new Set();
  for (const id of nodes) {
    if (typeof id !== 'string' || id.trim() === '' || nodeSet.has(id)) {
      throw new InputError('invalid_graph', 'Список вершин содержит пустой или повторяющийся id.');
    }
    nodeSet.add(id);
  }

  if (typeof source !== 'string' || !nodeSet.has(source)) {
    throw new InputError('unknown_vertex', `Начальная вершина «${String(source)}» отсутствует в nodes.csv.`);
  }
  if (typeof target !== 'string' || !nodeSet.has(target)) {
    throw new InputError('unknown_vertex', `Конечная вершина «${String(target)}» отсутствует в nodes.csv.`);
  }

  const adjacency = new Map(nodes.map((id) => [id, []]));
  for (let i = 0; i < edges.length; i += 1) {
    const edge = edges[i];
    if (!nodeSet.has(edge.from) || !nodeSet.has(edge.to)) {
      throw new InputError('unknown_vertex', `Ребро ${i + 1} ссылается на вершину, которой нет в nodes.csv.`);
    }
    if (!Number.isSafeInteger(edge.cost) || edge.cost <= 0) {
      throw new InputError('invalid_cost', `Стоимость ребра ${i + 1} должна быть положительным безопасным целым числом.`);
    }
    adjacency.get(edge.from).push(edge);
  }

  // Distances are BigInt internally to compare sums without precision loss.
  const distance = new Map(nodes.map((id) => [id, null]));
  const previous = new Map();
  const visited = new Set();
  distance.set(source, 0n);

  // The graph is limited to 200 vertices, so an O(V^2 + E) implementation is ample.
  while (visited.size < nodes.length) {
    let current = null;
    let currentDistance = null;

    for (const id of nodes) {
      if (visited.has(id)) continue;
      const candidate = distance.get(id);
      if (candidate !== null && (currentDistance === null || candidate < currentDistance)) {
        current = id;
        currentDistance = candidate;
      }
    }

    if (current === null) break; // Remaining vertices are unreachable.
    if (current === target) break;
    visited.add(current);

    for (const edge of adjacency.get(current)) {
      if (visited.has(edge.to)) continue;
      const candidate = currentDistance + BigInt(edge.cost);
      const oldDistance = distance.get(edge.to);
      if (oldDistance === null || candidate < oldDistance) {
        distance.set(edge.to, candidate);
        previous.set(edge.to, current);
      }
    }
  }

  const finalDistance = distance.get(target);
  if (finalDistance === null) return { route: null, cost: null };
  if (finalDistance > MAX_SAFE_BIGINT) {
    throw new InputError('cost_overflow', 'Стоимость кратчайшего маршрута превышает безопасный диапазон целых чисел JavaScript.');
  }

  const route = [target];
  let cursor = target;
  while (cursor !== source) {
    const parent = previous.get(cursor);
    if (parent === undefined) {
      throw new InputError('internal_path_error', 'Не удалось восстановить найденный маршрут.');
    }
    route.push(parent);
    cursor = parent;
  }
  route.reverse();

  return { route, cost: Number(finalDistance) };
}

export function solveFromCsv(nodesCsv, edgesCsv, { source, target }) {
  if (!source || !target || typeof source !== 'string' || typeof target !== 'string') {
    throw new InputError('invalid_params', 'Параметры source и target должны быть непустыми строками.');
  }
  const nodes = parseNodesCsv(nodesCsv);
  const edges = parseEdgesCsv(edgesCsv);
  return findShortestRoute(nodes, edges, source, target);
}
