import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { strict as assert } from 'node:assert';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { REAL_PUBLICATION_NOT_WIRED } from '../src/publication-mode';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

test('the shared publication path does not mass-send or invent a WeChat URL', () => {
  const publication = readFileSync(join(packageRoot, 'src/publication.ts'), 'utf8');
  const connector = readFileSync(join(packageRoot, 'src/connectors/batch3/wechat-official.connector.ts'), 'utf8');
  assert.match(publication, new RegExp(REAL_PUBLICATION_NOT_WIRED));
  assert.equal(publication.includes('weixin.qq.com'), false);
  assert.match(connector, /cgi-bin\/draft\/add/);
  assert.equal(connector.includes('cgi-bin/freepublish'), false);
  assert.equal(connector.includes('cgi-bin/message/mass'), false);
});
