import { PII_DATA_TYPE } from 'capi-param-builder-nodejs';
import { isPublicIp } from './capi.helpers';
import { normalizePhoneToE164 } from '../utils/phone-normalizer';

const HASHED_PII_KEYS: Record<string, string> = {
  ph: PII_DATA_TYPE.PHONE,
  em: PII_DATA_TYPE.EMAIL,
  fn: PII_DATA_TYPE.FIRST_NAME,
  ln: PII_DATA_TYPE.LAST_NAME,
  ct: PII_DATA_TYPE.CITY,
  st: PII_DATA_TYPE.STATE,
  zp: PII_DATA_TYPE.ZIP_CODE,
  country: PII_DATA_TYPE.COUNTRY,
  ge: PII_DATA_TYPE.GENDER,
  db: PII_DATA_TYPE.DATE_OF_BIRTH,
  external_id: PII_DATA_TYPE.EXTERNAL_ID,
};

const PLAIN_USER_KEYS = new Set([
  'client_ip_address',
  'client_user_agent',
  'fbp',
  'fbc',
  'ctwa_clid',
  'whatsapp_business_account_id',
  'anon_id',
  'fb_login_id',
  'lead_id',
  'subscription_id',
  'madid',
  'page_id',
  'page_scoped_user_id',
  'ig_account_id',
  'ig_sess_id',
]);

const SYNTHETIC_EXTERNAL_ID_PREFIXES = ['pv_', 'temp_', 'synthetic_'];

/**
 * Kontrak kanonis tunggal sanitasi `user_data` Meta CAPI untuk override admin/modal.
 * Menjamin seluruh field PII wajib berupa array SHA-256 hex, menolak IP privat,
 * memvalidasi WABA tenant, dan membuang key tidak dikenal (drop per-field).
 */
export function sanitizeCustomUserData(
  input: unknown,
  builder: { getNormalizedAndHashedPII: (value: string, type: any) => string | null | undefined },
  opts: { tenantWabaId?: string } = {}
): { userData: Record<string, any>; dropped: string[] } {
  const userData: Record<string, any> = {};
  const dropped: string[] = [];

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { userData, dropped };
  }

  for (const [key, rawVal] of Object.entries(input as Record<string, unknown>)) {
    if (rawVal === undefined) {
      continue;
    }

    if (typeof rawVal !== 'string') {
      dropped.push(key);
      continue;
    }

    const trimmed = rawVal.trim();
    if (!trimmed) {
      dropped.push(key);
      continue;
    }

    if (PLAIN_USER_KEYS.has(key)) {
      if (key === 'client_ip_address') {
        if (!isPublicIp(trimmed)) {
          dropped.push(key);
          continue;
        }
        userData[key] = trimmed;
        continue;
      }

      if (key === 'client_user_agent') {
        userData[key] = trimmed.slice(0, 500);
        continue;
      }

      if (key === 'whatsapp_business_account_id') {
        if (!opts.tenantWabaId || trimmed !== opts.tenantWabaId) {
          dropped.push(key);
          continue;
        }
        userData[key] = trimmed;
        continue;
      }

      userData[key] = trimmed;
      continue;
    }

    const piiType = HASHED_PII_KEYS[key];
    if (piiType) {
      const shaMatch = trimmed.match(/^sha256\((.*)\)$/i);
      const candidate = shaMatch ? shaMatch[1].trim() : trimmed;
      if (!candidate) {
        dropped.push(key);
        continue;
      }

      if (/^[a-f0-9]{64}$/i.test(candidate)) {
        userData[key] = [candidate.toLowerCase()];
        continue;
      }

      if (key === 'external_id') {
        const lowerCandidate = candidate.toLowerCase();
        if (SYNTHETIC_EXTERNAL_ID_PREFIXES.some((prefix) => lowerCandidate.startsWith(prefix))) {
          dropped.push(key);
          continue;
        }
      }

      const normalizedValue = key === 'ph' ? normalizePhoneToE164(candidate) : candidate;
      if (!normalizedValue) {
        dropped.push(key);
        continue;
      }

      const hashed = builder.getNormalizedAndHashedPII(normalizedValue, piiType);
      if (typeof hashed === 'string' && hashed.length > 0) {
        userData[key] = [hashed];
      } else {
        dropped.push(key);
      }
      continue;
    }

    console.warn('[CAPI USER_DATA] dropped unknown key', key);
    dropped.push(key);
  }

  return { userData, dropped };
}
