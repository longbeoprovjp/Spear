// Spear: link safety. Before an external link opens, look for common tricks here in the app,
// then ask our own server whether the site is on a known phishing list (spear-api downloads
// the lists, so clicked links never go to a third party). No check can prove a link is safe;
// this catches known-bad sites and the usual disguises.
import type { ClientContext as MatrixClient } from '../../../client/context';

export type LinkVerdict = {
  url: string;
  host: string;
  reasons: string[];
  /** Hard stop (e.g. javascript: links): no "Open anyway". */
  blocked?: boolean;
};

const SHORTENERS = new Set([
  'bit.ly', 'tinyurl.com', 't.co', 'is.gd', 'cutt.ly', 'rebrand.ly', 'ow.ly', 'shorturl.at',
  'tiny.cc', 'rb.gy', 's.id', 'buff.ly', 'v.gd', 'shorturl.gg', 'tinyurl.ph', 'qrco.de', 'lnkd.in',
]);

const RISKY_FILES =
  /\.(exe|msi|scr|bat|cmd|com|ps1|vbs|vbe|jse?|jar|apk|xapk|dmg|pkg|iso|img|lnk|hta|reg|cpl|msix|appx|appimage|deb|rpm|sh)$/i;

// Brands often faked in gaming/social scams, and the domains that really belong to them.
const BRANDS: Record<string, string[]> = {
  discord: ['discord.com', 'discord.gg', 'discordapp.com', 'discordapp.net', 'discord.media', 'discord.new'],
  steam: ['steampowered.com', 'steamcommunity.com', 'steamstatic.com', 'steamchina.com', 'steamgames.com'],
  steamcommunity: ['steamcommunity.com'],
  steampowered: ['steampowered.com'],
  paypal: ['paypal.com', 'paypal.me'],
  roblox: ['roblox.com', 'rbxcdn.com'],
  epicgames: ['epicgames.com'],
  netflix: ['netflix.com'],
  microsoft: ['microsoft.com'],
  apple: ['apple.com'],
  icloud: ['icloud.com'],
  instagram: ['instagram.com'],
  facebook: ['facebook.com'],
  google: ['google.com', 'googleusercontent.com', 'googleapis.com'],
  github: ['github.com', 'github.io', 'githubusercontent.com'],
  twitch: ['twitch.tv'],
  amazon: ['amazon.com'],
  minecraft: ['minecraft.net'],
  riotgames: ['riotgames.com'],
};
const OFFICIAL = new Set(Object.values(BRANDS).flat());
// Close misspellings of these are flagged too (steamcommunlty.com, dlscord.com, paypa1.com).
const LOOKALIKE_TARGETS = [
  'discord.com', 'discordapp.com', 'steamcommunity.com', 'steampowered.com', 'paypal.com',
  'roblox.com', 'epicgames.com', 'netflix.com', 'microsoft.com', 'instagram.com',
  'facebook.com', 'riotgames.com', 'minecraft.net',
];

/** Roughly the registrable domain: last two labels, or three for co.uk / com.au style names. */
function baseDomain(host: string): string {
  const labels = host.split('.');
  const tld = labels[labels.length - 1] ?? '';
  const sld = labels[labels.length - 2] ?? '';
  const n = tld.length === 2 && ['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or'].includes(sld) ? 3 : 2;
  return labels.slice(-n).join('.');
}
/** amazon.de, google.co.uk: a brand's own country sites. */
const isCountrySite = (base: string, brand: string) =>
  base.split('.')[0] === brand && /\.[a-z]{2}$/.test(base);

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Part of an address without its %20 and the like; as it is when that isn't valid ("100%"). */
export const readable = (path: string): string => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/** Checks that need no network. */
export function inspectLink(href: string): LinkVerdict {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return { url: href, host: '', reasons: ["This isn't a valid web address."], blocked: true };
  }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const reasons: string[] = [];

  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { url: href, host, reasons: [`"${u.protocol}" links can run code or open files directly.`], blocked: true };
  }
  if (u.protocol === 'http:') reasons.push("The connection isn't encrypted (http, not https).");
  if (u.username || u.password) {
    reasons.push('The address hides its real destination with an "@". The site is actually ' + host + '.');
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) {
    reasons.push('It points to a raw IP address instead of a site name.');
  }
  if (host.split('.').some((label) => label.startsWith('xn--'))) {
    reasons.push('The site name uses look-alike characters from other alphabets (e.g. Cyrillic "а" instead of "a").');
  }
  if (SHORTENERS.has(host) || SHORTENERS.has(baseDomain(host))) {
    reasons.push("It's a shortened link, so you can't see where it really goes.");
  }
  const file = readable(u.pathname).split('/').pop() ?? '';
  if (RISKY_FILES.test(file)) {
    reasons.push(`It downloads a program or installer ("${file}"). Only open it if you trust the sender and expected this file.`);
  }

  const base = baseDomain(host);
  if (!OFFICIAL.has(base)) {
    const tokens = host.split(/[.-]/);
    const brand = Object.keys(BRANDS).find((b) => tokens.includes(b));
    if (brand && isCountrySite(base, brand)) {
      // e.g. amazon.de: fine
    } else if (brand) {
      reasons.push(
        `It uses the name "${brand}" but isn't an official ${brand} site (those are ${BRANDS[brand].join(', ')}).`
      );
    } else {
      const lookalike = LOOKALIKE_TARGETS.find((d) => {
        const dist = editDistance(base, d);
        return dist > 0 && dist <= (d.length >= 14 ? 2 : 1);
      });
      if (lookalike) reasons.push(`"${base}" looks like a misspelling of "${lookalike}".`);
    }
  }

  return { url: href, host, reasons };
}

/** Asks spear-api whether the link is on a known phishing list. Undefined = couldn't check. */
export async function checkLinkOnServer(mx: MatrixClient, href: string): Promise<string | undefined> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 3000);
  try {
    const res = await fetch(`/api/links/check?url=${encodeURIComponent(href)}`, {
      headers: { Authorization: `Bearer ${mx.session.accessToken ?? ''}` },
      signal: ctl.signal,
    });
    if (!res.ok) return undefined;
    const body = await res.json();
    return body.listed ? String(body.reason || 'This site is on a known phishing list.') : '';
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Links this guard should leave alone: same site, Matrix mentions, mail/magnet links. */
export function isGuardedLink(a: HTMLAnchorElement): boolean {
  const href = a.getAttribute('href');
  if (!href || href.startsWith('#')) return false;
  if (a.hasAttribute('data-mention-id') || a.hasAttribute('download')) return false;
  let u: URL;
  try {
    u = new URL(a.href, window.location.href);
  } catch {
    return true;
  }
  if (u.origin === window.location.origin) return false;
  if (u.protocol === 'mailto:' || u.protocol === 'magnet:' || u.protocol === 'blob:') return false;
  if (u.hostname === 'matrix.to') return false; // Cinny opens these inside the app
  return true;
}
