/**
 * How secrets are shown to the browser. API keys and the proxy password never leave the server
 * in full: GET /api/settings returns masked values, and a masked value sent back means "keep the
 * saved one".
 */
export const MASK = "••••";

/** "••••1234": at most the last 4 characters, and nothing at all for short keys. */
export function maskKey(value: string): string {
  if (!value) return "";
  return value.length >= 12 ? `${MASK}${value.slice(-4)}` : MASK;
}

export const isMasked = (value: string) => value.includes(MASK);

/** The keys in one service's saved field: one per line (commas, semicolons and spaces also separate). */
export const splitKeys = (raw: string | null | undefined): string[] => [...new Set(String(raw ?? "").split(/[\s,;]+/).filter(Boolean))];

/** Each saved key of a service masked on its own line, in the saved order. */
export const maskKeyList = (raw: string | null | undefined): string => splitKeys(raw).map(maskKey).join("\n");

/**
 * A key list sent back by the settings page: masked entries keep the saved key they stand for (matched
 * by mask, in order), anything else is a new key. Returns the keys to save and which of them are new.
 */
export function resolveKeyList(value: string, savedRaw: string | null | undefined): { keys: string[]; added: string[] } {
  const saved = splitKeys(savedRaw);
  const used = new Set<number>();
  const keys: string[] = [];
  const added: string[] = [];
  for (const entry of value.split(/[\s,;]+/).filter(Boolean)) {
    if (isMasked(entry)) {
      const i = saved.findIndex((k, idx) => !used.has(idx) && maskKey(k) === entry);
      if (i >= 0) {
        used.add(i);
        keys.push(saved[i]);
      }
      continue; // a mask that matches nothing saved stands for a key removed meanwhile
    }
    if (!keys.includes(entry)) {
      keys.push(entry);
      if (!saved.includes(entry)) added.push(entry);
    }
  }
  return { keys, added };
}

/** The proxy URL with its password replaced by •••• (the user name stays visible). */
export function maskProxyUrl(value: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (!url.password) return value;
    url.password = "MASKED";
    return url.toString().replace(":MASKED@", `:${MASK}@`);
  } catch {
    return MASK;
  }
}

/**
 * The proxy URL to save when the browser sends `value`. A masked password is replaced by the
 * saved one only while the host name and user name stay the same (the port may change), so the
 * saved password is never sent to a different proxy. null: the password must be entered again.
 */
export function unmaskProxyUrl(value: string, saved: string): string | null {
  if (!isMasked(value)) return value;
  // The unreadable saved URL comes back as the bare mask: unchanged
  if (value.trim() === MASK) return saved;
  try {
    const url = new URL(value.replace(`:${MASK}@`, ":MASKED@"));
    if (url.password !== "MASKED") return null;
    const previous = new URL(saved);
    if (url.hostname !== previous.hostname || url.username !== previous.username) return null;
    url.password = previous.password;
    return url.toString();
  } catch {
    return null;
  }
}
