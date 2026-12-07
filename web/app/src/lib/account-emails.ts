import type { StorageLike } from './cache';

/**
 * Per-account email labels the user types themselves.
 *
 * The server never emits an account email, so this is the only source: never
 * inferred from a provider reading or from the signed-in GitHub identity. It
 * stays in this browser, under its own key, tagged with the signed-in app user
 * that entered it, so a second identity on the same browser reads none of the
 * first one's addresses even when both use the same provider account ids.
 */
export const ACCOUNT_EMAILS_KEY = 'usagebox.account-emails.v1';

const MAX_EMAIL = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/;

export type AccountEmails = Record<string, string>;

interface StoredEmails {
  owner: string;
  emails: AccountEmails;
}

/** A plausible address: one `@`, non-empty sides, no whitespace, bounded length. */
export function validEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_EMAIL && EMAIL_SHAPE.test(value);
}

/**
 * Read the address the user typed. A blank field means "clear it"; a malformed
 * one is refused rather than stored, so `null` reports the invalid case.
 */
export function parseEmailInput(value: string): { email: string | null } | null {
  const trimmed = value.trim();
  if (!trimmed) return { email: null };
  return validEmail(trimmed) ? { email: trimmed } : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The emails saved by `owner`, or none at all when nobody is signed in and
 * when the stored blob belongs to another identity. A missing, corrupt or
 * legacy blob reads as empty; it never throws.
 */
export function readAccountEmails(storage: StorageLike | null, owner: string | null): AccountEmails {
  if (!storage || !owner) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(storage.getItem(ACCOUNT_EMAILS_KEY) ?? 'null');
  } catch {
    return {};
  }
  if (!record(parsed) || parsed.owner !== owner || !record(parsed.emails)) return {};
  const emails: AccountEmails = {};
  for (const [accountId, value] of Object.entries(parsed.emails)) {
    if (accountId && validEmail(value)) emails[accountId] = value;
  }
  return emails;
}

/**
 * Save or clear one account's email for `owner`. Another identity's stored
 * blob is never merged into: writing starts from that owner's own set only.
 * Returns false when there is no owner, no account id, or storage refused.
 */
export function setAccountEmail(
  storage: StorageLike | null,
  owner: string | null,
  accountId: string,
  email: string | null,
): boolean {
  if (!storage || !owner || !accountId) return false;
  const next = { ...readAccountEmails(storage, owner) };
  if (email === null) delete next[accountId];
  else next[accountId] = email;
  const stored: StoredEmails = { owner, emails: next };
  try {
    if (Object.keys(next).length === 0) storage.removeItem(ACCOUNT_EMAILS_KEY);
    else storage.setItem(ACCOUNT_EMAILS_KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}
