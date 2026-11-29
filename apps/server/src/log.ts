export interface Logger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
type Level = (typeof LEVELS)[number];

export function createLogger(level: string = 'info', sink: (line: string) => void = (l) => console.log(l)): Logger {
  const min = Math.max(0, LEVELS.indexOf(level as Level));
  const at = (l: Level) => (msg: string) => {
    if (LEVELS.indexOf(l) >= min) sink(`${new Date().toISOString()} ${l.toUpperCase().padEnd(5)} ${msg}`);
  };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
