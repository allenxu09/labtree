import type { Observation } from '../lib/observation';

type LogEntry = {
  id: string; node?: string | null; task?: string; time: number;
  level: string; kind: string; message: string;
};

// Only the selected message is eligible. Request bodies and raw event payloads stay out of chat.
export function logObservation(row: LogEntry): Observation | undefined {
  if (!row.node) return;
  const hidden = '[敏感信息已隐藏]';
  const secret = /api[_-]?key|access[_-]?key|auth(?:orization)?\b|bearer\b|password|passwd|secret|token|cookie|credentials?|session[_-]?id|密钥|密码|令牌|口令|凭据|(?:sk-|gh[pousr]_|AKIA|eyJ)[\w-]{10,}/i;
  const text = row.message
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, hidden)
    .split(/\r?\n/).map(line => secret.test(line) ? hidden : line)
    .join('\n')
    .replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, '[链接已隐藏]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[邮箱已隐藏]')
    .replace(/\/(?:Users|home)\/[^/\s]+/g, '~').trim();
  if (!text) return;
  const snippet = text.length > 600 ? text.slice(0,600) + '…（片段已截断）' : text;
  return {
    kind:'log', node:row.node, title:'日志 · ' + row.id,
    summary:[new Date(row.time*1000).toISOString(), row.level, row.kind].join(' · '),
    facts:[snippet], refs:[...new Set(row.task ? [row.id,row.task] : [row.id])],
    observedAt:new Date().toISOString(),
  };
}
