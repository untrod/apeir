// Browser recovery keeps only opaque original IDs and prompt fingerprints.
// Runtime authorization and original records remain the recovery authority.
export type OriginalRequest = { id: string; fingerprint?: string; binding?: string };

export function readOriginalRequest(key: string | undefined): OriginalRequest | null {
  if (!key) return null;
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "null");
    return value && typeof value.id === "string" && /^[a-f0-9-]{36}$/.test(value.id) ? value : null;
  } catch {
    return null;
  }
}

export function rememberOriginalRequest(key: string | undefined, value: OriginalRequest | null) {
  if (!key) return;
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    // In-memory continuation is still available when browser storage is unavailable.
  }
}

export async function draftFingerprint(value: string): Promise<string | undefined> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), part => part.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}
