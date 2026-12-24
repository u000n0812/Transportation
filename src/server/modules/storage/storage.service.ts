import { and, eq, inArray } from 'drizzle-orm';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DbOrTx } from '../../db/client';
import { files } from '../../db/schema';
import { randomToken } from '../../lib/crypto';
import { AppError } from '../../lib/errors';
import { env } from '../../config/env';

export type FilePurpose = (typeof files.$inferInsert)['purpose'];

/** 파일 저장소 추상화. MVP: local 디스크. 향후 S3-compatible adapter */
export interface StorageProvider {
  readonly name: string;
  put(key: string, data: Buffer, mime: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export class LocalStorageProvider implements StorageProvider {
  readonly name = 'local';
  constructor(private readonly root = path.join(process.cwd(), 'storage', 'uploads')) {}
  async put(key: string, data: Buffer): Promise<void> {
    const full = path.join(this.root, key);
    if (!full.startsWith(this.root)) throw new AppError('BAD_REQUEST', '잘못된 파일 경로');
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, data);
  }
  async get(key: string): Promise<Buffer> {
    const full = path.join(this.root, key);
    if (!full.startsWith(this.root)) throw new AppError('BAD_REQUEST', '잘못된 파일 경로');
    return readFile(full);
  }
}

export const storage: StorageProvider = new LocalStorageProvider();

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

export async function saveUpload(db: DbOrTx, args: { data: Buffer; mime: string; purpose: FilePurpose; shipmentId: string | null; uploadedBy: string | null }) {
  if (!ALLOWED_MIME.has(args.mime)) throw new AppError('VALIDATION_ERROR', '이미지(jpeg/png/webp)만 업로드할 수 있습니다.');
  if (args.data.length > MAX_UPLOAD_BYTES) throw new AppError('VALIDATION_ERROR', '파일은 5MB 이하만 업로드할 수 있습니다.');
  const ext = args.mime.split('/')[1];
  const key = `${args.purpose.toLowerCase()}/${new Date().toISOString().slice(0, 10)}/${randomToken(12)}.${ext}`;
  await storage.put(key, args.data, args.mime);
  const [f] = await db
    .insert(files)
    .values({ storageProvider: storage.name, storageKey: key, mime: args.mime, sizeBytes: args.data.length, purpose: args.purpose, shipmentId: args.shipmentId, uploadedBy: args.uploadedBy })
    .returning();
  return f!;
}

/** 실제 사진 대신 기록만 남기는 mock 사진 (개발/데모용) */
export async function createMockPhoto(db: DbOrTx, args: { purpose: FilePurpose; shipmentId: string | null; uploadedBy: string | null }) {
  // 증빙 사진이 실제로 없으면 완료·검수·클레임의 근거가 되지 않는다
  if (env().APP_ENV === 'production') throw new AppError('VALIDATION_ERROR', '운영 환경에서는 실제 사진을 첨부해야 합니다.');
  const [f] = await db
    .insert(files)
    .values({ storageProvider: 'mock', storageKey: `mock/${args.purpose.toLowerCase()}/${randomToken(8)}.jpg`, mime: 'image/jpeg', sizeBytes: 0, purpose: args.purpose, shipmentId: args.shipmentId, uploadedBy: args.uploadedBy, isMock: true })
    .returning();
  return f!;
}

/** 증빙으로 붙인 사진이 정말 이 배송 건의 사진인지 확인 (다른 건의 사진이나 임의 id 로 증빙을 대신하지 못하게) */
export async function assertShipmentPhotos(db: DbOrTx, ids: string[], shipmentId: string): Promise<void> {
  if (!ids.length) return;
  const owned = await db.select({ id: files.id }).from(files).where(and(inArray(files.id, ids), eq(files.shipmentId, shipmentId)));
  if (owned.length !== new Set(ids).size) throw new AppError('VALIDATION_ERROR', '첨부 사진이 이 배송 건의 파일이 아닙니다.');
}
