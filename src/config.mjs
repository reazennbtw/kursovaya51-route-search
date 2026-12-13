import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = resolve(process.env.FILELAB_DATA_DIR || resolve(PROJECT_ROOT, 'data'));
export const JOBS_DIR = resolve(DATA_DIR, 'jobs');
export const DB_PATH = resolve(process.env.FILELAB_DB_PATH || resolve(DATA_DIR, 'jobs.sqlite'));
export const API_HOST = process.env.HOST || '127.0.0.1';
export const API_PORT = Number.parseInt(process.env.PORT || '3000', 10);
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_UPLOAD_FILES = 2;

export function ensureDataDirectories() {
  mkdirSync(DATA_DIR, { recursive: true, mode: 0o750 });
  mkdirSync(JOBS_DIR, { recursive: true, mode: 0o750 });
  mkdirSync(dirname(DB_PATH), { recursive: true, mode: 0o750 });
}

const configuredJobTimeout = Number.parseInt(process.env.JOB_TIMEOUT_MS || '30000', 10);
export const JOB_TIMEOUT_MS = Number.isSafeInteger(configuredJobTimeout)
  && configuredJobTimeout >= 1000
  && configuredJobTimeout <= 600000
  ? configuredJobTimeout
  : 30000;
