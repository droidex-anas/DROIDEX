/** Display-name sanitization and safe object extensions for pasted files. */

const path = require('node:path');
const { EXTENSION_BY_FILE_MIME } = require('./attachmentMime.cjs');

function sanitizeAttachmentName(name) {
  if (typeof name !== 'string') return null;
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .replace(/[^\p{L}\p{N}\p{M} .()_@-]+/gu, '-')
    .replace(/^\.+/, '')
    .trim();
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') return null;
  return capAttachmentName(cleaned);
}

const MAX_ATTACHMENT_NAME_CHARS = 120;
const MAX_ATTACHMENT_NAME_BYTES = 200;

function capAttachmentName(cleaned) {
  const dot = cleaned.lastIndexOf('.');
  let ext = dot > 0 ? cleaned.slice(dot) : '';
  let stem = ext ? cleaned.slice(0, dot) : cleaned;
  if (
    ext.length >= MAX_ATTACHMENT_NAME_CHARS ||
    Buffer.byteLength(ext, 'utf8') >= MAX_ATTACHMENT_NAME_BYTES
  ) {
    ext = '';
    stem = cleaned;
  }
  const maxChars = MAX_ATTACHMENT_NAME_CHARS - ext.length;
  const maxBytes = MAX_ATTACHMENT_NAME_BYTES - Buffer.byteLength(ext, 'utf8');
  let usedChars = 0;
  let usedBytes = 0;
  let end = 0;
  for (const char of stem) {
    const charBytes = Buffer.byteLength(char, 'utf8');
    if (usedChars + char.length > maxChars || usedBytes + charBytes > maxBytes) break;
    usedChars += char.length;
    usedBytes += charBytes;
    end += char.length;
  }
  const name = stem.slice(0, end) + ext;
  return name.length === 0 ? null : name;
}

function fileExtension(name, mime) {
  const mapped = EXTENSION_BY_FILE_MIME.get(mime);
  if (mapped) return mapped;
  if (name) {
    const ext = path.extname(name).slice(1).toLowerCase();
    if (/^[a-z0-9]{1,16}$/.test(ext)) return ext;
  }
  return 'bin';
}

module.exports = { fileExtension, sanitizeAttachmentName };
