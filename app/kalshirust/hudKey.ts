export const HUD_HEADER = 'x-hud-token';
const STORE = 'vitaegis-hud-token';

export function readHudToken(): string | null {
  try {
    const raw = sessionStorage.getItem(STORE);
    if (!raw) return null;
    const exp = Number(raw.split('.')[0]);
    if (!(exp > Date.now())) {
      sessionStorage.removeItem(STORE);
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function clearHudToken() {
  try {
    sessionStorage.removeItem(STORE);
  } catch {
    /* private mode */
  }
}

/** Trades the typed password for a 30 minute token; throws the server's message on a wrong one. */
export async function unlockHud(password: string): Promise<string> {
  const res = await fetch('/api/kalshirust/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const body = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!res.ok || !body.token) throw new Error(body.error || `HTTP ${res.status}`);
  try {
    sessionStorage.setItem(STORE, body.token);
  } catch {
    /* private mode */
  }
  return body.token;
}
