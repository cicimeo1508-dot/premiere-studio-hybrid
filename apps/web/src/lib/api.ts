// Dynamic API & WebSocket client for Premiere Studio Hybrid (Zero-Login Standalone + Cloud Ready).

const API_URL_KEY = "psh_api_url";
const TOKEN_KEY = "psh_auth_token";

export function getApiUrl(): string {
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem(API_URL_KEY);
    if (saved && /^https?:\/\//i.test(saved)) return saved.replace(/\/+$/, "");
    // When served directly by the embedded Desktop Agent server (port 8787), use same origin!
    if (window.location.port === "8787") return window.location.origin;
  }
  return (process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
}

export function setApiUrl(url: string) {
  if (typeof window === "undefined") return;
  const clean = String(url || "").trim().replace(/\/+$/, "");
  if (clean) window.localStorage.setItem(API_URL_KEY, clean);
  else window.localStorage.removeItem(API_URL_KEY);
}

export function getWsUrl(): string {
  const api = getApiUrl();
  return api.replace(/^http/i, "ws") + "/ws";
}

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) window.localStorage.setItem(TOKEN_KEY, token);
  else window.localStorage.removeItem(TOKEN_KEY);
}

export function previewFullUrl(urlPath?: string | null): string | null {
  if (!urlPath) return null;
  if (/^https?:\/\//i.test(urlPath)) return urlPath;
  return `${getApiUrl()}${urlPath.startsWith("/") ? "" : "/"}${urlPath}`;
}

export async function apiFetch<T = any>(endpoint: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${getApiUrl()}${endpoint}`, { ...init, headers });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Lỗi HTTP ${res.status}`);
  return json as T;
}

export function openRealtimeSocket(onMessage: (evt: { event: string; data: any }) => void): WebSocket | null {
  const token = getStoredToken();
  if (!token || typeof window === "undefined") return null;
  const ws = new WebSocket(`${getWsUrl()}?role=web&token=${encodeURIComponent(token)}`);
  ws.onmessage = (ev) => {
    try { onMessage(JSON.parse(String(ev.data))); } catch {}
  };
  return ws;
}
