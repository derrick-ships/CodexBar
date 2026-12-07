import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../app/src/lib/types';
import type { StorageLike } from '../app/src/lib/cache';
import { clearAccountScopedData, readIdentity, writeIdentity } from '../app/src/lib/cache';
import {
  ACCOUNT_EMAILS_KEY,
  parseEmailInput,
  readAccountEmails,
  setAccountEmail,
  validEmail,
} from '../app/src/lib/account-emails';
import { renderDashboardLayout } from '../app/src/ui/components/dashboard-layout';
import { renderProviderList } from '../app/src/ui/components/provider-card';
import type { DashboardLayout } from '../app/src/lib/dashboard-layout';

function memory(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

function snapshot(id: string, fields: Partial<Snapshot> = {}): Snapshot {
  return {
    provider_id: id, display_name: id, source: 'cloud', status: 'ok',
    measurement_kind: 'balance', currency: 'USD', remaining_usd: 10, limit_usd: 50,
    remaining_percent: 20, primary_label: null, reset_at: null, details_json: null,
    updated_at: '2026-12-01T12:00:00Z', last_success_at: '2026-12-01T12:00:00Z', ...fields,
  };
}

const emptyLayout: DashboardLayout = { providers: [], accounts: [], hidden: [], tags: {} };

describe('account email labels', () => {
  it('accepts a plausible address and refuses a malformed one', () => {
    expect(validEmail('work@example.com')).toBe(true);
    expect(validEmail('no-at-sign')).toBe(false);
    expect(validEmail('a@b c')).toBe(false);
    expect(validEmail('')).toBe(false);
    expect(parseEmailInput('  me@example.com  ')).toEqual({ email: 'me@example.com' });
    expect(parseEmailInput('   ')).toEqual({ email: null });
    expect(parseEmailInput('not-an-address')).toBeNull();
  });

  it('round-trips one account email through browser storage, then clears it', () => {
    const storage = memory();
    expect(readAccountEmails(storage, 'derrick')).toEqual({});
    expect(setAccountEmail(storage, 'derrick', 'openai:work', 'me@example.com')).toBe(true);
    expect(readAccountEmails(storage, 'derrick')).toEqual({ 'openai:work': 'me@example.com' });
    /* A reload reads the same value back. */
    expect(readAccountEmails(storage, 'derrick')['openai:work']).toBe('me@example.com');
    /* Clearing removes the entry, and the empty set drops the key entirely. */
    expect(setAccountEmail(storage, 'derrick', 'openai:work', null)).toBe(true);
    expect(readAccountEmails(storage, 'derrick')).toEqual({});
    expect(storage.map.has(ACCOUNT_EMAILS_KEY)).toBe(false);
  });

  it('never shows one signed-in user\'s email to another on colliding account ids', () => {
    const storage = memory();
    setAccountEmail(storage, 'derrick', 'codex:personal', 'derrick@example.com');
    /* The other user's own read of the same account id is empty. */
    expect(readAccountEmails(storage, 'someone-else')).toEqual({});
    /* And they cannot inherit it: saving for them starts from their own set. */
    setAccountEmail(storage, 'someone-else', 'codex:personal', 'other@example.com');
    expect(readAccountEmails(storage, 'derrick')).toEqual({});
    expect(readAccountEmails(storage, 'someone-else')).toEqual({ 'codex:personal': 'other@example.com' });
    /* No owner, no read and no write: signed-out and anonymous views show none. */
    expect(readAccountEmails(storage, null)).toEqual({});
    expect(setAccountEmail(storage, null, 'codex:personal', 'x@example.com')).toBe(false);
    expect(readAccountEmails(storage, 'someone-else')).toEqual({ 'codex:personal': 'other@example.com' });
  });

  it('drops the identity and emails on sign-out and ignores corrupt payloads', () => {
    const storage = memory();
    writeIdentity(storage, 'derrick');
    setAccountEmail(storage, 'derrick', 'openai', 'me@example.com');
    expect(readIdentity(storage)).toBe('derrick');
    clearAccountScopedData(storage);
    expect(readIdentity(storage)).toBeNull();
    expect(readAccountEmails(storage, 'derrick')).toEqual({});

    storage.setItem(ACCOUNT_EMAILS_KEY, '{not json');
    expect(readAccountEmails(storage, 'derrick')).toEqual({});
    storage.setItem(ACCOUNT_EMAILS_KEY, JSON.stringify({ owner: 'derrick', emails: { openai: 'nope', serper: 'ok@x.com' } }));
    expect(readAccountEmails(storage, 'derrick')).toEqual({ serper: 'ok@x.com' });
  });
});

describe('account email rendering', () => {
  it('renders an escaped email on the card and nothing when unset', () => {
    const rows = [snapshot('openai')];
    const shown = renderProviderList(rows, new Set(), false, emptyLayout, new Map(), null, {
      openai: '<b>me</b>@example.com',
    }).value;
    expect(shown).toContain('class="account-email" data-account-email');
    expect(shown).toContain('&lt;b&gt;me&lt;/b&gt;@example.com');
    expect(shown).not.toContain('<b>me</b>');
    /* An unset account carries no email element at all — no default data. */
    expect(renderProviderList(rows, new Set(), false, emptyLayout).value).not.toContain('data-account-email');
  });

  it('shows an escaped saved email beside its account in the layout editor', () => {
    const rows = [snapshot('openai:work', { display_name: 'OpenAI · Work' }), snapshot('openai')];
    const html = renderDashboardLayout(rows, emptyLayout, { 'openai:work': 'a"b@example.com' }).value;
    const field = html.slice(html.indexOf('data-account-id="openai:work" class="layout-tag-form"'));
    expect(field).toContain('type="email" name="email"');
    expect(field).toContain('value="a&quot;b@example.com"');
    /* The other account's field starts blank rather than borrowing a sibling's. */
    const base = html.slice(html.lastIndexOf('<form data-form="layout-email" data-account-id="openai"'));
    expect(base).toContain('value=""');
  });
});
