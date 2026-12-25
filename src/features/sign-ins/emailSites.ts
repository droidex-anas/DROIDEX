// Whoever reads someone's email can reset their passwords elsewhere, so these
// sites say so before they are imported.
const EMAIL_SITES = new Set([
  'aol.com',
  'fastmail.com',
  'gmx.com',
  'gmx.net',
  'google.com',
  'hey.com',
  'icloud.com',
  'live.com',
  'mail.com',
  'mail.ru',
  'microsoftonline.com',
  'naver.com',
  'office.com',
  'outlook.com',
  'proton.me',
  'qq.com',
  'web.de',
  'yahoo.com',
  'yandex.com',
  'yandex.ru',
  'zoho.com',
]);

/** Whether a site is one people read their email on, or part of one. */
export function isEmailSite(site: string): boolean {
  const labels = site.split('.');
  return labels.some((_, index) => EMAIL_SITES.has(labels.slice(index).join('.')));
}
