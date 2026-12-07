/**
 * Browser sending (WORDPRESS_SEND_FROM=browser): the admin's own WordPress username and
 * Application Password, kept only in this browser's storage (never sent to our server). Storage can
 * be unavailable (private windows): then the admin is simply asked again.
 */
export type WordPressLogin = { username: string; appPassword: string };

const KEY = "lemonn-wordpress-login";

export function readWordPressLogin(): WordPressLogin | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const login = JSON.parse(raw) as Partial<WordPressLogin>;
    return typeof login.username === "string" && typeof login.appPassword === "string"
      ? { username: login.username, appPassword: login.appPassword }
      : null;
  } catch {
    return null;
  }
}

export function saveWordPressLogin(login: WordPressLogin): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(login));
  } catch {}
}

export function forgetWordPressLogin(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
