// HTML and text parts for queue email. The words live in the notification templates (database,
// per org and locale); this only lays them out and adds the CAN-SPAM footer to marketing mail.

export interface MarketingFooter {
  legalName?: string | null;
  postalAddress?: string | null;
  unsubscribeUrl?: string | null;
}

/** The business a guest email speaks for. Every field is data, escaped here; nothing is markup. */
export interface EmailBrand {
  name: string;
  locationName?: string | null;
  address?: string | null;
  /** https image on the deployment's own storage; anything else is left out. */
  logoUrl?: string | null;
  /** `#rrggbb`; anything else falls back to the default ink. */
  color?: string | null;
  /** Optional line from the business, shown above the footer. */
  footerNote?: string | null;
  /** Shown as "Powered by": the product's name, or null when the business hides it. */
  poweredBy?: { name: string; logoUrl?: string | null } | null;
}

/** The fixed words around a branded email, per language. */
export interface EmailChrome {
  powered: string;
  hi: (n: string) => string;
  ticket: string;
  appointment: string;
  service: string;
  ahead: string;
  wait: string;
  when: string;
  length: string;
  next: string;
  overHour: string;
  range: (low: number, high: number) => string;
  minutes: (n: number) => string;
}

export const EMAIL_CHROME: Record<string, EmailChrome> = {
  en: {
    powered: 'Powered by',
    hi: (n) => `Hi ${n},`,
    ticket: 'Open my ticket',
    appointment: 'View or change my appointment',
    service: 'Service',
    ahead: 'People ahead',
    wait: 'Estimated wait',
    when: 'When',
    length: 'Length',
    next: "You're next",
    overHour: 'Over an hour',
    range: (l, h) => `About ${l}–${h} min`,
    minutes: (n) => `${n} min`,
  },
  es: {
    powered: 'Con tecnología de',
    hi: (n) => `Hola ${n},`,
    ticket: 'Abrir mi turno',
    appointment: 'Ver o cambiar mi cita',
    service: 'Servicio',
    ahead: 'Personas antes',
    wait: 'Espera estimada',
    when: 'Cuándo',
    length: 'Duración',
    next: 'Eres el siguiente',
    overHour: 'Más de una hora',
    range: (l, h) => `Unos ${l}–${h} min`,
    minutes: (n) => `${n} min`,
  },
  de: {
    powered: 'Bereitgestellt von',
    hi: (n) => `Hallo ${n},`,
    ticket: 'Mein Ticket öffnen',
    appointment: 'Termin ansehen oder ändern',
    service: 'Leistung',
    ahead: 'Personen vor Ihnen',
    wait: 'Geschätzte Wartezeit',
    when: 'Wann',
    length: 'Dauer',
    next: 'Sie sind als Nächstes dran',
    overHour: 'Über eine Stunde',
    range: (l, h) => `Etwa ${l}–${h} Min.`,
    minutes: (n) => `${n} Min.`,
  },
  fr: {
    powered: 'Propulsé par',
    hi: (n) => `Bonjour ${n},`,
    ticket: 'Ouvrir mon ticket',
    appointment: 'Voir ou modifier mon rendez-vous',
    service: 'Service',
    ahead: 'Personnes avant vous',
    wait: 'Attente estimée',
    when: 'Quand',
    length: 'Durée',
    next: "C'est bientôt à vous",
    overHour: "Plus d'une heure",
    range: (l, h) => `Environ ${l}–${h} min`,
    minutes: (n) => `${n} min`,
  },
};

export type EmailParts =
  | { ok: true; text: string; html: string }
  | { ok: false; code: 'missing_postal_address' | 'missing_unsubscribe' };

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Only an https link may become an href; anything else is printed as text. */
function link(url: string, label = url): string {
  let safe = false;
  try {
    const u = new URL(url);
    safe = u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost');
  } catch {
    // not a URL: printed as text
  }
  return safe ? `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>` : escapeHtml(label);
}

/** Paragraphs from blank-line breaks, line breaks inside; bare http(s) URLs become links. */
function htmlBody(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split(/(https?:\/\/\S+)/)
        .map((part, i) => (i % 2 ? link(part) : escapeHtml(part)))
        .join('')
        .replace(/\n/g, '<br>'),
    )
    .map((p) => `<p>${p}</p>`)
    .join('');
}

/**
 * Lays out one message. `footer` is passed for marketing mail only: it must name a postal address
 * and an unsubscribe link, otherwise nothing is rendered and the row is dead, never sent without.
 */
export function renderEmail(input: {
  text: string;
  /** Deep link to the guest's status page. */
  url?: string;
  footer?: MarketingFooter;
  /** Branded layout: header band, heading, greeting, one button, business footer. */
  brand?: EmailBrand;
  heading?: string;
  /** The guest's first name; the greeting is left out without one. */
  guestFirstName?: string | null;
  button?: { label: string; url: string };
  /** Label and value rows under the message, already worded; empty values are left out. */
  details?: [string, string][];
  locale?: string;
}): EmailParts {
  const { footer, brand } = input;
  let text = input.text;
  let foot = '';
  if (footer) {
    const address = footer.postalAddress?.trim();
    if (!address) return { ok: false, code: 'missing_postal_address' };
    if (!footer.unsubscribeUrl) return { ok: false, code: 'missing_unsubscribe' };
    const sender = [footer.legalName?.trim(), address].filter(Boolean).join('\n');
    text += `\n\n--\n${sender}`;
    if (!text.includes(footer.unsubscribeUrl)) text += `\nUnsubscribe: ${footer.unsubscribeUrl}`;
    foot =
      `<hr><p style="color:#666;font-size:12px">${escapeHtml(sender).replace(/\n/g, '<br>')}<br>` +
      `${link(footer.unsubscribeUrl, 'Unsubscribe')}</p>`;
  }
  if (brand) return renderBranded(input, text, foot);
  const status = input.url ? `<p>${link(input.url)}</p>` : '';
  return {
    ok: true,
    text,
    html: `<!doctype html><html><body style="font-family:sans-serif">${htmlBody(input.text)}${status}${foot}</body></html>`,
  };
}

const HEX = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_COLOR = '#16201c';

/** Black or white, whichever reads better on `hex` (WCAG relative luminance). */
function onColor(hex: string): string {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]! > 0.4 ? '#16201c' : '#ffffff';
}

const httpsOnly = (u?: string | null) => (u && /^https:\/\//.test(u) ? u : null);
const clean = (v?: string | null, max = 200) =>
  (v ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, max);

function renderBranded(
  input: Parameters<typeof renderEmail>[0],
  text: string,
  foot: string,
): EmailParts {
  const brand = input.brand!;
  const chrome = EMAIL_CHROME[(input.locale ?? 'en').slice(0, 2)] ?? EMAIL_CHROME.en!;
  const color = HEX.test(brand.color ?? '') ? brand.color! : DEFAULT_COLOR;
  const ink = onColor(color);
  const name = clean(brand.name, 80);
  const where = [clean(brand.locationName, 80), clean(brand.address, 160)].filter(Boolean);
  const first = clean(input.guestFirstName, 40).split(/\s+/)[0] ?? '';
  const greeting = first ? chrome.hi(first) : '';
  const note = clean(brand.footerNote, 300);
  const logo = httpsOnly(brand.logoUrl);
  const mark = httpsOnly(brand.poweredBy?.logoUrl);
  const details = (input.details ?? [])
    .map(([k, v]): [string, string] => [clean(k, 40), clean(v, 120)])
    .filter(([k, v]) => k && v);
  const button = input.button && httpsOnly(input.button.url) ? input.button : null;

  const plain = [
    input.heading ? clean(input.heading, 120) : '',
    greeting,
    text,
    details.map(([k, v]) => `${k}: ${v}`).join('\n'),
    button ? `${clean(button.label, 60)}: ${button.url}` : '',
    [name, ...where].join('\n'),
    note,
    brand.poweredBy ? `${chrome.powered} ${brand.poweredBy.name}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const e = escapeHtml;
  const band =
    `<tr><td style="background:${color};color:${ink};padding:18px 24px">` +
    (logo
      ? `<img src="${e(logo)}" alt="" width="40" height="40" style="vertical-align:middle;border-radius:8px;margin-right:12px;background:#fff">`
      : '') +
    `<span style="vertical-align:middle"><b style="font-size:16px">${e(name)}</b>` +
    (where[0] ? `<br><span style="font-size:12px;opacity:.9">${e(where[0])}</span>` : '') +
    `</span></td></tr>`;
  const body =
    `<tr><td style="padding:24px;color:#16201c;font-size:15px;line-height:1.5">` +
    (input.heading
      ? `<p style="font-size:20px;font-weight:700;margin:0 0 12px">${e(clean(input.heading, 120))}</p>`
      : '') +
    (greeting ? `<p style="margin:0 0 12px">${e(greeting)}</p>` : '') +
    htmlBody(input.text) +
    (details.length
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;margin:0 0 4px">${details
          .map(
            ([k, v]) =>
              `<tr><td style="padding:8px 0;border-top:1px solid #e3e8e5;color:#5b6761">${e(k)}</td><td style="padding:8px 0;border-top:1px solid #e3e8e5;text-align:right;font-weight:700">${e(v)}</td></tr>`,
          )
          .join('')}</table>`
      : '') +
    (button
      ? `<p style="margin:20px 0"><a href="${e(button.url)}" style="display:block;text-align:center;background:${color};color:${ink};text-decoration:none;font-weight:700;padding:14px 18px;border-radius:6px">${e(clean(button.label, 60))}</a></p>`
      : '') +
    `<p style="font-size:12px;color:#5b6761;margin:0">${e([name, ...where].join('\n')).replace(/\n/g, '<br>')}${note ? `<br>${e(note)}` : ''}</p>` +
    `</td></tr>`;
  const poweredHtml = brand.poweredBy
    ? `<tr><td style="background:#fafbfa;border-top:1px solid #e3e8e5;padding:14px 24px;text-align:center;font-size:12px;color:#5b6761">` +
      (mark
        ? `<img src="${e(mark)}" alt="" width="18" height="18" style="vertical-align:middle;margin-right:6px">`
        : '') +
      `${e(chrome.powered)} <b>${e(brand.poweredBy.name)}</b>${foot ? `<br>${foot}` : ''}</td></tr>`
    : foot
      ? `<tr><td style="padding:14px 24px;font-size:12px;color:#5b6761">${foot}</td></tr>`
      : '';
  return {
    ok: true,
    text: plain,
    html:
      `<!doctype html><html><body style="margin:0;background:#eef1ef;font-family:Arial,Helvetica,sans-serif">` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px">` +
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:8px;overflow:hidden">` +
      `${band}${body}${poweredHtml}</table></td></tr></table></body></html>`,
  };
}

/**
 * The details table of a guest email from `api.claim_outbox`'s brand vars: the service, then for a
 * waiting visit the people ahead and the wait, for an appointment the time and the length. The wait
 * renders the database's estimate and shows nothing for states that say nothing useful in a mail.
 */
export function detailRows(
  vars: Record<string, unknown>,
  chrome: EmailChrome,
  timeZone: string | null | undefined,
  locale: string,
): [string, string][] {
  const rows: [string, string][] = [];
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  if (typeof vars.brand_service === 'string') rows.push([chrome.service, vars.brand_service]);
  const ahead = num(vars.brand_ahead);
  if (ahead !== null) rows.push([chrome.ahead, String(ahead)]);
  const eta = vars.brand_eta as
    { eta_state?: string; eta_low?: unknown; eta_high?: unknown } | undefined;
  const low = num(eta?.eta_low);
  const high = num(eta?.eta_high);
  if ((eta?.eta_state === 'ok' || eta?.eta_state === 'override') && low !== null && high !== null) {
    rows.push([chrome.wait, chrome.range(low, high)]);
  } else if (eta?.eta_state === 'next') rows.push([chrome.wait, chrome.next]);
  else if (eta?.eta_state === 'over_hour') rows.push([chrome.wait, chrome.overHour]);
  if (typeof vars.brand_when === 'string') {
    const at = new Date(vars.brand_when);
    if (!Number.isNaN(at.getTime())) {
      let label: string;
      try {
        label = new Intl.DateTimeFormat(locale, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          ...(timeZone ? { timeZone } : {}),
        }).format(at);
      } catch {
        label = at.toISOString();
      }
      rows.push([chrome.when, label]);
    }
  }
  const minutes = num(vars.brand_minutes);
  if (minutes !== null && minutes > 0) rows.push([chrome.length, chrome.minutes(minutes)]);
  return rows;
}
