import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DbOrTx } from '../../db/client';
import { files } from '../../db/schema';
import { randomToken } from '../../lib/crypto';
import { AppError } from '../../lib/errors';

export type FilePurpose = (typeof files.$inferInsert)['purpose'];

/** 파일 저장소 추상화. MVP: local 디스크. 향후 S3-compatible adapter */
export interface StorageProvider {
  readonly name: string;
  put(key: string, data: Buffer, mime: string): Promise<void>;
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
  const [f] = await db
    .insert(files)
    .values({ storageProvider: 'mock', storageKey: `mock/${args.purpose.toLowerCase()}/${randomToken(8)}.jpg`, mime: 'image/jpeg', sizeBytes: 0, purpose: args.purpose, shipmentId: args.shipmentId, uploadedBy: args.uploadedBy, isMock: true })
    .returning();
  return f!;
}
