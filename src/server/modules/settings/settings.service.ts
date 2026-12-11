import { eq } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../../db/client';
import { systemSettings } from '../../db/schema';
import { DEFAULT_SETTINGS, type SettingKey, type SettingsShape, SETTING_DESCRIPTIONS } from '../../config/defaults';

/**
 * 설정 조회: DB(system_settings) 값이 있으면 기본값 위에 얕은 병합한다.
 * 객체가 아닌 값(배열 등)은 DB 값으로 대체한다.
 */
export async function getSetting<K extends SettingKey>(key: K, db: DbOrTx = getDb()): Promise<SettingsShape[K]> {
  const def = DEFAULT_SETTINGS[key] as unknown as SettingsShape[K];
  const [row] = await db.select().from(systemSettings).where(eq(systemSettings.key, key)).limit(1);
  if (!row) return structuredClone(def);
  const v = row.value as SettingsShape[K];
  if (Array.isArray(def) || typeof def !== 'object' || def === null) return v;
  return { ...(def as object), ...(v as object) } as SettingsShape[K];
}

export async function setSetting<K extends SettingKey>(key: K, value: SettingsShape[K], userId: string | null, db: DbOrTx = getDb()): Promise<void> {
  await db
    .insert(systemSettings)
    .values({ key, value, description: SETTING_DESCRIPTIONS[key], isSample: true, updatedBy: userId })
    .onConflictDoUpdate({ target: systemSettings.key, set: { value, updatedAt: new Date(), updatedBy: userId } });
}

export async function getAllSettings(db: DbOrTx = getDb()): Promise<SettingsShape> {
  const keys = Object.keys(DEFAULT_SETTINGS) as SettingKey[];
  const out = {} as Record<SettingKey, unknown>;
  for (const k of keys) out[k] = await getSetting(k, db);
  return out as SettingsShape;
}
