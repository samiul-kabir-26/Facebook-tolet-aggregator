import fs from 'node:fs';
import path from 'node:path';

export class RunInProgressError extends Error {
  constructor(pid: number) {
    super(`Another scrape run is already in progress (pid ${pid}). Wait for it to finish.`);
  }
}

const STALE_MS = 6 * 3600_000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Exclusive file lock so a UI scrape and the nightly cron run can never open
 * the same Chromium profile / DB at once. A lock left by a dead process (or
 * older than 6h) is taken over. Returns the release function.
 */
export function acquireRunLock(lockFile = path.resolve('data/scrape.lock')): () => void {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
      fs.closeSync(fd);
      return () => {
        try {
          const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { pid?: number };
          if (cur.pid === process.pid) fs.unlinkSync(lockFile);
        } catch {
          /* already gone */
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let pid = 0;
      let startedAt = 0;
      try {
        const cur = JSON.parse(fs.readFileSync(lockFile, 'utf8')) as { pid?: number; startedAt?: number };
        pid = cur.pid ?? 0;
        startedAt = cur.startedAt ?? 0;
      } catch {
        /* unreadable lock: treat as stale */
      }
      const stale = !pid || !pidAlive(pid) || Date.now() - startedAt > STALE_MS;
      if (!stale) throw new RunInProgressError(pid);
      fs.unlinkSync(lockFile);
    }
  }
  throw new RunInProgressError(0);
}
