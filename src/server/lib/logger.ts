import { scrubObject, scrubText } from './mask';

type Level = 'debug' | 'info' | 'warn' | 'error';

/**
 * 애플리케이션 로거. 모든 메시지/메타데이터는 PII 마스킹 후 출력한다.
 * 고객 전화번호·상세주소를 일반 로그에 남기지 않는다.
 */
function log(level: Level, msg: string, meta?: Record<string, unknown>) {
  if (process.env.APP_ENV === 'test' && level !== 'error') return;
  const line = JSON.stringify({ level, time: new Date().toISOString(), msg: scrubText(msg), ...(meta ? { meta: scrubObject(meta) } : {}) });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (m: string, meta?: Record<string, unknown>) => log('debug', m, meta),
  info: (m: string, meta?: Record<string, unknown>) => log('info', m, meta),
  warn: (m: string, meta?: Record<string, unknown>) => log('warn', m, meta),
  error: (m: string, meta?: Record<string, unknown>) => log('error', m, meta),
};
