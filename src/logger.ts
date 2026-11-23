import fs from 'node:fs';
import pino from 'pino';
import pretty from 'pino-pretty';

fs.mkdirSync('data', { recursive: true });

const consoleLevel = process.env.LOG_LEVEL ?? 'info';

const consoleStream = process.stdout.isTTY
  ? pretty({ colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' })
  : process.stdout;

export const logger = pino(
  { level: 'debug' },
  pino.multistream([
    { level: consoleLevel as pino.Level, stream: consoleStream },
    { level: 'debug', stream: pino.destination({ dest: 'data/run.log', append: true, mkdir: true, sync: true }) },
  ]),
);

export type Logger = typeof logger;
