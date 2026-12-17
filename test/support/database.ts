// Import before application modules. Each suite owns its SQLite database and files.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const previous = process.env.DB_DIR;
const directory = mkdtempSync(join(tmpdir(), 'tuner-test-'));
process.env.DB_DIR = directory;
const storage: typeof import('../../src/db') = require('../../src/db');
if (storage.DB_DIR !== directory) throw new Error('Load the isolated database before application imports');
export const { db, setSetting, DB_DIR } = storage;
beforeAll(async () => {
    await storage.initDb();
});
afterAll(() => {
    db.close();
    if (previous === undefined) delete process.env.DB_DIR;
    else process.env.DB_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
});
