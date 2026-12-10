/** MIME/extension mapping shared by object naming and manifest recovery. */

const EXTENSION_BY_IMAGE_MIME = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
]);

const EXTENSION_BY_FILE_MIME = new Map([
  ['application/pdf', 'pdf'],
  ['application/xml', 'xml'],
  ['text/xml', 'xml'],
  ['application/json', 'json'],
  ['text/plain', 'txt'],
  ['text/csv', 'csv'],
  ['application/zip', 'zip'],
  ['audio/mpeg', 'mp3'],
  ['video/mp4', 'mp4'],
]);

function mimeForExtension(ext) {
  for (const [mime, candidate] of EXTENSION_BY_IMAGE_MIME) if (candidate === ext) return mime;
  for (const [mime, candidate] of EXTENSION_BY_FILE_MIME) if (candidate === ext) return mime;
  return 'application/octet-stream';
}

module.exports = {
  EXTENSION_BY_FILE_MIME,
  EXTENSION_BY_IMAGE_MIME,
  mimeForExtension,
};
