import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { collectErrors } from './check-invariants.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED = [
  'project-status.json',
  '.env.example',
  'packages/queue/src/publication-mode.ts',
  'packages/queue/src/connectors/batch3/wechat-official.connector.ts',
  'scripts/dev-control.ps1',
  'apps/web/src/app/dev/status/page.tsx',
];

function copyFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'invariants-'));
  for (const rel of REQUIRED) {
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(join(repoRoot, rel)));
  }
  return dir;
}

test('the repository satisfies the invariant checks', () => {
  assert.deepEqual(collectErrors(repoRoot), []);
});

test('a future verification timestamp fails', () => {
  const dir = copyFixture();
  try {
    const path = join(dir, 'project-status.json');
    const data = JSON.parse(readFileSync(path, 'utf8'));
    data.milestones[0].verification.lastRunAt = '2999-01-01T00:00:00.000Z';
    writeFileSync(path, JSON.stringify(data));
    const errors = collectErrors(dir);
    assert.ok(errors.some((error) => error.includes('lastRunAt') && error.includes('future')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a milestone status outside the enum fails', () => {
  const dir = copyFixture();
  try {
    const path = join(dir, 'project-status.json');
    const data = JSON.parse(readFileSync(path, 'utf8'));
    data.milestones[0].status = 'SHIPPED';
    writeFileSync(path, JSON.stringify(data));
    assert.ok(collectErrors(dir).some((error) => error.includes('status')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('enabling real providers in the example env fails', () => {
  const dir = copyFixture();
  try {
    const path = join(dir, '.env.example');
    writeFileSync(path, readFileSync(path, 'utf8').replace('ENABLE_REAL_PROVIDERS=false', 'ENABLE_REAL_PROVIDERS=true'));
    assert.ok(collectErrors(dir).some((error) => error.includes('ENABLE_REAL_PROVIDERS=false')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a WeChat mass-send endpoint fails', () => {
  const dir = copyFixture();
  try {
    const path = join(dir, 'packages/queue/src/connectors/batch3/wechat-official.connector.ts');
    writeFileSync(path, `${readFileSync(path, 'utf8')}\nconst url = 'https://api.weixin.qq.com/cgi-bin/freepublish/submit';\n`);
    assert.ok(collectErrors(dir).some((error) => error.includes('mass-send')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('taskkill in the dev control script fails', () => {
  const dir = copyFixture();
  try {
    const path = join(dir, 'scripts/dev-control.ps1');
    writeFileSync(path, `${readFileSync(path, 'utf8')}\ntaskkill /IM node.exe /F\n`);
    assert.ok(collectErrors(dir).some((error) => error.includes('taskkill')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rendering an API key on the status page fails', () => {
  const dir = copyFixture();
  try {
    const path = join(dir, 'apps/web/src/app/dev/status/page.tsx');
    writeFileSync(path, `${readFileSync(path, 'utf8')}\nconst key = process.env.DEEPSEEK_API_KEY;\n`);
    assert.ok(collectErrors(dir).some((error) => error.includes('secret environment')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
