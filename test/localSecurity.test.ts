import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer, normalizePath } from 'vite';
import { removeLegacyKeyCache } from '../src/lib/crypto.ts';

test('development static serving denies runtime data and preserves Vite secret exclusions', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'kestrel-vite-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(root, 'custom [local].db');
  const secretPaths = [
    'data/kestrel.sqlite',
    'data/kestrel.sqlite-wal',
    'uploads/account/media',
    'custom [local].db',
    'custom [local].db-wal',
    'custom [local].db-shm',
    'custom [local].db-journal',
    '.env.local',
    'server.pem',
  ];
  let vite: Awaited<ReturnType<typeof createServer>> | undefined;
  try {
    for (const file of [...secretPaths, 'asset.txt']) {
      const destination = path.join(root, file);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, file === 'asset.txt' ? 'public fixture' : 'private fixture');
    }
    vite = await createServer({
      root,
      configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true },
      logLevel: 'silent',
    });
    await vite.listen(0);
    assert.ok(vite.httpServer);
    const { port } = vite.httpServer.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;
    const encodePath = (value: string) =>
      value
        .split('/')
        .map(encodeURIComponent)
        .join('/')
        .replace(/^([A-Z])%3A/i, '$1:');
    const allowed = await fetch(`${origin}/asset.txt`);
    assert.equal(allowed.status, 200);
    assert.equal(await allowed.text(), 'public fixture');
    for (const file of secretPaths) {
      const absolute = normalizePath(path.join(root, file));
      for (const route of [`/${encodePath(file)}`, `/@fs/${encodePath(absolute)}`]) {
        const response = await fetch(`${origin}${route}`);
        assert.equal(response.status, 403, route);
        assert.doesNotMatch(await response.text(), /private fixture/);
      }
    }
  } finally {
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    try {
      await vite?.close();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

test('vault migration deletes the legacy database and surfaces blocked or failed deletion', async () => {
  for (const outcome of ['success', 'blocked', 'error'] as const) {
    const error = new DOMException('Storage unavailable', 'UnknownError');
    const request = { onsuccess: () => {}, onblocked: () => {}, onerror: () => {}, error };
    const names: string[] = [];
    const removal = removeLegacyKeyCache({
      deleteDatabase(name: string) {
        names.push(name);
        return request;
      },
    });
    request[`on${outcome}`]();
    if (outcome === 'success') await removal;
    else await assert.rejects(removal, outcome === 'blocked' ? /Close older Kestrel tabs/ : error);
    assert.deepEqual(names, ['kestrel_e2ee_keystore']);
  }
});
