import { formatUtcTimestamp } from './date-utils.mjs';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const POLL_DELAY_MS = 1800;
const STORAGE_KEY = 'routelab.selectedJobId';

const $ = (selector) => document.querySelector(selector);
const elements = {
  apiIndicator: $('#api-indicator'),
  apiIndicatorText: $('#api-indicator-text'),
  form: $('#job-form'),
  nodesFile: $('#nodes-file'),
  edgesFile: $('#edges-file'),
  nodesName: $('#nodes-name'),
  edgesName: $('#edges-name'),
  source: $('#source'),
  target: $('#target'),
  submitButton: $('#submit-button'),
  formMessage: $('#form-message'),
  currentJob: $('#current-job'),
  refreshCurrent: $('#refresh-current'),
  refreshJobs: $('#refresh-jobs'),
  jobsList: $('#jobs-list'),
  toast: $('#toast'),
};

const state = {
  selectedJobId: null,
  selectedJob: null,
  jobs: [],
  pollTimer: null,
  pollBusy: false,
  toastTimer: null,
};

function escapeStateClass(value) {
  return ['queued', 'running', 'succeeded', 'failed'].includes(value) ? value : 'failed';
}

function stateLabel(value) {
  return ({ queued: 'В очереди', running: 'Выполняется', succeeded: 'Готово', failed: 'Ошибка' })[value] || 'Неизвестно';
}

function formatDate(value) {
  return formatUtcTimestamp(value);
}

async function readResponse(response) {
  const contentType = response.headers.get('content-type') || '';
  let body;
  if (contentType.includes('application/json')) {
    try { body = await response.json(); } catch { body = null; }
  } else {
    try { body = await response.text(); } catch { body = ''; }
  }
  if (!response.ok) {
    const fallbackMessage = response.status === 413
      ? 'Файл слишком большой: сервер отклонил загрузку. Допустимо не более 10 МиБ на файл.'
      : response.status === 400
        ? 'Сервер отклонил запрос. Проверьте формат файлов и параметры.'
        : `Сервер ответил HTTP ${response.status}.`;
    const message = body?.error?.message || fallbackMessage;
    const error = new Error(message);
    error.status = response.status;
    error.code = body?.error?.code || 'http_error';
    throw error;
  }
  return body;
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  return readResponse(response);
}

function showToast(message, type = 'info') {
  clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle('error', type === 'error');
  elements.toast.hidden = false;
  state.toastTimer = setTimeout(() => { elements.toast.hidden = true; }, 4200);
}

function showFormMessage(message, type = 'error') {
  elements.formMessage.textContent = message;
  elements.formMessage.classList.toggle('success', type === 'success');
  elements.formMessage.hidden = false;
}

function clearFormMessage() {
  elements.formMessage.textContent = '';
  elements.formMessage.classList.remove('success');
  elements.formMessage.hidden = true;
}

function setApiStatus(online, message) {
  elements.apiIndicator.classList.toggle('is-online', online);
  elements.apiIndicator.classList.toggle('is-offline', !online);
  elements.apiIndicator.classList.toggle('is-waiting', false);
  elements.apiIndicatorText.textContent = message;
}

async function checkHealth() {
  try {
    const health = await apiRequest('/api/health');
    if (health?.status !== 'ok') throw new Error('API вернул неожиданный статус.');
    setApiStatus(true, `API доступно · тема ${health.topic}`);
  } catch (error) {
    setApiStatus(false, 'API недоступно');
    showToast(`Не удалось подключиться к серверу: ${error.message}`, 'error');
  }
}

function makeStatusBadge(value) {
  const badge = document.createElement('span');
  badge.className = `status-badge state-${escapeStateClass(value)}`;
  badge.textContent = stateLabel(value);
  return badge;
}

function makeText(tagName, className, value) {
  const node = document.createElement(tagName);
  if (className) node.className = className;
  node.textContent = value == null ? '' : String(value);
  return node;
}

function renderJobs(jobs = state.jobs) {
  elements.jobsList.replaceChildren();
  if (!Array.isArray(jobs) || jobs.length === 0) {
    elements.jobsList.append(makeText('div', 'list-empty', 'Пока нет заданий. Отправь первое — оно появится здесь.'));
    return;
  }

  for (const job of jobs) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `job-row${job.id === state.selectedJobId ? ' is-selected' : ''}`;
    button.dataset.jobId = job.id;
    button.setAttribute('aria-label', `Открыть задание ${job.id}, состояние: ${stateLabel(job.state)}`);

    const main = makeText('div', 'job-row-main', '');
    main.append(makeText('span', 'job-row-id', job.id.slice(0, 8)));
    main.append(makeStatusBadge(job.state));
    const meta = makeText('div', 'job-row-meta', '');
    meta.append(makeText('span', '', formatDate(job.createdAt)));
    const outcome = job.state === 'succeeded' ? 'Результат готов' : job.state === 'failed' ? 'Требует внимания' : 'Обработка';
    meta.append(makeText('span', '', outcome));
    button.append(main, meta);
    button.addEventListener('click', () => selectJob(job.id));
    elements.jobsList.append(button);
  }
}

async function loadJobs({ quiet = false } = {}) {
  try {
    const response = await apiRequest('/api/jobs');
    // The API contract is { jobs: [...] }; each job's lifecycle property is `state`.
    if (!Array.isArray(response?.jobs)) {
      throw new Error('API вернул неверный формат истории: ожидалось поле jobs с массивом заданий.');
    }
    state.jobs = response.jobs.filter((job) => job && typeof job.id === 'string' && typeof job.state === 'string');
    renderJobs(state.jobs);
    return state.jobs;
  } catch (error) {
    if (!quiet) showToast(`Не удалось обновить историю: ${error.message}`, 'error');
    if (state.jobs.length === 0) {
      elements.jobsList.replaceChildren(makeText('div', 'list-empty', `История временно недоступна. ${error.message}`));
    }
    return null;
  }
}

function appendDateItem(container, label, value) {
  const card = makeText('div', 'detail-date', '');
  card.append(makeText('span', '', label), makeText('strong', '', formatDate(value)));
  container.append(card);
}

function renderEmptyJob() {
  elements.currentJob.className = 'empty-state';
  elements.currentJob.replaceChildren();
  const icon = document.createElement('div');
  icon.className = 'empty-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = '<svg viewBox="0 0 48 48"><circle cx="12" cy="12" r="5"/><circle cx="36" cy="24" r="5"/><circle cx="12" cy="36" r="5"/><path d="M17 14.5 31 21M17 33.5 31 27"/></svg>';
  elements.currentJob.append(icon,
    makeText('h3', '', 'Здесь появится маршрут'),
    makeText('p', '', 'Выбери два CSV, укажи начало и цель, затем отправь задание. Статус и результат обновятся здесь.'));
  elements.refreshCurrent.disabled = true;
}

async function fetchResult(job) {
  const resultInfo = Array.isArray(job.results) ? job.results.find((item) => item.name === 'route.json') : null;
  if (!resultInfo?.url) return null;
  try {
    return await apiRequest(resultInfo.url);
  } catch {
    return null;
  }
}

function renderRouteVisualization(route) {
  const visualization = makeText('div', 'route-visual', '');
  if (!Array.isArray(route) || route.length === 0) return visualization;
  route.forEach((nodeId, index) => {
    if (index > 0) visualization.append(makeText('span', 'route-arrow', '→'));
    visualization.append(makeText('span', 'route-node', nodeId));
  });
  return visualization;
}

function renderJobDetail(job, resultPayload = null) {
  elements.currentJob.className = 'current-job';
  elements.currentJob.replaceChildren();
  elements.refreshCurrent.disabled = false;

  const top = makeText('div', 'job-detail-top', '');
  const idBox = makeText('div', '', '');
  idBox.append(makeText('p', 'job-id-caption', 'Идентификатор задания'), makeText('div', 'job-id', job.id));
  top.append(idBox, makeStatusBadge(job.state));
  elements.currentJob.append(top);

  const dates = makeText('div', 'detail-dates', '');
  appendDateItem(dates, 'Создано', job.createdAt);
  appendDateItem(dates, 'Начато', job.startedAt);
  appendDateItem(dates, 'Завершено', job.finishedAt);
  elements.currentJob.append(dates);

  if (job.state === 'queued' || job.state === 'running') {
    const pending = makeText('div', 'pending-note', '');
    pending.append(makeText('span', 'spinner', ''), makeText('span', '', job.state === 'queued'
      ? 'Задание принято и ожидает свободного обработчика. Эта карточка обновляется автоматически.'
      : 'Worker выполняет обработку. Статус обновляется автоматически.'));
    elements.currentJob.append(pending);
    return;
  }

  if (job.state === 'failed') {
    const errorBox = makeText('div', 'error-detail', '');
    errorBox.append(makeText('strong', '', job.error?.code || 'processing_error'), makeText('p', '', job.error?.message || 'Задание завершилось с ошибкой. Проверь журналы API и worker.'));
    elements.currentJob.append(errorBox);
    return;
  }

  if (job.state === 'succeeded') {
    const result = makeText('div', 'route-result', '');
    const actions = makeText('div', 'result-actions', '');
    const resultInfo = Array.isArray(job.results) ? job.results.find((item) => item.name === 'route.json' && typeof item.url === 'string') : null;
    if (resultInfo?.url) {
      const download = makeText('a', 'download-link', 'Скачать route.json ↓');
      download.href = resultInfo.url;
      download.download = 'route.json';
      actions.append(download);
    }

    if (!resultPayload || !Object.hasOwn(resultPayload, 'route') || !Object.hasOwn(resultPayload, 'cost')) {
      result.append(makeText('div', 'pending-note', 'Задание завершено, но автоматически прочитать JSON результата не удалось. Попробуй скачать файл по ссылке или нажми «Обновить».'));
      if (actions.childElementCount > 0) result.append(actions);
      elements.currentJob.append(result);
      return;
    }

    const stats = makeText('div', 'result-stats', '');
    const pathStat = makeText('div', '', '');
    pathStat.append(makeText('p', 'stat-label', 'Найденный путь'));
    if (Array.isArray(resultPayload.route)) {
      pathStat.append(renderRouteVisualization(resultPayload.route));
    } else {
      pathStat.append(makeText('p', 'no-route-note', 'Цель недостижима из выбранной начальной вершины.'));
    }
    const costStat = makeText('div', '', '');
    costStat.append(makeText('p', 'stat-label', 'Общая стоимость'), makeText('p', 'stat-value cost', resultPayload.cost === null ? '—' : resultPayload.cost));
    stats.append(pathStat, costStat);
    result.append(stats);

    if (actions.childElementCount > 0) result.append(actions);

    const details = document.createElement('details');
    details.className = 'json-details';
    details.append(makeText('summary', '', 'Показать JSON результата'));
    const pre = makeText('pre', '', JSON.stringify(resultPayload, null, 2));
    details.append(pre);
    result.append(details);
    elements.currentJob.append(result);
  }
}

async function loadJob(id, { quiet = false } = {}) {
  try {
    const job = await apiRequest(`/api/jobs/${encodeURIComponent(id)}`);
    if (id !== state.selectedJobId) return null;
    state.selectedJob = job;
    let resultPayload = null;
    if (job.state === 'succeeded') resultPayload = await fetchResult(job);
    if (id !== state.selectedJobId) return null;
    renderJobDetail(job, resultPayload);
    renderJobs();
    return job;
  } catch (error) {
    if (!quiet) showToast(`Не удалось открыть задание: ${error.message}`, 'error');
    return null;
  }
}

function startPolling() {
  stopPolling();
  schedulePoll();
}

function stopPolling() {
  if (state.pollTimer) clearTimeout(state.pollTimer);
  state.pollTimer = null;
}

function schedulePoll() {
  stopPolling();
  if (!state.selectedJobId || !state.selectedJob || !['queued', 'running'].includes(state.selectedJob.state)) return;
  state.pollTimer = setTimeout(async () => {
    if (state.pollBusy) {
      schedulePoll();
      return;
    }
    state.pollBusy = true;
    try {
      const id = state.selectedJobId;
      const job = await loadJob(id, { quiet: true });
      await loadJobs({ quiet: true });
      if (job && ['queued', 'running'].includes(job.state)) schedulePoll();
      else stopPolling();
    } finally {
      state.pollBusy = false;
    }
  }, POLL_DELAY_MS);
}

async function selectJob(id) {
  if (!id) return;
  state.selectedJobId = id;
  try { localStorage.setItem(STORAGE_KEY, id); } catch { /* storage may be disabled */ }
  renderJobs();
  const job = await loadJob(id);
  if (job && ['queued', 'running'].includes(job.state)) startPolling();
  else stopPolling();
}

function updateFileName(input, display) {
  const file = input.files?.[0];
  display.textContent = file ? file.name : 'Файл не выбран';
  display.classList.toggle('has-file', Boolean(file));
  input.closest('.file-drop')?.classList.toggle('has-file', Boolean(file));
}

function handleFileChange(input, display) {
  updateFileName(input, display);
  const oversized = [elements.nodesFile.files?.[0], elements.edgesFile.files?.[0]]
    .filter(Boolean)
    .find((file) => file.size > MAX_FILE_BYTES);
  if (oversized) {
    const sizeMiB = (oversized.size / (1024 * 1024)).toFixed(2);
    showFormMessage(`Файл «${oversized.name}» слишком большой (${sizeMiB} МиБ). Максимальный размер — 10 МиБ на файл.`);
  } else {
    clearFormMessage();
  }
}

elements.nodesFile.addEventListener('change', () => handleFileChange(elements.nodesFile, elements.nodesName));
elements.edgesFile.addEventListener('change', () => handleFileChange(elements.edgesFile, elements.edgesName));

for (const drop of document.querySelectorAll('.file-drop')) {
  drop.addEventListener('dragover', (event) => { event.preventDefault(); drop.classList.add('is-dragging'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-dragging'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('is-dragging');
    const input = drop.querySelector('input[type="file"]');
    if (!input || !event.dataTransfer?.files?.length) return;
    try {
      const transfer = new DataTransfer();
      transfer.items.add(event.dataTransfer.files[0]);
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch { showToast('Не удалось перетащить файл в это поле. Нажми «Выбрать файл».', 'error'); }
  });
}

function validateForm(nodes, edges, source, target) {
  elements.source.classList.toggle('invalid', !source);
  elements.target.classList.toggle('invalid', !target);
  if (!nodes || !edges) return 'Выбери оба файла: сначала nodes.csv, затем edges.csv.';
  const oversized = [nodes, edges].find((file) => file.size > MAX_FILE_BYTES);
  if (oversized) {
    const sizeMiB = (oversized.size / (1024 * 1024)).toFixed(2);
    return `Файл «${oversized.name}» слишком большой (${sizeMiB} МиБ). Максимальный размер — 10 МиБ на файл.`;
  }
  if (!source || !target) return 'Укажи начальную и конечную вершины.';
  if (source.length > 128 || target.length > 128) return 'Идентификатор вершины слишком длинный.';
  return null;
}

elements.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFormMessage();
  const nodes = elements.nodesFile.files?.[0];
  const edges = elements.edgesFile.files?.[0];
  const source = elements.source.value.trim();
  const target = elements.target.value.trim();
  const validationMessage = validateForm(nodes, edges, source, target);
  if (validationMessage) {
    showFormMessage(validationMessage);
    return;
  }

  const formData = new FormData();
  formData.append('files', nodes, nodes.name);
  formData.append('files', edges, edges.name);
  formData.append('params', JSON.stringify({ source, target }));
  elements.submitButton.disabled = true;
  elements.submitButton.querySelector('span:first-child').textContent = 'Отправляем задание…';
  try {
    const accepted = await apiRequest('/api/jobs', { method: 'POST', body: formData });
    showFormMessage(`Задание принято: ${accepted.id}. Состояние будет обновляться автоматически.`, 'success');
    showToast('Задание добавлено в очередь.');
    await loadJobs({ quiet: true });
    await selectJob(accepted.id);
  } catch (error) {
    showFormMessage(error.message || 'Не удалось отправить задание.');
  } finally {
    elements.submitButton.disabled = false;
    elements.submitButton.querySelector('span:first-child').textContent = 'Найти кратчайший путь';
  }
});

elements.refreshJobs.addEventListener('click', () => loadJobs());
elements.refreshCurrent.addEventListener('click', async () => {
  if (!state.selectedJobId) return;
  const job = await loadJob(state.selectedJobId);
  if (job && ['queued', 'running'].includes(job.state)) startPolling();
  else stopPolling();
});

elements.source.addEventListener('input', () => elements.source.classList.remove('invalid'));
elements.target.addEventListener('input', () => elements.target.classList.remove('invalid'));

async function init() {
  renderEmptyJob();
  await checkHealth();
  const jobs = await loadJobs({ quiet: true });
  if (!jobs?.length) return;
  let savedId = null;
  try { savedId = localStorage.getItem(STORAGE_KEY); } catch { /* storage may be disabled */ }
  const initialId = jobs.some((job) => job.id === savedId) ? savedId : jobs[0].id;
  await selectJob(initialId);
}

init();
