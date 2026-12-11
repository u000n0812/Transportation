/** 로그/알림 기록용 PII 마스킹 유틸리티 */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '-';
  const d = phone.replace(/[^0-9]/g, '');
  if (d.length < 4) return '****';
  return `${d.slice(0, 3)}-****-${d.slice(-4)}`;
}

export function maskName(name: string | null | undefined): string {
  if (!name) return '-';
  if (name.length <= 1) return '*';
  if (name.length === 2) return name[0] + '*';
  return name[0] + '*'.repeat(name.length - 2) + name[name.length - 1];
}

/** 도로명 주소에서 구 단위까지만 남김 */
export function maskAddress(addr: string | null | undefined): string {
  if (!addr) return '-';
  const m = addr.match(/^(.*?(?:구|군))\s/);
  return m ? `${m[1]} ***` : '***';
}

const PHONE_RE = /01[016789][-\s]?\d{3,4}[-\s]?\d{4}/g;

/** 자유 텍스트에서 전화번호 패턴 제거 */
export function scrubText(text: string): string {
  return text.replace(PHONE_RE, (m) => maskPhone(m));
}

const SENSITIVE_KEYS = /phone|address|detail|entrance|password|token|secret|signature|recipient/i;

export function scrubObject(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[depth]';
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map((v) => scrubObject(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEYS.test(k) ? '[masked]' : scrubObject(v, depth + 1);
    }
    return out;
  }
  return value;
}
