const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

/** A string that is already safe markup. Only produced by `html`/`raw`. */
export class Html {
  constructor(readonly value: string) {}

  toString(): string {
    return this.value;
  }
}

export function raw(value: string | Html | number): Html {
  return value instanceof Html ? value : new Html(String(value));
}

export function isHtml(value: unknown): value is Html {
  return value instanceof Html;
}

/**
 * Tagged template that escapes every interpolation unless it is `Html`,
 * so untrusted provider names and vault labels can never inject markup.
 */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0] ?? '';
  for (let index = 0; index < values.length; index += 1) {
    out += render(values[index]);
    out += strings[index + 1] ?? '';
  }
  return new Html(out);
}

function render(value: unknown): string {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof Html) return value.value;
  if (Array.isArray(value)) return value.map(render).join('');
  if (typeof value === 'string') return escapeHtml(value);
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return escapeHtml(String(value));
}

export function cls(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/**
 * A boolean-ish attribute fragment ("disabled aria-busy=\"true\"") for use inside
 * a tag, where html`` would otherwise escape the quotes.
 */
export function attr(fragment: string | false | null | undefined): Html {
  return raw(fragment ? ` ${fragment}` : '');
}

/**
 * A single `name="value"` attribute whose *value* is untrusted. The value is
 * escaped before it is folded into the raw fragment, so a server- or
 * vault-supplied string (a provider id, a label) can never break out of the
 * attribute. `false`/null omit the attribute entirely.
 */
export function attrValue(name: string, value: string | number | null | false | undefined): Html {
  if (value === false || value === null || value === undefined) return raw('');
  return raw(` ${name}="${escapeHtml(String(value))}"`);
}
