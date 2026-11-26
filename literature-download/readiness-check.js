#!/usr/bin/env node
/**
 * Readiness check for the literature-download skill.
 * Verifies Chrome CDP and USTC WebVPN login, waiting for the SPA to render.
 *
 * Exit code 0 = ready, 1 = not ready.
 */
for (const key of ['NO_PROXY', 'no_proxy']) {
  const cur = process.env[key] || '';
  if (!/(^|,)\s*(127\.0\.0\.1|localhost)\b/i.test(cur)) {
    process.env[key] = [cur, '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  }
}
const { chromium } = require('playwright-core');
const CDP_URL = process.env.LIT_CDP_URL || 'http://127.0.0.1:9222';

(async () => {
  const browser = await chromium.connectOverCDP(CDP_URL);
  const ctx = browser.contexts()[0];
  const page = await ctx.newPage();
  await page.goto('https://wvpn.ustc.edu.cn/', { waitUntil: 'domcontentloaded', timeout: 30000 });

  let text = '';
  let hasInput = 0;
  let onLogin = false;
  let loggedIn = false;
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(1000);
    text = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ');
    hasInput = await page.getByPlaceholder('输入网址直接访问内网或图书馆资源').count().catch(() => 0);
    onLogin = page.url().includes('id.ustc.edu.cn') || /统一身份认证/.test(text);
    if (hasInput > 0 || onLogin) {
      loggedIn = hasInput > 0 && !onLogin;
      break;
    }
  }

  console.log('URL:', page.url());
  console.log('LOGGED_IN:', loggedIn);
  console.log('HAS_INPUT:', hasInput);
  console.log('TEXT:', text.slice(0, 200));
  await page.close().catch(() => {});
  process.exit(loggedIn ? 0 : 1);
})().catch((e) => {
  console.error('ERROR:', e.message.split('\n')[0]);
  process.exit(1);
});
