import { raw, type Html } from './html';

export type ProviderKey =
  | 'openai'
  | 'codex'
  | 'claude'
  | 'claudeplatform'
  | 'refuseless'
  | 'openrouter'
  | 'deepseek'
  | 'commandcode'
  | 'opencode'
  | 'opendesign'
  | 'cursor'
  | 'grok'
  | 'gemini'
  | 'antigravity'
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
  | 'custom';

export interface ProviderBrand {
  key: ProviderKey;
  name: string;
  accent: string;
}

const FOREST = '#255429';

const BRANDS: Record<ProviderKey, ProviderBrand> = {
  openai: { key: 'openai', name: 'OpenAI', accent: '#10A37F' },
  codex: { key: 'codex', name: 'ChatGPT', accent: '#10A37F' },
  claude: { key: 'claude', name: 'Claude', accent: '#D97757' },
  claudeplatform: { key: 'claudeplatform', name: 'Anthropic', accent: '#D97757' },
  refuseless: { key: 'refuseless', name: 'Refuseless', accent: '#DC2626' },
  openrouter: { key: 'openrouter', name: 'OpenRouter', accent: '#6366F1' },
  deepseek: { key: 'deepseek', name: 'DeepSeek', accent: '#4D6BFE' },
  commandcode: { key: 'commandcode', name: 'Command Code', accent: '#0EA5E9' },
  opencode: { key: 'opencode', name: 'OpenCode', accent: '#8B5CF6' },
  opendesign: { key: 'opendesign', name: 'Open Design', accent: '#EC4899' },
  cursor: { key: 'cursor', name: 'Cursor', accent: '#0EA5E9' },
  grok: { key: 'grok', name: 'Grok', accent: '#F59E0B' },
  gemini: { key: 'gemini', name: 'Gemini', accent: '#4285F4' },
  antigravity: { key: 'antigravity', name: 'Antigravity', accent: '#7C3AED' },
  tavily: { key: 'tavily', name: 'Tavily', accent: '#0EA5E9' },
  exa: { key: 'exa', name: 'Exa', accent: '#1D4ED8' },
  apify: { key: 'apify', name: 'Apify', accent: '#00B37E' },
  scrapecreators: { key: 'scrapecreators', name: 'ScrapeCreators', accent: '#F97316' },
  serper: { key: 'serper', name: 'Serper API', accent: '#16A34A' },
  brightdata: { key: 'brightdata', name: 'Bright Data', accent: '#2563EB' },
  typesafe: { key: 'typesafe', name: 'JEV (TypeSafe)', accent: '#14B8A6' },
  higgsfield: { key: 'higgsfield', name: 'Higgsfield API', accent: '#E11D48' },
  higgsfieldplan: { key: 'higgsfieldplan', name: 'Higgsfield Plan', accent: '#BE123C' },
  raycast: { key: 'raycast', name: 'Raycast', accent: '#FF6363' },
  elevenlabs: { key: 'elevenlabs', name: 'ElevenLabs', accent: '#111827' },
  fishaudio: { key: 'fishaudio', name: 'Fish Audio', accent: '#0891B2' },
  kieai: { key: 'kieai', name: 'KIE AI', accent: '#4F46E5' },
  scaledown: { key: 'scaledown', name: 'ScaleDown', accent: '#6D28D9' },
  custom: { key: 'custom', name: 'Custom', accent: FOREST },
};

const ALIASES: Record<string, ProviderKey> = {
  openai: 'openai',
  chatgpt: 'openai',
  codex: 'codex',
  claude: 'claude',
  anthropic: 'claude',
  claudeplatform: 'claudeplatform',
  'claude-platform': 'claudeplatform',
  refuseless: 'refuseless',
  openrouter: 'openrouter',
  deepseek: 'deepseek',
  commandcode: 'commandcode',
  opencode: 'opencode',
  opendesign: 'opendesign',
  cursor: 'cursor',
  xai: 'grok',
  grok: 'grok',
  gemini: 'gemini',
  google: 'gemini',
  vertexai: 'gemini',
  'vertex-ai': 'gemini',
  antigravity: 'antigravity',
  tavily: 'tavily',
  exa: 'exa',
  apify: 'apify',
  scrapecreators: 'scrapecreators',
  serper: 'serper',
  brightdata: 'brightdata',
  'bright-data': 'brightdata',
  typesafe: 'typesafe',
  jev: 'typesafe',
  higgsfield: 'higgsfield',
  'higgsfield-plan': 'higgsfieldplan',
  higgsfieldplan: 'higgsfieldplan',
  raycast: 'raycast',
  elevenlabs: 'elevenlabs',
  eleven: 'elevenlabs',
  fishaudio: 'fishaudio',
  'fish-audio': 'fishaudio',
  fish: 'fishaudio',
  kieai: 'kieai',
  'kie-ai': 'kieai',
  'kie.ai': 'kieai',
  kie: 'kieai',
  scaledown: 'scaledown',
  'scale-down': 'scaledown',
  custom: 'custom',
  customendpoint: 'custom',
  'custom-endpoint': 'custom',
  custom_endpoint: 'custom',
};

/**
 * Multi-account ids: `openai:work` / `codex:2` inherit the logo, accent and
 * template of `openai` / `codex`. The base id is everything before the first
 * colon; an id without one is its own base.
 */
export function baseProviderId(id: string): string {
  return id.split(':')[0] ?? id;
}

/** The account slug after the colon (`openai:work` -> `work`), or null. */
export function accountSlug(id: string): string | null {
  const index = id.indexOf(':');
  if (index === -1) return null;
  const slug = id.slice(index + 1).trim();
  return slug || null;
}

/** `/a slug/`-style key for an account name: lowercase, dashes, no empties. */
export function accountIdSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalize(id: string): string {
  return id.trim().toLowerCase().replace(/_/g, '-');
}

/** The brand key for a provider id, ignoring any `:account` suffix. */
export function providerKey(id: string): ProviderKey {
  const key = normalize(baseProviderId(id));
  return ALIASES[key] ?? ALIASES[key.replace(/-/g, '')] ?? 'custom';
}

function pretty(id: string): string {
  const text = id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
  return text || 'Custom';
}

/** Provider brand: canonical name and the signature accent color. */
export function brandFor(id: string): ProviderBrand {
  const key = providerKey(id);
  const brand = BRANDS[key];
  const base = normalize(baseProviderId(id));
  if (key === 'custom' && base !== 'custom' && base !== 'custom-endpoint' && base !== 'customendpoint' && base !== 'custom_endpoint') {
    return { ...brand, name: pretty(baseProviderId(id)) };
  }
  return brand;
}

/**
 * The display name for a provider. A snapshot written before the Anthropic
 * rename still carries the legacy `Claude Platform` label, so map it forward
 * without touching the provider id or the stored row.
 */
export function providerDisplayName(id: string, label: string | null | undefined): string {
  const key = providerKey(id);
  if (key === 'claudeplatform' && (label ?? '').trim() === 'Claude Platform') return BRANDS.claudeplatform.name;
  return label ?? '';
}

const OPENAI =
  'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.0201-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z';

const CODEX =
  'M9.064 3.344a4.578 4.578 0 0 1 2.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 0 0 .043 0 4.55 4.55 0 0 1 3.046.275l.047.022.116.057a4.581 4.581 0 0 1 2.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 0 1-.134 1.223.123.123 0 0 0 .03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 0 1-2.201 1.388.123.123 0 0 0-.081.076c-.191.551-.383 1.023-.74 1.494-.899 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 0 0-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 0 1-1.945-.466 4.544 4.544 0 0 1-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 0 1-.37-.961 4.582 4.582 0 0 1-.014-2.298.124.124 0 0 0 .006-.056.085.085 0 0 0-.027-.048 4.467 4.467 0 0 1-1.034-1.651 3.896 3.896 0 0 1-.251-1.192 5.189 5.189 0 0 1 .141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 0 0 .065-.066 4.51 4.51 0 0 1 .829-1.615 4.535 4.535 0 0 1 1.837-1.387zm3.482 10.565a.637.637 0 0 0 0 1.272h3.636a.637.637 0 1 0 0-1.272h-3.636zM8.462 9.23a.637.637 0 0 0-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 1 0 1.095.649l1.454-2.455a.636.636 0 0 0 .005-.64L8.462 9.23z';

const CLAUDE =
  'M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 0 1-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z';

const OPENROUTER =
  'M16.778 1.844v1.919q-.569-.026-1.138-.032-.708-.008-1.415.037c-1.93.126-4.023.728-6.149 2.237-2.911 2.066-2.731 1.95-4.14 2.75-.396.223-1.342.574-2.185.798-.841.225-1.753.333-1.751.333v4.229s.768.108 1.61.333c.842.224 1.789.575 2.185.799 1.41.798 1.228.683 4.14 2.75 2.126 1.509 4.22 2.11 6.148 2.236.88.058 1.716.041 2.555.005v1.918l7.222-4.168-7.222-4.17v2.176c-.86.038-1.611.065-2.278.021-1.364-.09-2.417-.357-3.979-1.465-2.244-1.593-2.866-2.027-3.68-2.508.889-.518 1.449-.906 3.822-2.59 1.56-1.109 2.614-1.377 3.978-1.466.667-.044 1.418-.017 2.278.02v2.176L24 6.014Z';

const DEEPSEEK =
  'M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45';

const GROK =
  'M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 0 0-1.829-1A8.975 8.975 0 0 0 5.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815';

const REFUSELESS =
  'M12 12c1.6-2.9 3.25-4.5 5.15-4.5a4.5 4.5 0 0 1 0 9c-1.9 0-3.55-1.6-5.15-4.5Zm0 0C10.4 9.1 8.75 7.5 6.85 7.5a4.5 4.5 0 0 0 0 9c1.9 0 3.55-1.6 5.15-4.5Z';

const CURSOR =
  'M22.106 5.68L12.5.135a.998.998 0 0 0-.998 0L1.893 5.68a.84.84 0 0 0-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 0 0 .998 0l9.608-5.547a.84.84 0 0 0 .42-.727V6.407a.84.84 0 0 0-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 0 0-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z';

const GEMINI =
  'M20.616 10.835a14.147 14.147 0 0 1-4.45-3.001 14.111 14.111 0 0 1-3.678-6.452.503.503 0 0 0-.975 0 14.134 14.134 0 0 1-3.679 6.452 14.155 14.155 0 0 1-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 0 0 0 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 0 1 4.45 3.001 14.112 14.112 0 0 1 3.679 6.453.502.502 0 0 0 .975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 0 1 3.001-4.45 14.113 14.113 0 0 1 6.453-3.678.503.503 0 0 0 0-.975 13.245 13.245 0 0 1-2.003-.678z';

const COMMANDCODE =
  'M38 38H27C20.925 38 16 33.075 16 27C16 20.925 20.925 16 27 16C33.075 16 38 20.925 38 27V73C38 79.075 33.075 84 27 84C20.925 84 16 79.075 16 73C16 66.925 20.925 62 27 62H73C79.075 62 84 66.925 84 73C84 79.075 79.075 84 73 84C66.925 84 62 79.075 62 73V27C62 20.925 66.925 16 73 16C79.075 16 84 20.925 84 27C84 33.075 79.075 38 73 38H38V62';

const OPENCODE =
  'M0 6h24v30H0V6ZM6 12h12v18H6V12ZM30 6h24v30H30V6ZM36 12h12v18H36V12Z';

const OPENDESIGN_RING =
  'M292.716 112.374C392.751 112.374 473.845 193.468 473.845 293.503C473.845 393.538 392.751 474.632 292.716 474.632H135.685C122.347 474.632 111.587 463.874 111.587 450.536C111.587 410.139 111.587 329.633 111.587 293.503C111.587 193.468 192.681 112.374 292.716 112.374ZM292.716 148.6C212.689 148.6 147.813 213.476 147.813 293.504C147.813 373.532 212.689 438.407 292.716 438.407C372.744 438.407 437.619 373.532 437.619 293.504C437.619 213.476 372.744 148.6 292.716 148.6Z';

const OPENDESIGN_ARROW =
  'M281.618 378.232L226.395 232.908C224.608 228.205 229.201 223.594 233.873 225.402L379.265 281.651C385.249 283.966 383.6 292.898 377.189 292.898H292.803V376.155C292.803 382.61 283.91 384.262 281.618 378.232Z';

const CUSTOM =
  'M8.5 3.5 3 12l5.5 8.5h3L6 12l5.5-8.5h-3Zm7 0L21 12l-5.5 8.5h3L24 12l-5.5-8.5h-3Z';

/* ---------- Added provider marks (search, scraping, agent clusters) ---------- */

/* Tavily: a search ring around a four-point spark, drawn as strokes. */
const TAVILY =
  'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm5.6 10.1 5 5M10.5 7.6l1.1 2.9 2.9 1.1-2.9 1.1-1.1 2.9-1.1-2.9L7.6 11.6l2.9-1.1Z';

/* Exa: three ascending bars rising from a base line, filled. */
const EXA =
  'M4 19V13.6a1 1 0 0 1 1-1h1.6a1 1 0 0 1 1 1V19Zm6.2 0V9.6a1 1 0 0 1 1-1h1.6a1 1 0 0 1 1 1V19Zm6.2 0V5.6a1 1 0 0 1 1-1H19a1 1 0 0 1 1 1V19Z';

/* Apify: a hexagon shell with an inner chevron, filled. */
const APIFY =
  'M12 2.6 20.6 7.3v9.4L12 21.4 3.4 16.7V7.3Zm0 4.1L7.4 14.9h3.1l1.5-2.7 1.5 2.7h3.1Z';

/* ScrapeCreators: three stacked plates, offset, filled. */
const SCRAPECREATORS =
  'M12 3 21 7.4l-9 4.4-9-4.4Zm0 6.2 6.4 3.1L21 11l-9 4.4L3 11l2.6-1.7Zm0 5.4 6.4 3.1L21 16.4l-9 4.4-9-4.4 2.6-1.3Z';

/* Serper: a magnifier over a small plus, strokes. */
const SERPER =
  'M10.5 3.8a6.7 6.7 0 1 0 0 13.4 6.7 6.7 0 0 0 0-13.4Zm5.7 10.4 4.9 4.9M10.5 7.2v6.6M7.2 10.5h6.6';

/* Bright Data: a globe with a signal dot, strokes. */
const BRIGHTDATA =
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 0c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18M3.4 12h17.2M4.6 7.4h14.8M4.6 16.6h14.8';

/* JEV (TypeSafe): a shield with a check, strokes. */
const TYPESAFE =
  'M12 3 5 5.8v5c0 4.3 2.9 8.2 7 9.4 4.1-1.2 7-5.1 7-9.4v-5ZM8.6 12l2.4 2.4 4.4-4.6';

/* Higgsfield: a three-line field with a rising pulse, strokes. */
const HIGGSFIELD =
  'M3 9.2c1.8 0 1.8-2 3.6-2s1.8 2 3.6 2 1.8-2 3.6-2 1.8 2 3.6 2 1.8-2 3.6-2M3 14.8c1.8 0 1.8-2 3.6-2s1.8 2 3.6 2 1.8-2 3.6-2 1.8 2 3.6 2 1.8-2 3.6-2M12 3.4v3.6';

/* Higgsfield Plan: the same field, closed by an allowance tick above it. */
const HIGGSFIELD_PLAN = `${HIGGSFIELD}M8.4 5.4h7.2`;

/* Raycast Plan: a diamond loaned from the Raycast latch, strokes. */
const RAYCAST =
  'M12 3.2 20.8 12 12 20.8 3.2 12Zm0 3.6L6.8 12l5.2 5.2 5.2-5.2Z';

/* Antigravity: an upward chevron with a floating dot beneath, strokes. */
const ANTIGRAVITY =
  'M5 13.5 12 6.5l7 7M12 10.5v7.5';

/* ElevenLabs: the three-bar "II" waveform, fill. */
const ELEVENLABS =
  'M5.2 4.6h3.4v14.8H5.2Zm5.1 0h3.4v14.8h-3.4Zm5.1 0h3.4v14.8h-3.4Z';

/* Fish Audio: a fish silhouette with a tail fin and eye, fill. */
const FISHAUDIO =
  'M2.2 12c2.6-3.5 5.8-5.3 9.5-5.3 3.4 0 6 1.3 8 3.9l2.1-2.3v7.4l-2.1-2.3c-2 2.6-4.6 3.9-8 3.9-3.7 0-6.9-1.8-9.5-5.3Zm13.4-.9a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z';

/* KIE AI: geometric K paired with a four-point spark, strokes. */
const KIEAI =
  'M4.5 4.5v15M4.5 12l6.5-6.5M7.2 9.8l4.8 9.2M17 4.5l1.2 3.3 3.3 1.2-3.3 1.2L17 13.5l-1.2-3.3-3.3-1.2 3.3-1.2Z';

/* ScaleDown: three descending bars under a compression arrow, fill. */
const SCALEDOWN =
  'M4 4.4h16v2.2H4Zm3 4h10v2.2H7Zm3 4h4v2.2h-4Zm-1.4 5.2h1.9v2.7h2.2l-3.2 2.6-3.2-2.6h2.3Z';

function markSvg(
  body: string,
  size: number,
  opts: { viewBox?: string; stroke?: boolean; strokeWidth?: number } = {},
): Html {
  const viewBox = opts.viewBox ?? '0 0 24 24';
  const paint = opts.stroke
    ? `fill="none" stroke="currentColor" stroke-width="${opts.strokeWidth ?? 2.6}" stroke-linecap="round" stroke-linejoin="round"`
    : 'fill="currentColor"';
  return raw(
    `<svg class="mark" viewBox="${viewBox}" width="${size}" height="${size}" ${paint} aria-hidden="true" focusable="false">${body}</svg>`,
  );
}

function fillMark(body: string, size: number, viewBox?: string): Html {
  return markSvg(body, size, viewBox ? { viewBox } : {});
}

function strokeMark(body: string, size: number, opts: { viewBox?: string; strokeWidth?: number } = {}): Html {
  return markSvg(body, size, { ...opts, stroke: true });
}

/**
 * The Anthropic `A\` mark: a solid stencil A (its counter is a second subpath
 * of one evenodd path, so it reads as a hole) beside a backslash bar angled to
 * match the A's right leg. Straight polys keep it crisp at 20px, and it is
 * painted pure white so the badge never tints the logo with the accent.
 */
const ANTHROPIC_A = 'M9.00 2.00 L15.60 15.50 L13.40 15.50 L12.00 12.10 L6.00 12.10 L4.60 15.50 L2.40 15.50ZM9.00 6.40 L10.90 10.70 L7.10 10.70Z';
const ANTHROPIC_BAR = 'M17.00 2.00 L18.40 2.00 L22.80 15.50 L21.40 15.50Z';

function anthropicMark(size: number): Html {
  return raw(
    `<svg class="mark" viewBox="0 0 24 24" width="${size}" height="${size}" fill="#FFFFFF" aria-hidden="true" focusable="false"><path fill-rule="evenodd" clip-rule="evenodd" d="${ANTHROPIC_A}"/><path d="${ANTHROPIC_BAR}"/></svg>`,
  );
}

/** Crisp monochrome provider mark that inherits `currentColor`. */
export function providerMark(key: ProviderKey, size = 20): Html {
  switch (key) {
    case 'openai':
      return fillMark(`<path d="${OPENAI}"/>`, size);
    case 'codex':
      return fillMark(`<path d="${CODEX}"/>`, size);
    case 'claude':
      return fillMark(`<path d="${CLAUDE}"/>`, size);
    case 'claudeplatform':
      return anthropicMark(size);
    case 'openrouter':
      return fillMark(`<path d="${OPENROUTER}"/>`, size);
    case 'deepseek':
      return fillMark(`<path d="${DEEPSEEK}"/>`, size);
    case 'grok':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${GROK}"/>`, size);
    case 'cursor':
      return fillMark(`<path d="${CURSOR}"/>`, size);
    case 'gemini':
      return fillMark(`<path d="${GEMINI}"/>`, size);
    case 'refuseless':
      return strokeMark(`<path d="${REFUSELESS}"/>`, size, { strokeWidth: 2.6 });
    case 'commandcode':
      return strokeMark(`<path d="${COMMANDCODE}"/>`, size, { viewBox: '0 0 100 100', strokeWidth: 9 });
    case 'opencode':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${OPENCODE}"/>`, size, '0 0 54 42');
    case 'opendesign':
      return fillMark(
        `<path fill-rule="evenodd" clip-rule="evenodd" d="${OPENDESIGN_RING}"/><path d="${OPENDESIGN_ARROW}"/>`,
        size,
        '100 100 385 385',
      );
    case 'antigravity':
      return strokeMark(`<path d="${ANTIGRAVITY}"/>`, size, { strokeWidth: 2.4 });
    case 'tavily':
      return strokeMark(`<path d="${TAVILY}"/>`, size, { strokeWidth: 2.1 });
    case 'exa':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${EXA}"/>`, size);
    case 'apify':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${APIFY}"/>`, size);
    case 'scrapecreators':
      return fillMark(`<path d="${SCRAPECREATORS}"/>`, size);
    case 'serper':
      return strokeMark(`<path d="${SERPER}"/>`, size, { strokeWidth: 2.1 });
    case 'brightdata':
      return strokeMark(`<path d="${BRIGHTDATA}"/>`, size, { strokeWidth: 1.8 });
    case 'typesafe':
      return strokeMark(`<path d="${TYPESAFE}"/>`, size, { strokeWidth: 2 });
    case 'higgsfield':
      return strokeMark(`<path d="${HIGGSFIELD}"/>`, size, { strokeWidth: 2 });
    case 'higgsfieldplan':
      return strokeMark(`<path d="${HIGGSFIELD_PLAN}"/>`, size, { strokeWidth: 2 });
    case 'raycast':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${RAYCAST}"/>`, size);
    case 'elevenlabs':
      return fillMark(`<path d="${ELEVENLABS}"/>`, size);
    case 'fishaudio':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${FISHAUDIO}"/>`, size);
    case 'kieai':
      return strokeMark(`<path d="${KIEAI}"/>`, size, { strokeWidth: 2.1 });
    case 'scaledown':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${SCALEDOWN}"/>`, size);
    case 'custom':
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${CUSTOM}"/><circle cx="12" cy="12" r="1.75"/>`, size);
    default:
      return fillMark(`<path fill-rule="evenodd" clip-rule="evenodd" d="${CUSTOM}"/><circle cx="12" cy="12" r="1.75"/>`, size);
  }
}
