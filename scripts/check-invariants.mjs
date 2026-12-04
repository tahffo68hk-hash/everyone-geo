#!/usr/bin/env node
// Mechanical checks for rules that used to live only in prose.
// Dates, publication defaults, secret material, and the WeChat draft-only path.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const FUTURE_SLACK_MS = 5 * 60 * 1000;
const DATE_KEYS = new Set([
  'updatedAt',
  'completedAt',
  'lastRunAt',
  'verifiedAt',
  'startedAt',
]);
const MILESTONE_STATUS = new Set(['DONE', 'IN_PROGRESS', 'NOT_STARTED', 'BLOCKED']);
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.next',
  'coverage',
  '.runtime',
  'output',
]);
const SECRET_RE = /(?:sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})/;
const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.ps1', '.json', '.yml', '.yaml', '.md', '.example']);

export function collectErrors(root) {
  const errors = [];
  const fail = (message) => errors.push(message);

  checkProjectStatus(root, fail);
  checkEnvExample(root, fail);
  checkPublicationModeSource(root, fail);
  checkWeChatDraftOnly(root, fail);
  checkDevControl(root, fail);
  checkStatusPage(root, fail);
  checkNoSecretMaterial(root, fail);
  return errors;
}

function readText(root, rel, fail) {
  const path = join(root, rel);
  if (!existsSync(path)) {
    fail(`missing ${rel}`);
    return null;
  }
  return readFileSync(path, 'utf8');
}

function checkProjectStatus(root, fail) {
  const raw = readText(root, 'project-status.json', fail);
  if (raw == null) return;
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    fail(`project-status.json is not JSON (${error.message})`);
    return;
  }
  const milestones = Array.isArray(data.milestones) ? data.milestones : null;
  if (!milestones) {
    fail('project-status.json milestones must be an array');
    return;
  }
  const now = Date.now() + FUTURE_SLACK_MS;
  walkDates(data, 'project-status.json', now, fail);
  milestones.forEach((milestone, index) => {
    const label = `project-status.json milestones[${index}]`;
    if (!milestone || typeof milestone !== 'object') {
      fail(`${label} must be an object`);
      return;
    }
    if (!MILESTONE_STATUS.has(milestone.status)) {
      fail(`${label}.status must be one of ${[...MILESTONE_STATUS].join(', ')} (actual: ${milestone.status})`);
    }
    if (milestone.commit != null && milestone.commit !== '' && !/^[0-9a-f]{7,40}$/.test(milestone.commit)) {
      fail(`${label}.commit must be a hex sha or empty`);
    }
  });
}

function walkDates(value, path, now, fail) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkDates(item, `${path}[${index}]`, now, fail));
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (DATE_KEYS.has(key) && typeof child === 'string' && child.trim()) {
      const parsed = Date.parse(child);
      if (Number.isNaN(parsed)) fail(`${path}.${key} is not a parseable time (${child})`);
      else if (parsed > now) fail(`${path}.${key} is in the future (${child})`);
    } else {
      walkDates(child, `${path}.${key}`, now, fail);
    }
  }
}

function checkEnvExample(root, fail) {
  const text = readText(root, '.env.example', fail);
  if (text == null) return;
  const required = [
    ['ENABLE_REAL_PROVIDERS=false', /^ENABLE_REAL_PROVIDERS=false\s*$/m],
    ['PUBLICATION_MODE=mock', /^PUBLICATION_MODE=mock\s*$/m],
    ['EXTERNAL_PUBLISHING_ENABLED=false', /^EXTERNAL_PUBLISHING_ENABLED=false\s*$/m],
    ['DEEPSEEK_API_KEY=', /^DEEPSEEK_API_KEY=\s*$/m],
  ];
  for (const [label, pattern] of required) {
    if (!pattern.test(text)) fail(`.env.example must contain ${label}`);
  }
  const filledKey = text.match(/^[A-Z0-9_]*API_KEY=\S+/m);
  if (filledKey) fail(`.env.example must not ship a filled API key (${filledKey[0]})`);
}

function checkPublicationModeSource(root, fail) {
  const text = readText(root, 'packages/queue/src/publication-mode.ts', fail);
  if (text == null) return;
  if (!text.includes("return env.EXTERNAL_PUBLISHING_ENABLED === 'true' ? 'real' : 'mock'")) {
    fail('publication-mode.ts must keep the unset-mode default of mock');
  }
  if (/return\s+'real'/.test(text.replace("return env.EXTERNAL_PUBLISHING_ENABLED === 'true' ? 'real' : 'mock'", ''))) {
    fail('publication-mode.ts must not return real as a fallback');
  }
}

function checkWeChatDraftOnly(root, fail) {
  const rel = 'packages/queue/src/connectors/batch3/wechat-official.connector.ts';
  const text = readText(root, rel, fail);
  if (text == null) return;
  if (!text.includes('cgi-bin/draft/add')) fail(`${rel} must call the draft/add endpoint`);
  scanSource(root, (relPath, body) => {
    if (!relPath.startsWith(`packages${sep}`) && !relPath.startsWith(`apps${sep}`)) return;
    if (relPath.split(sep).includes('test')) return;
    if (body.includes('cgi-bin/freepublish') || body.includes('cgi-bin/message/mass')) {
      fail(`${relPath} calls a WeChat mass-send endpoint`);
    }
  }, fail);
}

function checkDevControl(root, fail) {
  const text = readText(root, 'scripts/dev-control.ps1', fail);
  if (text == null) return;
  const code = text
    .replace(/<#[\s\S]*?#>/g, '')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  if (/taskkill/i.test(code)) fail('scripts/dev-control.ps1 must not call taskkill');
  if (/Stop-Process\s+-Name\s+node/i.test(code)) {
    fail('scripts/dev-control.ps1 must not Stop-Process every node process');
  }
}

function checkStatusPage(root, fail) {
  const rel = 'apps/web/src/app/dev/status/page.tsx';
  const text = readText(root, rel, fail);
  if (text == null) return;
  if (/process\.env\.(?:DEEPSEEK_API_KEY|QWEN_API_KEY|JWT_SECRET|POSTGRES_PASSWORD)/.test(text)) {
    fail(`${rel} must not read secret environment values`);
  }
}

function checkNoSecretMaterial(root, fail) {
  scanSource(root, (relPath, body) => {
    if (relPath.split(sep).includes('test') || relPath.includes(`${sep}test${sep}`)) return;
    const match = body.match(SECRET_RE);
    if (match) fail(`${relPath} contains secret-shaped material (${match[0].slice(0, 8)}…)`);
  }, fail);
}

function scanSource(root, visit, fail) {
  let entries;
  try {
    entries = readdirSync(root);
  } catch (error) {
    fail(`cannot read ${root} (${error.message})`);
    return;
  }
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const path = join(dir, name);
      const info = statSync(path);
      if (info.isDirectory()) {
        walk(path);
        continue;
      }
      const relPath = relative(root, path);
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
      if (!SOURCE_EXT.has(ext) && name !== '.env.example') continue;
      if (info.size > 2_000_000) continue;
      let body;
      try {
        body = readFileSync(path, 'utf8');
      } catch {
        continue;
      }
      visit(relPath, body);
    }
  };
  walk(root);
}

function main() {
  const root = process.argv[2] ? join(process.cwd(), process.argv[2]) : process.cwd();
  const errors = collectErrors(root);
  for (const error of errors) console.error(`invariant: ${error}`);
  if (errors.length) {
    console.error(`${errors.length} invariant check(s) failed`);
    process.exit(1);
  }
  console.log('invariants ok');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
