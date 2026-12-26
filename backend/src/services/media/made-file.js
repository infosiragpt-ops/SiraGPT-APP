'use strict';

/** The files that the app makes for a person: where they are kept and their address. */

const fs = require('fs/promises');
const path = require('path');
const prisma = require('../../config/database');

const FOLDER = path.join(__dirname, '../../../uploads/images');

function publicUploadUrl(pathname) {
  const relative = String(pathname || '').startsWith('/')
    ? String(pathname || '')
    : `/${String(pathname || '')}`;
  const publicBase = String(
    process.env.PUBLIC_MEDIA_BASE_URL ||
    process.env.NEXT_PUBLIC_IMAGE_URL ||
    '',
  ).trim().replace(/\/+$/, '');
  return publicBase ? `${publicBase}${relative}` : relative;
}

/** A file made here, of the person. `called` is what it says in their library. */
async function saveMadeFile({ type, mimeType, buffer, width, height }, { userId, name, called }) {
  await fs.mkdir(FOLDER, { recursive: true });
  const filename = `generated-${Date.now()}-${Math.random().toString(36).slice(2, 11)}.${type}`;
  const filepath = path.join(FOLDER, filename);
  await fs.writeFile(filepath, buffer);
  const { id: fileId } = await prisma.file.create({
    data: { userId, filename, path: filepath, mimeType, size: buffer.length, originalName: called.substring(0, 100) },
  });
  return { url: publicUploadUrl(`/uploads/images/${filename}`), fileId, name, mimeType, size: buffer.length, width, height };
}

module.exports = { publicUploadUrl, saveMadeFile };
