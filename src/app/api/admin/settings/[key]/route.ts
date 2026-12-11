import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { getSetting, setSetting } from '@/server/modules/settings/settings.service';
import { SETTING_KEYS, type SettingKey, type SettingsShape } from '@/server/config/defaults';
import { audit } from '@/server/modules/audit/audit.service';
import { getDb } from '@/server/db/client';
import { AppError } from '@/server/lib/errors';

const Body = z.object({ value: z.unknown() });
export const PUT = apiRoute<z.infer<typeof Body>, undefined, { key: string }>({ permission: 'settings.manage', body: Body }, async ({ actor, body, params }) => {
  if (!SETTING_KEYS.includes(params.key as SettingKey)) throw new AppError('NOT_FOUND', '알 수 없는 설정입니다.');
  const key = params.key as SettingKey;
  const current = await getSetting(key);
  // 구조 검증: 기존 값과 같은 형태(키/타입)여야 한다
  if (typeof body.value !== typeof current || Array.isArray(body.value) !== Array.isArray(current)) throw new AppError('VALIDATION_ERROR', '설정 값의 형식이 올바르지 않습니다.');
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    for (const [k, v] of Object.entries(current as Record<string, unknown>)) {
      const nv = (body.value as Record<string, unknown>)[k];
      if (nv === undefined || typeof nv !== typeof v) throw new AppError('VALIDATION_ERROR', `설정 항목 '${k}' 의 형식이 올바르지 않습니다.`);
    }
  }
  await setSetting(key, body.value as SettingsShape[typeof key], actor.userId);
  await audit(getDb(), actor, 'settings.update', 'system_setting', key);
  return { key, value: await getSetting(key) };
});
