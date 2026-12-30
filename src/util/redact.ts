/**
 * Secret redaction for tool output.
 *
 * Three layers, because no single one is enough:
 *  1. Names  – values whose key looks sensitive (PASSWORD, *_KEY, OIDC_CLIENT_ID, ...)
 *  2. Shape  – values that look like generated tokens, whatever they are called
 *  3. Values – secrets found in any service's env are masked wherever they show up
 *              (logs, exec output, Traefik config)
 */

import { getDockerClient } from '../docker/client.js';

export const MASK = '[REDACTED]';

/** Matched anywhere in the name once separators are removed and it is lowercased. */
const SENSITIVE_SUBSTRINGS = [
  'password', 'passwd', 'passphrase', 'secret', 'token', 'apikey', 'privatekey',
  'credential', 'webhook', 'clientid', 'allowedsubjects',
];

/** Matched as a whole word, so KEY matches API_KEY but not KEYCLOAK_HOST. */
const SENSITIVE_WORDS = new Set([
  'pass', 'pwd', 'pw', 'key', 'keys', 'pin', 'salt', 'dsn', 'jwt', 'cookie', 'bearer', 'authorization',
]);

function nameList(variable: string): Set<string> {
  return new Set(
    (process.env[variable] ?? '')
      .split(',')
      .map(n => n.trim().toLowerCase())
      .filter(Boolean),
  );
}

const alwaysMask = nameList('REDACT_EXTRA_NAMES');
const neverMask = nameList('REDACT_IGNORE_NAMES');

export function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase();
  if (alwaysMask.has(lower)) return true;
  // PWD/OLDPWD are the shell's working directory
  if (neverMask.has(lower) || name === 'PWD' || name === 'OLDPWD') return false;

  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const joined = words.join('');

  return (
    SENSITIVE_SUBSTRINGS.some(s => joined.includes(s)) ||
    words.some(w => SENSITIVE_WORDS.has(w)) ||
    words[words.length - 1] === 'auth'
  );
}

/** Values that carry no secret even under a sensitive name. */
function isHarmless(name: string, value: string): boolean {
  if (/^(true|false|yes|no|on|off|null|none)?$/i.test(value)) return true;
  // Docker secrets convention: FOO_FILE=/run/secrets/foo
  return /file$/i.test(name) && value.startsWith('/');
}

function looksLikeToken(value: string): boolean {
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return true; // UUID
  if (/^[a-z]{4}(-[a-z]{4}){3}$/.test(value)) return true; // Apple app-specific password
  if (/\$(apr1|2[aby]|5|6)\$|\{SHA\}/.test(value)) return true; // htpasswd hash
  if (/(^|,)[^:,]+:[^:]*:[0-9a-f]{32}(,|$)/i.test(value)) return true; // htdigest entry
  if (value.startsWith('/') || !/^[\w+/=.~-]{20,}$/.test(value)) return false;
  if (!/\d/.test(value)) return false;
  return (/[a-z]/.test(value) && /[A-Z]/.test(value)) || /^[a-z0-9]{24,}$/i.test(value);
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Secret parts of a value that should otherwise stay readable, e.g. a URL. */
function secretUrlParts(value: string): string[] {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:([^\s/]*)@)?[^\s/?#]*([^\s?#]*)(?:\?([^\s#]*))?/i.exec(value);
  if (!match) return [];
  const [, userInfo = '', path = '', query = ''] = match;
  const colon = userInfo.indexOf(':');
  const password = colon === -1 ? userInfo : userInfo.slice(colon + 1);
  const params = query.split('&').flatMap(param => {
    const [name, val] = splitEnv(param);
    if (neverMask.has(name.toLowerCase()) || isHarmless(name, val)) return [];
    return isSensitiveName(name) || looksLikeToken(decode(val)) ? [val] : [];
  });
  return [password, ...path.split('/').filter(looksLikeToken), ...params].filter(Boolean);
}

/** Generated token in running text. Stricter than looksLikeToken, to spare IDs and digests. */
function isTokenInText(word: string): boolean {
  return /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d.*\d/.test(word);
}

/**
 * Base64 with + or /, which also matches file and URL paths. Random text switches
 * between lower case, upper case and digits far more often than words do.
 */
function isBase64InText(word: string): boolean {
  if (!/[+/]/.test(word) || word.startsWith('/') || !isTokenInText(word)) return false;
  const kind = (c = '') => (/[a-z]/.test(c) ? 'a' : /[A-Z]/.test(c) ? 'A' : /\d/.test(c) ? '0' : '');
  const pairs = [...word]
    .map((c, i) => [kind(c), kind(word[i + 1])])
    .filter(([a, b]) => a && b);
  return pairs.filter(([a, b]) => a !== b).length / pairs.length >= 0.35;
}

function isBasicCredential(value: string): boolean {
  return Buffer.from(value, 'base64').toString('utf8').includes(':');
}

function splitEnv(entry: string): [string, string] {
  const i = entry.indexOf('=');
  return i === -1 ? [entry, ''] : [entry.slice(0, i), entry.slice(i + 1)];
}

/** Extract the secret values from a list of NAME=value entries. */
export function secretsFromEnv(env: readonly string[]): string[] {
  const found = new Set<string>();
  for (const entry of env) {
    const [name, value] = splitEnv(entry);
    if (neverMask.has(name.toLowerCase()) || isHarmless(name, value)) continue;
    const secrets = secretUrlParts(value).flatMap(part => [part, decode(part)]);
    if (isSensitiveName(name) || looksLikeToken(value)) secrets.push(value);
    for (const secret of secrets) {
      // Short or plain-word values ("teslamate") would also mask ordinary text
      if (secret.length < 8 || (/^[a-z]+$/i.test(secret) && secret.length < 16)) continue;
      found.add(secret);
      found.add(encodeURIComponent(secret));
    }
  }
  // Longest first, so a secret containing another one is masked completely
  return [...found].sort((a, b) => b.length - a.length);
}

interface SpecWithEnv {
  TaskTemplate?: { ContainerSpec?: { Env?: string[] } };
}

/**
 * Secret values used by any Swarm service, including each service's previous spec
 * so recently rotated values are still masked in old logs.
 * Errors propagate on purpose: no redaction list means no output.
 */
export async function loadKnownSecrets(): Promise<string[]> {
  const services = await getDockerClient().listServices();
  return secretsFromEnv(
    services.flatMap(svc => {
      const { Spec, PreviousSpec } = svc as { Spec?: SpecWithEnv; PreviousSpec?: SpecWithEnv };
      return [Spec, PreviousSpec].flatMap(s => s?.TaskTemplate?.ContainerSpec?.Env ?? []);
    }),
  );
}

/** Mask NAME=value where NAME is sensitive. */
function redactAssignments(text: string): string {
  const assignment = /([\w.-]{1,80})=/g;
  const valueAt = /"(?:[^"\\]|\\.)*"|'[^']*'|\S+/y;
  const untilDouble = /(?:[^"\\]|\\.)+/y;
  const untilSingle = /[^']+/y;
  let out = '';
  let last = 0;
  for (let m = assignment.exec(text); m; m = assignment.exec(text)) {
    const name = m[1] ?? '';
    if (!isSensitiveName(name)) continue;
    // "--password=a b": the quotes surround the whole assignment
    const quote = text[m.index - 1];
    const pattern = quote === '"' ? untilDouble : quote === "'" ? untilSingle : valueAt;
    pattern.lastIndex = assignment.lastIndex;
    const value = pattern.exec(text)?.[0];
    if (!value || isHarmless(name, value)) continue;
    out += text.slice(last, assignment.lastIndex) + MASK;
    last = assignment.lastIndex = pattern.lastIndex;
  }
  return out + text.slice(last);
}

/** Mask token-shaped path segments, query values and fragment parts in a URL. */
function redactUrlTokens(url: string): string {
  const [, path = '', query = '', fragment = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(url) ?? [];
  const mask = (part: string) => (looksLikeToken(decode(part)) ? MASK : part);
  const maskParts = (text: string) => text.split(/([/?#&=;])/).map(mask).join('');
  const maskedQuery = query
    .split(/([?&;])/)
    .map(param => {
      const eq = param.indexOf('=');
      return param.slice(0, eq + 1) + mask(param.slice(eq + 1));
    })
    .join('');
  return maskParts(path) + maskedQuery + maskParts(fragment);
}

/** Redact free text such as logs and command output. */
export function redactText(text: string, known: readonly string[] = []): string {
  let out = text;
  for (const secret of known) out = out.replaceAll(secret, MASK);

  out = out
    .replace(
      /-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g,
      MASK,
    )
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, MASK) // JWT
    // Digest credentials are a list of parameters with several quoting styles: mask the whole line
    .replace(
      /\b(Digest)\s+(?=(?:username\*?|userhash|realm|nonce|uri|response|algorithm|opaque|qop|cnonce|nc)\s{0,8}=).*/gi,
      `$1 ${MASK}`,
    )
    // htdigest entry, user:realm:hash
    .replace(/([^\s:,"']{1,64}:[^:\n]*:)[0-9a-f]{32}(?![\w-])/gi, `$1${MASK}`)
    .replace(
      /\b(authorization\W{1,5})(?:(?:basic|bearer|digest|token)\s+)?[^\s"']+/gi,
      `$1${MASK}`,
    )
    .replace(/\b(Bearer)\s+(?:(?=\S*\d)[\w.~+/=-]{8,}|[\w.~+/=-]{16,})/gi, `$1 ${MASK}`)
    .replace(/\b(Basic)\s+([\w+/=-]{4,})/gi, (all, scheme, value) =>
      isBasicCredential(value) ? `${scheme} ${MASK}` : all,
    )
    .replace(/\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"']*@/gi, `$1${MASK}@`)
    // Tokens in URL paths and query values, e.g. ping and webhook URLs
    .replace(/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>]+/gi, redactUrlTokens)
    // --password value
    .replace(
      /(^|\s)(--?)([\w.-]{1,80})([ \t]+)("(?:[^"\\]|\\.)*"|'[^']*'|\S+)/g,
      (all, pre, dashes, name, sep) =>
        isSensitiveName(name) ? `${pre}${dashes}${name}${sep}${MASK}` : all,
    )
    // NAME=value on its own line (env output); the value may contain spaces
    .replace(/^((?:export )?)([A-Z][A-Z0-9_]{0,80})=(.+)$/gm, (all, pre, name, value) =>
      isSensitiveName(name) && !isHarmless(name, value) ? `${pre}${name}=${MASK}` : all,
    )
    // "name": "value"
    .replace(/"([\w.-]{1,80})"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g, (all, name, sep, value) =>
      isSensitiveName(name) && !isHarmless(name, value) ? `"${name}"${sep}"${MASK}"` : all,
    )
    // "name": 1234
    .replace(/"([\w.-]{1,80})"(\s*:\s*)-?\d[\d.eE+-]*/g, (all, name, sep) =>
      isSensitiveName(name) ? `"${name}"${sep}"${MASK}"` : all,
    )
    // name: value on its own line (YAML, HTTP headers)
    .replace(/^([ \t-]*["']?)([\w.-]{1,80})(["']?:[ \t]+)(\S.*)$/gm, (all, pre, name, sep, value) =>
      isSensitiveName(name) && !isHarmless(name, value) && !/^[[{]/.test(value)
        ? `${pre}${name}${sep}${MASK}`
        : all,
    );

  return redactAssignments(out)
    // Base64 first, or a long run between separators would hide the rest of the token
    .replace(/[\w+/-]{20,}={0,2}/g, word => (isBase64InText(word) ? MASK : word))
    .replace(/[\w-]{20,}/g, word => (isTokenInText(word) ? MASK : word));
}

/** Redact a command's arguments one by one, so values keep their boundaries. */
export function redactArgs(args: readonly string[], known: readonly string[] = []): string[] {
  return args.map((arg, i) => {
    // The value may be two arguments: --token Bearer <token>
    const hasScheme = /^(bearer|basic|digest)$/i.test(args[i - 1] ?? '');
    const isValueOf = (candidate = '') => {
      const option = /^--?([\w.-]+)$/.exec(candidate)?.[1];
      return option !== undefined && isSensitiveName(option);
    };
    if (isValueOf(args[i - 1]) || (hasScheme && isValueOf(args[i - 2]))) return MASK;
    const [name, value] = splitEnv(arg);
    if (value && /^[\w.-]+$/.test(name) && isSensitiveName(name) && !isHarmless(name, value)) {
      return `${name}=${MASK}`;
    }
    return redactText(arg, known);
  });
}

function redactValue(name: string, value: string, known: readonly string[]): string {
  if (neverMask.has(name.toLowerCase()) || isHarmless(name, value)) return value;
  if (isSensitiveName(name) || looksLikeToken(value)) return MASK;
  let out = value;
  for (const part of secretUrlParts(value)) out = out.replaceAll(part, MASK);
  return redactText(out, known);
}

/** Redact NAME=value entries; names are always kept. */
export function redactEnv(
  env: readonly string[] | undefined,
  known: readonly string[] = [],
): string[] | undefined {
  return env?.map(entry => {
    if (!entry.includes('=')) return entry;
    const [name, value] = splitEnv(entry);
    return `${name}=${redactValue(name, value, known)}`;
  });
}

/**
 * Redact every string in a JSON-like structure, using the nearest key as its name.
 * Only the last part of a dotted key counts, so a Traefik router called
 * "my-token-app" does not hide its own routing labels. The REDACT_*_NAMES
 * overrides also match the full key.
 */
export function redactDeep(value: unknown, known: readonly string[] = [], key = ''): unknown {
  if (typeof value === 'string') return redactValue(key, value, known);
  if (typeof value === 'number') {
    const text = String(value);
    return redactValue(key, text, known) === text ? value : MASK;
  }
  if (Array.isArray(value)) return value.map(v => redactDeep(v, known, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => {
        const full = k.toLowerCase();
        const overridden = alwaysMask.has(full) || neverMask.has(full);
        return [k, redactDeep(v, known, overridden ? k : k.slice(k.lastIndexOf('.') + 1))];
      }),
    );
  }
  return value;
}
