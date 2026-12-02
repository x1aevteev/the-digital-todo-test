import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Express } from 'express';

export function configureDemoAuth(app: Express) {
  const file = process.env.TODO_DEMO_AUTH_FILE;
  if (!file) return;

  const digest = readFileSync(file, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid demo authentication file.');
  const expected = Buffer.from(digest, 'hex');

  app.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const encoded = /^Basic ([a-z0-9+/]+={0,2})$/i.exec(req.get('Authorization') ?? '')?.[1];
    if (encoded) {
      const actual = createHash('sha256').update(Buffer.from(encoded, 'base64')).digest();
      if (timingSafeEqual(actual, expected)) { next(); return; }
    }
    res.set('WWW-Authenticate', 'Basic realm="Taskboard demo", charset="UTF-8"');
    res.status(401).send('Authentication required.');
  });
}
