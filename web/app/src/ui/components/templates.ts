import { renderMacCode, renderMacInstructions, renderWorkerUrl } from './mac-pairing';
import { renderCopyStatus } from './copy-feedback';
import { attr, html, type Html } from '../../lib/html';
import { icons } from '../../lib/icons';
import { accountIdSlug, brandFor, providerMark, type ProviderKey } from '../../lib/providers';
import { renderSheetFrame, renderSheetLink, renderSheetRow } from './sheet';

export type TemplateId =
  | 'codex'
  | 'claude'
  | 'grok'
  | 'antigravity'
  | 'gemini'
  | 'openai'
  | 'claudeplatform'
  | 'refuseless'
  | 'openrouter'
  | 'deepseek'
  | 'tavily'
  | 'exa'
  | 'apify'
  | 'scrapecreators'
  | 'serper'
  | 'brightdata'
  | 'typesafe'
  | 'higgsfield'
  | 'higgsfieldplan'
  | 'raycast'
  | 'elevenlabs'
  | 'fishaudio'
  | 'kieai'
  | 'scaledown'
  | 'commandcode'
  | 'opencode'
  | 'opendesign'
  | 'custom';

export type TemplateGroup = 'plan' | 'api';

/**
 * `gemini` is a hybrid: a Plan row that saves through the API key path.
 * `manual_credits` is the Higgsfield subscription plan: no credential, no
 * request, only the balance the user types in.
 */
export type TemplateKind = 'api_key' | 'openai_budget' | 'custom_endpoint' | 'mac_plan' | 'gemini_key' | 'manual_credits';

export interface ProviderTemplate {
  id: TemplateId;
  key: ProviderKey;
  title: string;
  group: TemplateGroup;
  kind: TemplateKind;
  providerId: string;
  defaults: Record<string, string>;
  /** True when the provider can also arrive by Mac sync, not just a key. */
  sync?: boolean;
  /** The secret field's label when it is not a plain "API Key". */
  keyLabel?: string;
  /** Inline note under the key field (what to paste and from where). */
  keyHint?: string;
  /** Words the search filter also matches beyond the title. */
  aliases?: string[];
}

export const TEMPLATES: ProviderTemplate[] = [
  {
    id: 'codex',
    key: 'codex',
    title: 'ChatGPT Plan',
    group: 'plan',
    kind: 'mac_plan',
    providerId: 'codex',
    defaults: {},
    sync: true,
    aliases: ['openai', 'chatgpt', 'codex'],
  },
  {
    id: 'claude',
    key: 'claude',
    title: 'Claude Plan',
    group: 'plan',
    kind: 'mac_plan',
    providerId: 'claude',
    defaults: {},
    sync: true,
    aliases: ['anthropic', 'claude'],
  },
  {
    id: 'grok',
    key: 'grok',
    title: 'Grok Plan',
    group: 'plan',
    kind: 'mac_plan',
    providerId: 'grok',
    defaults: {},
    sync: true,
    aliases: ['xai', 'x.ai'],
  },
  {
    id: 'antigravity',
    key: 'antigravity',
    title: 'Antigravity',
    group: 'plan',
    kind: 'mac_plan',
    providerId: 'antigravity',
    defaults: {},
    sync: true,
    aliases: ['google', 'devin'],
  },
  {
    id: 'gemini',
    key: 'gemini',
    title: 'Gemini',
    group: 'plan',
    kind: 'gemini_key',
    providerId: 'gemini',
    defaults: {},
    sync: true,
    aliases: ['google', 'vertex', 'ai studio'],
  },
  {
    id: 'openai',
    key: 'openai',
    title: 'OpenAI API',
    group: 'api',
    kind: 'openai_budget',
    providerId: 'openai',
    defaults: { monthlyBudgetUSD: '100', resetDayOfMonth: '1' },
    aliases: ['chatgpt'],
  },
  {
    id: 'claudeplatform',
    key: 'claudeplatform',
    title: 'Anthropic',
    group: 'api',
    kind: 'api_key',
    providerId: 'claudeplatform',
    defaults: { monthlyBudgetUSD: '100', resetDayOfMonth: '1' },
    aliases: ['claude', 'console', 'admin'],
  },
  {
    id: 'refuseless',
    key: 'refuseless',
    title: 'Refuseless',
    group: 'api',
    kind: 'api_key',
    providerId: 'refuseless',
    defaults: {},
  },
  {
    id: 'openrouter',
    key: 'openrouter',
    title: 'OpenRouter',
    group: 'api',
    kind: 'api_key',
    providerId: 'openrouter',
    defaults: {},
    aliases: ['router'],
  },
  {
    id: 'deepseek',
    key: 'deepseek',
    title: 'DeepSeek',
    group: 'api',
    kind: 'api_key',
    providerId: 'deepseek',
    defaults: {},
  },
  {
    id: 'tavily',
    key: 'tavily',
    title: 'Tavily',
    group: 'api',
    kind: 'api_key',
    providerId: 'tavily',
    defaults: {},
    aliases: ['search'],
  },
  {
    id: 'exa',
    key: 'exa',
    title: 'Exa',
    group: 'api',
    kind: 'api_key',
    providerId: 'exa',
    defaults: { monthlyBudgetUSD: '100', resetDayOfMonth: '1' },
    keyLabel: 'Service Key (x-api-key)',
    keyHint: 'Service key plus its Key ID, from dashboard.exa.ai.',
    aliases: ['search', 'exa.ai'],
  },
  {
    id: 'apify',
    key: 'apify',
    title: 'Apify',
    group: 'api',
    kind: 'api_key',
    providerId: 'apify',
    defaults: {},
    aliases: ['scraping', 'actors'],
  },
  {
    id: 'scrapecreators',
    key: 'scrapecreators',
    title: 'ScrapeCreators',
    group: 'api',
    kind: 'api_key',
    providerId: 'scrapecreators',
    defaults: {},
    aliases: ['scraping', 'social'],
  },
  {
    id: 'serper',
    key: 'serper',
    title: 'Serper API',
    group: 'api',
    kind: 'api_key',
    providerId: 'serper',
    defaults: {},
    aliases: ['search', 'google'],
  },
  {
    id: 'brightdata',
    key: 'brightdata',
    title: 'Bright Data',
    group: 'api',
    kind: 'api_key',
    providerId: 'brightdata',
    defaults: {},
    aliases: ['proxy', 'scraping'],
  },
  {
    id: 'typesafe',
    key: 'typesafe',
    title: 'JEV (TypeSafe)',
    group: 'api',
    kind: 'api_key',
    providerId: 'typesafe',
    defaults: {},
    keyLabel: 'API Key or console Cookie',
    keyHint: 'An api.typesafe.ai key checks the account is active. Paste the console.typesafe.ai Cookie header for the live USD balance.',
    aliases: ['jev'],
  },
  {
    id: 'higgsfieldplan',
    key: 'higgsfieldplan',
    title: 'Higgsfield Plan',
    group: 'plan',
    kind: 'manual_credits',
    providerId: 'higgsfield-plan',
    defaults: { monthlyBudgetUSD: '' },
    aliases: ['higgsfield', 'subscription'],
  },
  {
    id: 'raycast',
    key: 'raycast',
    title: 'Raycast',
    group: 'plan',
    kind: 'api_key',
    providerId: 'raycast',
    defaults: {},
    keyLabel: 'Session cookie',
    keyHint: 'Sign in at www.raycast.com/settings. Paste the __raycast_session value or the whole Cookie header; only that cookie and an optional csrf_token are sent.',
    aliases: ['ai', 'credits', 'raycast ai'],
  },
  {
    id: 'higgsfield',
    key: 'higgsfield',
    title: 'Higgsfield API',
    group: 'api',
    kind: 'api_key',
    providerId: 'higgsfield',
    defaults: {},
    aliases: ['video', 'image'],
  },
  {
    id: 'elevenlabs',
    key: 'elevenlabs',
    title: 'ElevenLabs',
    group: 'api',
    kind: 'api_key',
    providerId: 'elevenlabs',
    defaults: {},
    keyHint: 'From elevenlabs.io; the key needs the user_read permission.',
    aliases: ['voice', 'tts'],
  },
  {
    id: 'fishaudio',
    key: 'fishaudio',
    title: 'Fish Audio',
    group: 'api',
    kind: 'api_key',
    providerId: 'fishaudio',
    defaults: {},
    keyHint: 'From fish.audio; shows the remaining API credit wallet.',
    aliases: ['voice', 'tts'],
  },
  {
    id: 'kieai',
    key: 'kieai',
    title: 'KIE AI',
    group: 'api',
    kind: 'api_key',
    providerId: 'kieai',
    defaults: {},
    keyHint: 'From kie.ai/api-key; shows remaining API credits.',
    aliases: ['kie', 'kie.ai', 'video', 'image', 'music', 'veo', 'suno'],
  },
  {
    id: 'scaledown',
    key: 'scaledown',
    title: 'ScaleDown',
    group: 'api',
    kind: 'api_key',
    providerId: 'scaledown',
    defaults: {},
    keyHint: 'From scaledown.ai; the key is checked against the models API.',
    aliases: ['slm', 'agent', 'compress'],
  },
  {
    id: 'commandcode',
    key: 'commandcode',
    title: 'Command Code',
    group: 'api',
    kind: 'api_key',
    providerId: 'commandcode',
    defaults: {},
  },
  {
    id: 'opencode',
    key: 'opencode',
    title: 'OpenCode',
    group: 'api',
    kind: 'api_key',
    providerId: 'opencode',
    defaults: {},
  },
  {
    id: 'opendesign',
    key: 'opendesign',
    title: 'Open Design',
    group: 'api',
    kind: 'api_key',
    providerId: 'opendesign',
    defaults: {},
    sync: true,
    aliases: ['design'],
  },
  {
    id: 'custom',
    key: 'custom',
    title: 'Custom',
    group: 'api',
    kind: 'custom_endpoint',
    providerId: 'custom',
    defaults: { authHeader: 'Authorization', authPrefix: 'Bearer' },
    aliases: ['endpoint'],
  },
];

export const PLAN_TEMPLATES = TEMPLATES.filter((template) => template.group === 'plan');
export const API_TEMPLATES = TEMPLATES.filter((template) => template.group === 'api');

export function templateById(id: string): ProviderTemplate | null {
  return TEMPLATES.find((template) => template.id === id) ?? null;
}

/** The API template an entry's provider id maps to, ignoring `:account`. */
export function templateForProvider(providerId: string): ProviderTemplate | null {
  const base = providerId.split(':')[0] ?? providerId;
  return (
    TEMPLATES.find((template) => template.id === base) ??
    TEMPLATES.find((template) => template.providerId === base) ??
    null
  );
}

const normalizeQuery = (query: string): string =>
  query
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** True when a template matches the Add account filter (title, id, aliases). */
export function templateMatches(template: ProviderTemplate, query: string): boolean {
  const needle = normalizeQuery(query);
  if (!needle) return true;
  const haystack = [
    template.title,
    template.id,
    template.key,
    ...(template.aliases ?? []),
  ]
    .join(' ')
    .toLowerCase();
  return needle.split(' ').every((token) => haystack.includes(token));
}

/** Templates a search query keeps, in catalog order. */
export function filterTemplates(query: string): ProviderTemplate[] {
  return TEMPLATES.filter((template) => templateMatches(template, query));
}

/**
 * The template a `data-id` names, or null. Exact match only: a stray quote,
 * space or casing from a bad attribute is a miss, never a silent default.
 */
export function pickTemplateId(id: string | null | undefined): TemplateId | null {
  const template = id ? templateById(id) : null;
  return template ? template.id : null;
}

export function renderEmptyDashboard(query = ''): Html {
  return html`
    <section class="first-account" aria-labelledby="first-account-title">
      <h1 id="first-account-title">Add your first account</h1>
      ${renderProviderPicker(query, 'first-account')}
    </section>
  `;
}

/** The two-word action shown at the right of each Add account row. */
export function addAccountAction(template: ProviderTemplate): string {
  if (template.id === 'grok') return 'Token';
  if (template.id === 'opendesign') return 'Cookie';
  if (template.id === 'raycast') return 'Cookie';
  if (template.id === 'higgsfieldplan') return 'Manual';
  if (template.id === 'antigravity') return 'Mac';
  if (template.id === 'gemini') return 'API key';
  if (template.kind === 'mac_plan' || template.kind === 'gemini_key') return 'Sign in';
  return 'API key';
}

function addAccountRow(template: ProviderTemplate): Html {
  const brand = brandFor(template.providerId);
  return renderSheetRow({
    action: 'pick-template',
    title: template.title,
    hint: addAccountAction(template),
    attributes: html`data-id="${template.id}" data-group="${template.group}"`,
    badge: providerMark(template.key, 22),
    brand: template.key,
    accent: brand.accent,
  });
}

/** One grouped section of rows, or nothing when the filter excludes all of it. */
function groupSection(group: TemplateGroup, label: string, location: PickerLocation, rows: ProviderTemplate[]): Html {
  if (rows.length === 0) return html``;
  const id = `${location}-${group}`;
  const heading = location === 'first-account'
    ? html`<h2 class="sheet-group-title" id="${id}">${label}</h2>`
    : html`<h3 class="sheet-group-title" id="${id}">${label}</h3>`;
  return html`
    <section>
      ${heading}
      <div class="sheet-rows" role="list" aria-labelledby="${id}">
        ${rows.map((template) => html`<div role="listitem" data-group="${group}">${addAccountRow(template)}</div>`)}
      </div>
    </section>
  `;
}

export type PickerLocation = 'first-account' | 'add-account';

function renderProviderPicker(query: string, location: PickerLocation): Html {
  const filterId = location === 'add-account' ? 'template-filter' : 'first-account-filter';
  return html`
    <div class="template-search">
      <label class="sr-only" for="${filterId}">Filter providers</label>
      <input
        class="input template-filter"
        id="${filterId}"
        type="search"
        name="template-filter"
        placeholder="Filter providers..."
        value="${query}"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        aria-controls="${location}-results"
        data-filter="templates"
        data-picker="${location}"
      />
    </div>
    <div class="template-list" id="${location}-results">${renderTemplateList(query, location)}</div>
  `;
}

export function renderTemplatesScreen(query = ''): Html {
  return renderSheetFrame({ title: 'Add account' }, renderProviderPicker(query, 'add-account'));
}

/** The filterable list body alone, so `main.ts` can swap it without the input. */
export function renderTemplateList(query = '', location: PickerLocation = 'add-account'): Html {
  const matches = filterTemplates(query);
  const plans = matches.filter((template) => template.group === 'plan');
  const apis = matches.filter((template) => template.group === 'api');
  if (matches.length === 0) {
    return html`
      <p class="template-empty" role="status">No providers match “${query.trim()}”.</p>
      <p class="sr-only">0 providers</p>
    `;
  }
  return html`
    <div class="sheet-groups">
      ${groupSection('plan', 'Plans', location, plans)}
      ${groupSection('api', 'APIs', location, apis)}
    </div>
    <p class="sr-only">${matches.length} providers</p>
  `;
}

export type TemplateRoute =
  | { view: 'oauth'; templateId: TemplateId }
  | { view: 'grok-token'; templateId: TemplateId }
  | { view: 'connect-mac'; templateId: TemplateId }
  | { view: 'template-form'; form: TemplateFormState };

/**
 * Where a row tap lands: OAuth plans sign in on the phone, Grok takes a token,
 * Mac-only plans (Antigravity) open Connect Mac, everything else takes a key.
 * Gemini is tagged as a plan but takes a key form, with Mac sync alongside.
 */
export function templateRoute(id: TemplateId): TemplateRoute {
  const template = templateById(id);
  if (template) {
    if (template.id === 'grok') return { view: 'grok-token', templateId: id };
    if (template.id === 'antigravity') return { view: 'connect-mac', templateId: id };
    if (template.kind === 'mac_plan' && template.group === 'plan' && template.id !== 'gemini') {
      return { view: 'oauth', templateId: id };
    }
  }
  return { view: 'template-form', form: templateFormFor(id) };
}

/** True when this template's form should also offer Connect Mac beneath Save. */
export function templateAllowsMacSync(template: ProviderTemplate): boolean {
  return template.id === 'opendesign' || template.id === 'gemini';
}

/** "ChatGPT Plan · Work" from a base title and an optional account name. */
export function accountLabel(title: string, accountName: string | null | undefined): string {
  const name = (accountName ?? '').trim();
  return name ? `${title} · ${name}` : title;
}

/**
 * The vault entry id for a new account. The first account keeps the bare base
 * id (so it never overwrites a sibling); a named account, or any account after
 * the first, gains a `:slug` suffix. Blank name after the first uses `2`, `3`…
 */
export function accountEntryId(baseId: string, accountName: string | null | undefined, existingIds: string[] = []): string {
  const name = (accountName ?? '').trim();
  const base = baseId.split(':')[0] ?? baseId;
  const taken = new Set(existingIds);
  if (!taken.has(base) && !name) return base;
  let slug = accountIdSlug(name).slice(0, 36);
  if (!slug) {
    let index = 2;
    while (taken.has(`${base}:${index}`)) index += 1;
    slug = String(index);
  }
  let candidate = `${base}:${slug}`;
  let suffix = 2;
  while (taken.has(candidate)) {
    candidate = `${base}:${slug}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/* ---------- API key forms ---------- */

export interface TemplateFormState {
  templateId: TemplateId;
  editing: boolean;
  /** Optional label for this account ("Work", "Personal"); blank = default. */
  accountName: string;
  secret: string;
  budget: string;
  resetDay: string;
  /** Exa management key id, paired with its service key. */
  apiKeyId: string;
  /** OpenAI organization id, so same-org accounts share one request slot. */
  organizationId: string;
  /** Higgsfield configured credit balance when the API has no live figure. */
  creditBalance: string;
  /** User-entered renewal date for a manual plan, ISO 8601; blank = none. */
  renewalAt: string;
  url: string;
  path: string;
  limitPath: string;
  resetAtPath: string;
  macSyncNotice?: string | null;
  error: string | null;
  busy: boolean;
}

export function templateFormTitle(state: TemplateFormState): string {
  const template = templateById(state.templateId);
  return template ? template.title : 'Provider';
}

/** The sheet title, with the account tag appended when known ("· Work"). */
export function templateFormSheetTitle(state: TemplateFormState): string {
  const template = templateById(state.templateId);
  return accountLabel(template ? template.title : 'Provider', state.accountName);
}

/** The optional Account name field, shared by every form and the OAuth sheet. */
export function accountNameField(value: string): Html {
  return html`
    <div class="field">
      <label for="field-accountName">Account name <span class="field-optional">Optional</span></label>
      <input
        class="input"
        id="field-accountName"
        name="accountName"
        type="text"
        value="${value}"
        placeholder="Personal, Work..."
        autocomplete="off"
        autocapitalize="words"
        autocorrect="off"
        spellcheck="false"
      />
    </div>
  `;
}

/** True for the templates whose main surface is a credential or manual form. */
function isKeyForm(template: ProviderTemplate): boolean {
  /* The manual plan has a form too — typed credits rather than a secret — so
     it must pass this gate to reach its own branch in parseTemplateForm. */
  return template.kind !== 'mac_plan';
}

export function renderTemplateForm(state: TemplateFormState): Html {
  const template = templateById(state.templateId);
  if (!template || !isKeyForm(template)) return html``;
  const brand = brandFor(template.providerId);

  const field = (
    id: string,
    label: string,
    value: string,
    opts: {
      type?: string;
      inputmode?: string;
      placeholder?: string;
      min?: string;
      max?: string;
      required?: boolean;
      autocomplete?: string;
    } = {},
  ): Html => html`
    <div class="field">
      <label for="field-${id}">${label}</label>
      <input
        class="input"
        id="field-${id}"
        name="${id}"
        type="${opts.type ?? 'text'}"
        value="${value}"
        placeholder="${opts.placeholder ?? ''}"
        ${attr(opts.required && 'required aria-required="true"')}
        ${opts.autocomplete ? html`autocomplete="${opts.autocomplete}"` : null}
        ${opts.inputmode ? html`inputmode="${opts.inputmode}"` : null}
        ${opts.min ? html`min="${opts.min}"` : null}
        ${opts.max ? html`max="${opts.max}"` : null}
        spellcheck="false"
      />
    </div>
  `;

  const keyField = (label: string, placeholder: string): Html =>
    field('secret', label, state.secret, {
      type: 'password',
      autocomplete: 'off',
      placeholder: state.editing ? 'Enter the replacement credential' : placeholder,
      required: true,
    });

  /* A template's own key label (e.g. Exa's "Service Key") beats the generic one. */
  const templateKeyField = (): Html => html`
    ${keyField(template.keyLabel ?? 'API Key', '')}
    ${template.keyHint ? html`<p class="field-hint">${template.keyHint}</p>` : null}
  `;

  /* The OpenAI form needs an org Admin key; a project key (sk-proj-…) cannot read org costs. */
  const adminKeyField = (): Html => html`
    ${field('secret', 'Admin Key (sk-admin-...)', state.secret, {
      type: 'password',
      autocomplete: 'off',
      placeholder: state.editing ? 'Enter the replacement credential' : 'sk-admin-...',
      required: true,
    })}
    <p class="field-hint">Project keys (sk-proj-...) cannot read organization costs.</p>
  `;

  /* Anthropic Console accepts either an admin key or a copied sessionKey cookie. */
  const claudePlatformKeyField = (): Html =>
    field('secret', 'Admin key (sk-ant-admin-...) or sessionKey', state.secret, {
      type: 'password',
      autocomplete: 'off',
      placeholder: state.editing ? 'Enter the replacement credential' : 'sk-ant-admin-...',
      required: true,
    });

  /* Optional monthly budget: leave blank to track prepaid credits only. */
  const optionalBudgetRow = (): Html => html`
    <div class="form-row">
      ${field('budget', 'Monthly budget (USD)', state.budget, {
        type: 'number',
        inputmode: 'decimal',
        min: '1',
        placeholder: '100',
      })}
      ${field('resetDay', 'Reset day (1-31)', state.resetDay, {
        type: 'number',
        inputmode: 'numeric',
        min: '1',
        max: '31',
        placeholder: '1',
      })}
    </div>
  `;

  return html`
    <form class="form-grid template-form" data-form="template" novalidate style="--accent:${brand.accent}">
      ${state.macSyncNotice ? html`<p class="form-notice" role="note">${state.macSyncNotice}</p>` : null}
      ${accountNameField(state.accountName)}

      ${
        state.templateId === 'gemini'
          ? html`
              ${keyField('API Key', 'AIza...')}
              ${optionalBudgetRow()}
              <p class="field-hint">A Gemini API key. Budget is display-only; the API exposes no spend.</p>
            `
          : null
      }

      ${
        state.templateId === 'openai'
          ? html`
              ${adminKeyField()}
              <div class="form-row">
                ${field('budget', '$ per month', state.budget, {
                  type: 'number',
                  inputmode: 'decimal',
                  min: '1',
                  placeholder: '100',
                  required: true,
                })}
                ${field('resetDay', 'Reset day', state.resetDay, {
                  type: 'number',
                  inputmode: 'numeric',
                  min: '1',
                  max: '31',
                  placeholder: '1',
                  required: true,
                })}
              </div>
              ${field('organizationId', 'Organization ID (optional)', state.organizationId, {
                placeholder: 'org-...',
              })}
              <p class="field-hint">Lets accounts that share this organization share one request slot. Find it under Organization settings.</p>
            `
          : null
      }

      ${
        state.templateId === 'claudeplatform'
          ? html`${claudePlatformKeyField()}${optionalBudgetRow()}`
          : null
      }

      ${
        state.templateId === 'exa'
          ? html`
              ${templateKeyField()}
              ${field('apiKeyId', 'API Key ID', state.apiKeyId, {
                placeholder: 'Key ID from dashboard.exa.ai',
                required: true,
              })}
              ${optionalBudgetRow()}
            `
          : null
      }

      ${
        state.templateId === 'opendesign'
          ? field('secret', 'Session cookie', state.secret, {
              type: 'password',
              autocomplete: 'off',
              placeholder: state.editing ? 'Enter the replacement credential' : 'Paste session cookie',
              required: true,
            })
          : null
      }

      ${
        templateKeyed(
          state.templateId,
          'refuseless',
          'openrouter',
          'deepseek',
          'tavily',
          'apify',
          'scrapecreators',
          'serper',
          'brightdata',
          'elevenlabs',
          'fishaudio',
          'kieai',
          'commandcode',
          'opencode',
        )
          ? templateKeyField()
          : null
      }

      ${
        state.templateId === 'typesafe'
          ? html`
              ${keyField('API Key or Session Cookie', 'Paste an api.typesafe.ai key or the console Cookie header')}
              <p class="field-hint">An api.typesafe.ai key checks the account is active. Paste the console.typesafe.ai Cookie header for the live USD balance.</p>
            `
          : null
      }

      ${
        state.templateId === 'scaledown'
          ? html`
              ${templateKeyField()}
              ${field('budget', 'Monthly budget (USD)', state.budget, {
                type: 'number',
                inputmode: 'decimal',
                min: '1',
                placeholder: 'Optional',
              })}
            `
          : null
      }

      ${
        state.templateId === 'higgsfield'
          ? html`
              ${keyField('API Key', '')}
              ${field('creditBalance', 'Manual credit balance', state.creditBalance, {
                type: 'number',
                inputmode: 'decimal',
                min: '0',
                placeholder: 'Optional',
              })}
            `
          : null
      }

      ${
        state.templateId === 'higgsfieldplan'
          ? html`
              ${field('creditBalance', 'Remaining credits', state.creditBalance, {
                type: 'number',
                inputmode: 'decimal',
                min: '0',
                placeholder: '0',
                required: true,
              })}
              ${field('budget', 'Monthly allotment (credits)', state.budget, {
                type: 'number',
                inputmode: 'decimal',
                min: '1',
                placeholder: 'Optional',
              })}
              ${field('renewalAt', 'Renews on', state.renewalAt, {
                type: 'date',
                placeholder: 'Optional',
              })}
              <p class="field-hint">Reported by you, not fetched. The card shows this figure as manual until you update it. A renewal date is optional and never used to infer usage.</p>
            `
          : null
      }

      ${
        state.templateId === 'raycast'
          ? html`
              ${keyField('Session cookie', '__raycast_session=...')}
              <p class="field-hint">Paste the __raycast_session value or the whole Cookie header from a www.raycast.com/settings request. Only that cookie and an optional csrf_token are sent.</p>
            `
          : null
      }

      ${
        state.templateId === 'custom'
          ? html`
              ${field('url', 'URL', state.url, {
                type: 'url',
                inputmode: 'url',
                placeholder: 'https://api.example.com/usage',
                required: true,
              })}
              ${keyField('API Key', '')}
              ${field('path', 'Remaining path', state.path, {
                placeholder: 'credits.left',
                required: true,
              })}
              <details class="advanced">
                <summary>Advanced</summary>
                ${field('limitPath', 'Limit path', state.limitPath, { placeholder: 'credits.total' })}
                ${field('resetAtPath', 'Reset path', state.resetAtPath, { placeholder: 'reset_at' })}
              </details>
            `
          : null
      }

      ${state.error ? html`<p class="form-error" role="alert">${icons.warning()}${state.error}</p>` : null}

      <div class="form-actions">
        <button
          type="submit"
          class="btn btn-primary btn-block btn-xl"
          ${attr(state.busy && 'disabled aria-busy="true"')}
        >
          ${state.busy ? 'Saving' : 'Save'}
        </button>
      </div>

      ${
        templateAllowsMacSync(template)
          ? renderSheetLink('open-mac-sync', 'Or sync from Mac')
          : null
      }
    </form>
  `;
}

/** True when `id` is any of the named templates (one key field, no extras). */
function templateKeyed(id: TemplateId, ...ids: TemplateId[]): boolean {
  return ids.includes(id);
}

/* ---------- Connect Mac (plan) sheet ---------- */

export interface ConnectMacState {
  templateId: TemplateId;
  token: string | null;
  copied: boolean;
  workerUrl: string;
  error: string | null;
  busy: boolean;
}

export function connectMacFor(templateId: TemplateId, workerUrl: string): ConnectMacState {
  return { templateId, token: null, copied: false, workerUrl, error: null, busy: false };
}

/* ---------- Direct mobile sign-in (OAuth PKCE) ---------- */

export interface OAuthState {
  accountName: string;
  templateId: TemplateId;
  /** The callback URL or code the user pasted back. */
  input: string;
  /**
   * Pre-fetched authorize URL. iOS Safari blocks `window.open()` after an
   * `await`, so the sign-in control is a native `<a href>` bound to this value
   * once it exists — a real link is never popup-blocked.
   */
  authorizeUrl: string | null;
  /** Why the pre-fetch failed, so the sheet can offer a retry instead of a dead button. */
  authorizeError: string | null;
  started: boolean;
  busy: boolean;
  submitting: boolean;
  macSyncNotice?: string | null;
  error: string | null;
}

export function oauthFor(templateId: TemplateId): OAuthState {
  return {
    templateId,
    input: '',
    accountName: '',
    authorizeUrl: null,
    authorizeError: null,
    started: false,
    busy: false,
    submitting: false,
    error: null,
  };
}

/** "Sign in with ChatGPT" / "Sign in with Claude" — the real provider name. */
export function signInLabel(templateId: TemplateId): string {
  return templateId === 'claude' ? 'Sign in with Claude' : 'Sign in with ChatGPT';
}

/**
 * The paste field label: a full callback URL for ChatGPT, a bare code — or a
 * 1-year `claude setup-token` (`sk-ant-oat...`) — for Claude.
 */
export function pasteLabel(templateId: TemplateId): string {
  return templateId === 'claude' ? 'Paste code or setup token' : 'Paste callback URL';
}

export function renderOAuth(state: OAuthState): Html {
  const template = templateById(state.templateId);
  if (!template || template.group !== 'plan') return html``;
  const brand = brandFor(template.providerId);
  const label = signInLabel(state.templateId);

  /*
   * The sign-in control is a real `<a href>` whenever we hold the URL: iOS
   * Safari (and a Home-Screen PWA) blocks `window.open()` that runs after an
   * `await`, but never blocks a native anchor navigation. The button is only
   * used while the URL is still loading or after a failed pre-fetch.
   */
  const signIn = state.authorizeUrl
    ? html`
        <a
          class="btn btn-primary btn-block btn-xl"
          href="${state.authorizeUrl}"
          target="_blank"
          rel="noopener noreferrer"
        >
          ${icons.external()}${label}
        </a>
      `
    : html`
        <button
          type="button"
          class="btn btn-primary btn-block btn-xl"
          data-action="oauth-start"
          ${attr(!state.authorizeError && 'disabled aria-busy="true"')}
        >
          ${icons.external()}${state.authorizeError ? 'Retry sign-in' : 'Preparing sign-in...'}
        </button>
      `;

  return html`
    <div class="connect-sheet" style="--accent:${brand.accent}">
      ${signIn}

      ${
        state.authorizeError
          ? html`<p class="form-error" role="alert">${icons.warning()}${state.authorizeError}</p>`
          : null
      }

      ${
        state.authorizeUrl
          ? html`
              <button
                type="button"
                class="btn btn-secondary btn-block"
                data-action="copy-oauth-link"
                data-url="${state.authorizeUrl}"
              >
                ${icons.copy()}Copy sign-in link
              </button>
              ${renderCopyStatus('copy-oauth-link')}
            `
          : null
      }

      <form class="form-grid" data-form="oauth" novalidate>
        ${state.macSyncNotice ? html`<p class="form-notice" role="note">${state.macSyncNotice}</p>` : null}
        ${accountNameField(state.accountName)}
        <div class="field">
          <label for="field-oauth-input">${pasteLabel(state.templateId)}</label>
          <input
            class="input"
            id="field-oauth-input"
            name="input"
            type="text"
            value="${state.input}"
            placeholder="${state.templateId === 'claude' ? 'Authorization code or sk-ant-oat...' : 'http://localhost:1455/auth/callback?code=...'}"
            required
            aria-required="true"
            ${attr(state.error && 'aria-invalid="true" aria-describedby="oauth-error"')}
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            inputmode="${state.templateId === 'claude' ? 'text' : 'url'}"
          />
          ${
            state.templateId === 'claude'
              ? html`<p class="field-hint">After signing in, paste the code. Or paste a 1-year token from <code>claude setup-token</code> — it skips the exchange.</p>`
              : null
          }
        </div>

        ${state.error ? html`<p class="form-error" id="oauth-error" role="alert">${icons.warning()}${state.error}</p>` : null}

        <button
          type="submit"
          class="btn btn-primary btn-block"
          ${attr(state.submitting && 'disabled aria-busy="true"')}
        >
          ${state.submitting ? 'Connecting' : 'Connect'}
        </button>
      </form>

      ${renderSheetLink('open-mac-sync', 'Or sync from Mac')}
    </div>
  `;
}

/* ---------- Grok token ---------- */

export interface GrokTokenState {
  templateId: TemplateId;
  accountName: string;
  token: string;
  macSyncNotice?: string | null;
  busy: boolean;
  error: string | null;
}

export function grokTokenFor(templateId: TemplateId): GrokTokenState {
  return { templateId, accountName: '', token: '', busy: false, error: null };
}

export function renderGrokToken(state: GrokTokenState): Html {
  const template = templateById(state.templateId);
  if (!template) return html``;
  const brand = brandFor(template.providerId);

  return html`
    <div class="connect-sheet" style="--accent:${brand.accent}">
      <form class="form-grid" data-form="grok" novalidate>
        ${state.macSyncNotice ? html`<p class="form-notice" role="note">${state.macSyncNotice}</p>` : null}
        ${accountNameField(state.accountName)}
        <div class="field">
          <label for="field-grok-token">Paste token</label>
          <input
            class="input"
            id="field-grok-token"
            name="token"
            type="password"
            value="${state.token}"
            required
            aria-required="true"
            autocomplete="off"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
          />
        </div>

        ${state.error ? html`<p class="form-error" role="alert">${icons.warning()}${state.error}</p>` : null}

        <button
          type="submit"
          class="btn btn-primary btn-block btn-xl"
          ${attr(state.busy && 'disabled aria-busy="true"')}
        >
          ${state.busy ? 'Connecting' : 'Connect'}
        </button>
      </form>

      ${renderSheetLink('open-mac-sync', 'Or sync from Mac')}
    </div>
  `;
}

/* ---------- Connect Mac (fallback sync) ---------- */

/** One-tap Connect Mac: one big button, the code, and the Worker URL. */
export function renderConnectMac(state: ConnectMacState): Html {
  const template = templateById(state.templateId);
  if (!template) return html``;
  const brand = brandFor(template.providerId);

  return html`
    <div class="connect-sheet" style="--accent:${brand.accent}">
      ${renderMacInstructions()}
      ${renderWorkerUrl(state.workerUrl)}
      ${state.token
        ? renderMacCode(state.token, state.copied, 'copy-mac-code')
        : html`<button type="button" class="btn btn-primary btn-block btn-xl" data-action="generate-mac-code"
            ${attr(state.busy && 'disabled aria-busy="true"')}>${state.busy ? 'Generating' : 'Generate Mac Code'}</button>`}

      ${state.error ? html`<p class="form-error" role="alert">${icons.warning()}${state.error}</p>` : null}
    </div>
  `;
}

/* ---------- Payloads ---------- */

export interface TemplatePayload {
  provider_id: string;
  label: string;
  kind: 'api_key' | 'openai_budget' | 'custom_endpoint';
  config: Record<string, unknown>;
}

export type TemplateParse = { ok: true; body: TemplatePayload } | { ok: false; message: string; field: string };

/**
 * Placeholder written into `secret` for the manual Higgsfield Plan entry. The
 * vault still stores manual accounts under `api_key` (the only kind the table
 * accepts) and the worker rejects a keyless `api_key` entry, so the form sends
 * this constant. The collector never reads it and never sends it anywhere.
 */
export const MANUAL_CREDENTIAL = 'manual';

export function parseTemplateForm(state: TemplateFormState): TemplateParse {
  const template = templateById(state.templateId);
  if (!template) return { ok: false, message: 'Pick a provider.', field: 'secret' };
  if (!isKeyForm(template)) return { ok: false, message: 'Use Connect Mac.', field: 'secret' };
  const secret = state.secret.trim();

  /* Higgsfield Plan: no credential, no request — only the numbers the user
     typed. A blank remaining balance never becomes an inferred zero; see
     MANUAL_CREDENTIAL for the sentinel the vault's api_key-only schema needs. */
  if (template.kind === 'manual_credits') {
    const remaining = state.creditBalance.trim();
    if (!remaining) return { ok: false, message: 'Remaining credits is required.', field: 'creditBalance' };
    const value = Number(remaining);
    if (!Number.isFinite(value) || value < 0) {
      return { ok: false, message: 'Enter a balance of 0 or more.', field: 'creditBalance' };
    }
    const config: Record<string, unknown> = { manual: true, secret: MANUAL_CREDENTIAL, creditBalance: value };
    const allotment = state.budget.trim();
    if (allotment) {
      const amount = Number(allotment);
      if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, message: 'Enter an allotment above 0.', field: 'budget' };
      }
      config.monthlyBudget = amount;
    }
    /* An optional renewal date is the user's own; a bad one is refused rather
       than silently dropped, so a typo never looks like a saved date. */
    const renewal = state.renewalAt.trim();
    if (renewal) {
      const parsed = Date.parse(renewal);
      if (!Number.isFinite(parsed)) {
        return { ok: false, message: 'Enter a valid renewal date.', field: 'renewalAt' };
      }
      config.renewalAt = new Date(parsed).toISOString();
    }
    return {
      ok: true,
      body: {
        provider_id: template.providerId,
        label: accountLabel(template.title, state.accountName),
        kind: 'api_key',
        config,
      },
    };
  }

  if (template.kind === 'openai_budget') {
    const budget = Number(state.budget);
    const day = Number(state.resetDay);
    if (!Number.isFinite(budget) || budget <= 0) {
      return { ok: false, message: 'Enter an amount above 0.', field: 'budget' };
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return { ok: false, message: 'Reset day must be 1 to 31.', field: 'resetDay' };
    }
    if (!secret) return { ok: false, message: 'Admin Key is required.', field: 'secret' };
    const organizationId = state.organizationId.trim();
    if (organizationId && !/^org-[A-Za-z0-9]{1,64}$/.test(organizationId)) {
      return { ok: false, message: 'Organization ID looks like org-...', field: 'organizationId' };
    }
    return {
      ok: true,
      body: {
        provider_id: template.providerId,
        label: accountLabel(template.title, state.accountName),
        kind: 'openai_budget',
        config: {
          monthlyBudgetUSD: budget,
          resetDayOfMonth: day,
          adminApiKey: secret,
          ...(organizationId ? { organizationId } : {}),
        },
      },
    };
  }

  if (template.kind === 'api_key' || template.kind === 'gemini_key') {
    if (!secret) {
      const label = template.id === 'opendesign' || template.id === 'raycast' ? 'Session cookie' : 'API Key';
      return { ok: false, message: `${label} is required.`, field: 'secret' };
    }
    /* Anthropic Console: an optional monthly budget turns the balance read into a
       spend-vs-budget figure; both fields stay on the existing api_key kind so
       no vault schema change is needed. */
    if (template.id === 'claudeplatform') {
      const budget = state.budget.trim();
      const resetDay = state.resetDay.trim();
      const config: Record<string, unknown> = { secret };
      if (budget) {
        const amount = Number(budget);
        if (!Number.isFinite(amount) || amount <= 0) {
          return { ok: false, message: 'Enter an amount above 0.', field: 'budget' };
        }
        config.monthlyBudgetUSD = amount;
        if (resetDay) {
          const day = Number(resetDay);
          if (!Number.isInteger(day) || day < 1 || day > 31) {
            return { ok: false, message: 'Reset day must be 1 to 31.', field: 'resetDay' };
          }
          config.resetDayOfMonth = day;
        } else {
          config.resetDayOfMonth = 1;
        }
      } else if (resetDay) {
        return { ok: false, message: 'Enter a monthly budget first.', field: 'budget' };
      }
      return {
        ok: true,
        body: {
          provider_id: template.providerId,
          label: accountLabel(template.title, state.accountName),
          kind: 'api_key',
          config,
        },
      };
    }
    /* Optional spend-vs-budget pair shared by Exa and Gemini: blank budget
       writes neither field, a budget with a blank day settles on day 1. */
    const budgetFields = (): { error: TemplateParse } | { fields: Record<string, unknown> } => {
      const budget = state.budget.trim();
      const resetDay = state.resetDay.trim();
      if (!budget) {
        if (resetDay) return { error: { ok: false, message: 'Enter a monthly budget first.', field: 'budget' } };
        return { fields: {} };
      }
      const amount = Number(budget);
      if (!Number.isFinite(amount) || amount <= 0) {
        return { error: { ok: false, message: 'Enter an amount above 0.', field: 'budget' } };
      }
      const day = resetDay ? Number(resetDay) : 1;
      if (!Number.isInteger(day) || day < 1 || day > 31) {
        return { error: { ok: false, message: 'Reset day must be 1 to 31.', field: 'resetDay' } };
      }
      return { fields: { monthlyBudgetUSD: amount, resetDayOfMonth: day } };
    };

    if (template.id === 'exa') {
      const apiKeyId = state.apiKeyId.trim();
      if (!apiKeyId) return { ok: false, message: 'API Key ID is required.', field: 'apiKeyId' };
      const budget = budgetFields();
      if ('error' in budget) return budget.error;
      return {
        ok: true,
        body: {
          provider_id: template.providerId,
          label: accountLabel(template.title, state.accountName),
          kind: 'api_key',
          config: { secret, apiKeyId, ...budget.fields },
        },
      };
    }

    if (template.id === 'gemini') {
      const budget = budgetFields();
      if ('error' in budget) return budget.error;
      return {
        ok: true,
        body: {
          provider_id: template.providerId,
          label: accountLabel(template.title, state.accountName),
          kind: 'api_key',
          config: { secret, ...budget.fields },
        },
      };
    }

    /* ScaleDown exposes no spend; a monthly budget is display-only. */
    if (template.id === 'scaledown') {
      const config: Record<string, unknown> = { secret };
      const budget = state.budget.trim();
      if (budget) {
        const amount = Number(budget);
        if (!Number.isFinite(amount) || amount <= 0) {
          return { ok: false, message: 'Enter an amount above 0.', field: 'budget' };
        }
        config.monthlyBudgetUSD = amount;
      }
      return {
        ok: true,
        body: {
          provider_id: template.providerId,
          label: accountLabel(template.title, state.accountName),
          kind: 'api_key',
          config,
        },
      };
    }

    if (template.id === 'higgsfield') {
      const config: Record<string, unknown> = { secret };
      const balance = state.creditBalance.trim();
      if (balance) {
        const value = Number(balance);
        if (!Number.isFinite(value) || value < 0) {
          return { ok: false, message: 'Enter a balance of 0 or more.', field: 'creditBalance' };
        }
        config.creditBalance = value;
      }
      return {
        ok: true,
        body: {
          provider_id: template.providerId,
          label: accountLabel(template.title, state.accountName),
          kind: 'api_key',
          config,
        },
      };
    }
    return {
      ok: true,
      body: {
        provider_id: template.providerId,
        label: accountLabel(template.title, state.accountName),
        kind: 'api_key',
        config: { secret },
      },
    };
  }

  const url = state.url.trim();
  let validUrl = false;
  try {
    const parsed = new URL(url);
    validUrl = parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    validUrl = false;
  }
  if (!validUrl) return { ok: false, message: 'Enter an https URL.', field: 'url' };
  if (!state.path.trim()) return { ok: false, message: 'Remaining path is required.', field: 'path' };
  if (!secret) return { ok: false, message: 'API Key is required.', field: 'secret' };
  return {
    ok: true,
    body: {
      provider_id: template.providerId,
      label: accountLabel(template.title, state.accountName),
      kind: 'custom_endpoint',
      config: {
        url,
        remainingPath: state.path.trim(),
        ...(state.limitPath.trim() ? { limitPath: state.limitPath.trim() } : {}),
        ...(state.resetAtPath.trim() ? { resetAtPath: state.resetAtPath.trim() } : {}),
        authHeader: 'Authorization',
        authPrefix: 'Bearer',
        secret,
      },
    },
  };
}

export function templateFormFor(id: TemplateId, editing = false): TemplateFormState {
  const template = templateById(id);
  return {
    templateId: id,
    editing,
    accountName: '',
    secret: '',
    budget: template?.defaults.monthlyBudgetUSD ?? '100',
    resetDay: template?.defaults.resetDayOfMonth ?? '1',
    apiKeyId: '',
    organizationId: '',
    creditBalance: '',
    renewalAt: '',
    url: '',
    path: '',
    limitPath: '',
    resetAtPath: '',
    error: null,
    busy: false,
  };
}
