// A browser convenience, not an identity check. Keep incomplete sessions resumable.
export function participation(key: string, isTest: boolean) {
  return {
    completed() {
      if (isTest) return false;
      try { if (localStorage.getItem(key) === '1') return true; } catch {}
      try { return document.cookie.split(';').some((part) => part.trim() === encodeURIComponent(key) + '=1'); } catch { return false; }
    },
    complete() {
      if (isTest) return;
      try { localStorage.setItem(key, '1'); } catch {}
      try { document.cookie = encodeURIComponent(key) + '=1; Max-Age=34560000; Path=/; SameSite=Lax'; } catch {}
    },
  };
}
