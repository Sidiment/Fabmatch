import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openCollection } from '../lib/jsonStore.js';

export function publicUpload(upload) {
  return { id: upload.id, url: `/api/media/${upload.id}`, mimeType: upload.mimeType, purpose: upload.purpose };
}

export async function createUploadRepository({ dataDir }) {
  const mediaDir = path.join(dataDir, 'media');
  await mkdir(mediaDir, { recursive: true });
  const uploads = await openCollection(dataDir, 'uploads');
  const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  return Object.freeze({
    findById: (id) => uploads.find((upload) => upload.id === id),
    filePath: (upload) => path.join(mediaDir, upload.fileName),
    readImage: async (upload) => ({
      mimeType: upload.mimeType,
      base64: (await readFile(path.join(mediaDir, upload.fileName))).toString('base64'),
    }),
    async create({ buffer, mimeType, purpose, workroomId, createdBy }) {
      const extension = extensions[mimeType];
      if (!extension) throw new TypeError('Unsupported image type.');
      const id = `UP-${randomBytes(12).toString('hex')}`;
      const fileName = `${id}.${extension}`;
      const file = path.join(mediaDir, fileName);
      await writeFile(file, buffer, { flag: 'wx', mode: 0o600 });
      try {
        return await uploads.insert({ id, fileName, mimeType, purpose, workroomId, createdBy, size: buffer.length, createdAt: new Date().toISOString() });
      } catch (error) {
        await rm(file, { force: true }).catch(() => {});
        throw error;
      }
    },
    flush: uploads.flush,
  });
}
