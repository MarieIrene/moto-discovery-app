/**
 * RUN EVERYTHING LOCALLY WITH ONE COMMAND — no PostgreSQL install, no Docker,
 * no database password needed.
 *
 *   npm run local
 *
 * What it does:
 *   1. starts a private PostgreSQL that lives inside this project
 *      (folder `.local-db/`, port 5433 — it does not touch any other PostgreSQL)
 *   2. creates the databases and applies the migrations (creates the tables)
 *   3. loads the demo data the FIRST time (accounts, drivers, ...)
 *   4. makes the demo drivers' GPS positions fresh, so discovery finds them
 *   5. starts the API with auto-reload on http://localhost:4000
 *
 * Press Ctrl+C to stop the API and the database. Your data is kept in
 * `.local-db/` for next time (delete that folder to start from scratch).
 *
 *   npm run local -- --db-only   → only start the database (for `npm test`,
 *                                  `npm run db:studio`, ...)
 */
import 'dotenv/config';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { PrismaClient } from '@prisma/client';

const PORT = 5433;
const USER = 'moto';
const PASSWORD = 'moto';
const DB = 'moto_discovery';
const TEST_DB = 'moto_discovery_test';
const DATA_DIR = path.resolve(__dirname, '..', '.local-db', 'data');
const url = (db: string) => `postgresql://${USER}:${PASSWORD}@localhost:${PORT}/${db}?schema=public`;

const dbOnly = process.argv.includes('--db-only');
let pg: EmbeddedPostgres | undefined;

/* eslint-disable no-console */
const step = (msg: string) => console.log(`\n▶ ${msg}`);

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

/** A tool installed in this project (faster than npx). */
const BIN = (name: string) => path.join('node_modules', '.bin', name);

/** Run a command and stop everything if it fails. */
function run(cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true, env });
  if (r.status !== 0) throw new Error(`"${cmd} ${args.join(' ')}" failed`);
}

/** pg_ctl of the PostgreSQL that embedded-postgres downloaded for this computer. */
const PG_CTL = path.resolve(
  __dirname,
  '..',
  'node_modules',
  '@embedded-postgres',
  `${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`,
  'native',
  'bin',
  process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl',
);

async function main() {
  const apiPort = Number(process.env.PORT ?? 4000);
  if (!dbOnly && !(await portIsFree(apiPort))) {
    console.error(`❌ Port ${apiPort} is already in use: the API is probably still running from before.`);
    console.error('   Close the other terminal that runs it, or free the port with this PowerShell command:');
    console.error(`   Stop-Process -Id (Get-NetTCPConnection -LocalPort ${apiPort} -State Listen).OwningProcess`);
    process.exit(1);
  }

  if (!(await portIsFree(PORT))) {
    // Usually OUR database, left running when a terminal was closed without Ctrl+C.
    if (fs.existsSync(path.join(DATA_DIR, 'postmaster.pid')) && fs.existsSync(PG_CTL)) {
      step('Stopping the database left running by a previous session...');
      spawnSync(PG_CTL, ['stop', '-D', DATA_DIR, '-m', 'fast'], { stdio: 'inherit' });
    }
    if (!(await portIsFree(PORT))) {
      console.error(`❌ Port ${PORT} is already in use by another program. Close it and try again.`);
      process.exit(1);
    }
  }

  pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: USER,
    password: PASSWORD,
    port: PORT,
    persistent: true, // keep the data between runs
    onLog: () => undefined, // PostgreSQL is chatty; only show errors
    onError: (e) => console.error(String(e)),
  });

  const firstRun = !fs.existsSync(path.join(DATA_DIR, 'PG_VERSION'));
  if (firstRun) {
    step('First run: creating the local database (takes a few seconds)...');
    await pg.initialise();
  }

  step(`Starting PostgreSQL on port ${PORT}...`);
  await pg.start();

  const db = pg;
  let stopping = false;
  let server: ChildProcess | undefined;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n⏹  Stopping...');
    server?.kill();
    try {
      await db.stop();
    } catch {
      /* already stopped by Ctrl+C */
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());

  for (const name of [DB, TEST_DB]) {
    try {
      await pg.createDatabase(name);
    } catch {
      /* already exists */
    }
  }

  // Child processes use the local database, whatever .env says.
  const env = { ...process.env, DATABASE_URL: url(DB), TEST_DATABASE_URL: url(TEST_DB) };

  step('Applying migrations (creating/updating tables)...');
  run(BIN('prisma'), ['migrate', 'deploy'], env);
  if (dbOnly) run(BIN('prisma'), ['migrate', 'deploy'], { ...env, DATABASE_URL: url(TEST_DB) }); // for `npm test`

  const prisma = new PrismaClient({ datasourceUrl: url(DB) });
  try {
    if ((await prisma.user.count()) === 0) {
      step('Loading demo data...');
      run(BIN('prisma'), ['db', 'seed'], env);
    }

    // Same as `npm run demo:locations`: seeded GPS goes stale after 5 minutes.
    // (Olivier stays stale on purpose, to demonstrate the stale-location rule.)
    step("Refreshing demo drivers' GPS so they show up in discovery...");
    await prisma.driver.updateMany({
      where: { isOnline: true, locationSharingEnabled: true, user: { fullName: { not: 'Olivier Ndayisaba' } } },
      data: { lastLocationAt: new Date() },
    });
  } finally {
    await prisma.$disconnect();
  }

  if (dbOnly) {
    console.log(`\n✅ Database running at ${url(DB)}`);
    console.log(`   Test database:   ${url(TEST_DB)}  (npm test uses it automatically)`);
    console.log('   Press Ctrl+C to stop it.');
    setInterval(() => undefined, 1 << 30); // stay alive
    return;
  }

  step('Starting the API...');
  server = spawn(BIN('tsx'), ['watch', 'src/server.ts'], { stdio: 'inherit', shell: true, env });
  server.on('exit', () => void stop());
}

main().catch(async (err) => {
  console.error('\n❌', err instanceof Error ? err.message : err);
  try {
    await pg?.stop(); // never leave the database running after a failure
  } catch {
    /* not started */
  }
  process.exit(1);
});
