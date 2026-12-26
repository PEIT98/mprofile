// Use the account's existing webview session. Do not export cookies or API data.
(() => {
  if (location.origin !== 'https://www.dianxiaomi.com') return;
  const accountKey = __MPROFILE_ACCOUNT_KEY__;
  const ticket = __MPROFILE_BACKGROUND__;
  const background = Boolean(ticket);
  if (!background && typeof window.__mprofileDxmProbe === 'function') {
    return window.__mprofileDxmProbe(background);
  }
  let allowHidden = background;
  let timer;
  let pending = false;
  const schedule = delay => {
    clearTimeout(timer);
    timer = setTimeout(() => probe(), delay);
  };

  async function probe(mode = allowHidden) {
    allowHidden = mode;
    if (pending || location.origin !== 'https://www.dianxiaomi.com') return;
    clearTimeout(timer);
    if (document.hidden && !allowHidden) {
      schedule(10000);
      return;
    }
    pending = true;
    const result = { accountKey, loggedIn: false, error: null };
    if (background) result.ticket = ticket;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch('/api/userIn.json', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'manual',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (response.status === 401) {
        result.loggedIn = false;
      } else if (response.type === 'opaqueredirect' || response.redirected) {
        result.error = '接口重定向，暂时无法确认登录状态';
        // A redirect is not proof of logout; let the controller retry silently.
        if (allowHidden) result.needsLogin = true;
      } else {
        let data;
        try {
          data = await response.json();
        } catch {
          result.error = '接口未返回有效 JSON，请确认已进入店小秘';

        }
        if (data !== undefined) {
          const shopMap = data?.data?.shopMap;
          // GZ-tools userIn API checks data.shopMap. An empty map is valid.
          if (response.ok && shopMap !== null && typeof shopMap === 'object') {
            result.loggedIn = true;
            result.error = null;
          } else {
            // Inspect known top-level error fields only, not the account data.
            const msg = [data?.message, data?.msg, data?.errorMsg, data?.error]
              .filter(value => typeof value === 'string').join(' ');
            const explicitLogout = String(data?.code ?? '') === '401' ||
              /未登录|请先登录|登录已过期|登录失效|not\s*logged\s*in|not\s*login|login\s*required|unauthenticated/i.test(msg);
            if (explicitLogout) {
              result.loggedIn = false;
              result.error = null;
            } else {
              result.error = response.ok
                ? '接口未返回店铺登录信息，暂时无法确认'
                : '接口请求失败，暂时无法确认登录状态';
            }
          }
        }
      }
    } catch {
      result.error = '网络或接口暂不可用，登录状态待确认';
    } finally {
      if (allowHidden && !result.loggedIn && result.error) {
        const loginRoute = /(?:^|\/)(?:login|sign[-_]?in)(?:[/.]|$)/i.test(location.pathname ?? '');
        // Detect the presence of a login form only; never read any form values.
        const loginForm = Boolean(document.querySelector?.('input[type="password"]'));
        if (loginRoute || loginForm) result.needsLogin = true;
      }
      clearTimeout(deadline);
      // Report only the boolean and a fixed, non-sensitive diagnostic.
      try {
        await window.__TAURI__?.event?.emit('mprofile-dianxiaomi-login', result);
      } catch {
        // A later probe can retry delivery.
      }
      pending = false;
      if (!background) schedule(result.loggedIn ? 30 * 60 * 1000 : 10000);
    }
  }

  if (background) return probe();
  window.__mprofileDxmProbe = probe;
  window.addEventListener('focus', () => { void probe(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void probe();
  });
  return probe();
})();
