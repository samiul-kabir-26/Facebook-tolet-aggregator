import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { Writable } from 'node:stream';
import pino from 'pino';
import pretty from 'pino-pretty';

fs.mkdirSync('data', { recursive: true });

const consoleLevel = process.env.LOG_LEVEL ?? 'info';

const consoleStream = process.stdout.isTTY
  ? pretty({ colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' })
  : process.stdout;

/** Info-level log records, re-emitted for the web UI's live log. */
export const logBus = new EventEmitter();
const busStream = new Writable({
  write(chunk: Buffer, _enc, cb) {
    try {
      logBus.emit('log', JSON.parse(chunk.toString()));
    } catch {
      /* ignore partial lines */
    }
    cb();
  },
});

export const logger = pino(
  { level: 'debug' },
  pino.multistream([
    { level: consoleLevel as pino.Level, stream: consoleStream },
    { level: 'info', stream: busStream },
    { level: 'debug', stream: pino.destination({ dest: 'data/run.log', append: true, mkdir: true, sync: true }) },
  ]),
);

export type Logger = typeof logger;
