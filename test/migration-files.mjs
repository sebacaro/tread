import { fileURLToPath } from 'node:url';
import { loadTs } from './load-ts.mjs';

const { migrationFiles } = loadTs('../scripts/migrate.ts');

// DDL fixtures need phase 1; the runner test covers validation and concurrent builds.
export function ddlMigrationFiles(directory) {
  return migrationFiles(fileURLToPath(directory)).filter(file => !file.includes('/') || /\/01_/.test(file));
}
