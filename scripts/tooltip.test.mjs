import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

test('tooltips require supplemental hints or icon controls, including dynamic bilingual content', async () => {
  const dom = new JSDOM(fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), { url: 'http://localhost/' });
  for (const key of ['window', 'document', 'NodeFilter', 'CustomEvent', 'Element', 'MutationObserver', 'localStorage']) globalThis[key] = dom.window[key];
  window.matchMedia = () => ({ matches: true });
  const { initI18n, setLanguage } = await import('../public/js/i18n.js');
  initI18n();
  const bubble = document.querySelector('[data-ui-tooltip]');
  async function hover(el) {
    el.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 310));
  }
  function dismiss() { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }
  try {
    const quotas = document.getElementById('quota-list');
    quotas.innerHTML = '<span class="quota-pct">1h4m · 剩 56%</span><span class="quota-sub-left">周剩 9% · 3d18h</span><button data-tooltip="订阅到期 2027-01-01（剩余 16 天，手动设置，点击修改）">到期 27-01-01</button>';
    setLanguage('en');
    assert.equal(quotas.children[0].textContent, '1h4m · 56% left');
    assert.equal(quotas.children[1].textContent, 'Week 9% · 3d18h');
    assert.match(quotas.lastElementChild.dataset.tooltip, /16 days left/);
    assert.doesNotMatch(quotas.lastElementChild.dataset.tooltip, /\p{Script=Han}/u);
    quotas.children[1].textContent = '周窗口';
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(quotas.children[1].textContent, 'Weekly');
    setLanguage('zh');
    assert.equal(quotas.children[0].textContent, '1h4m · 剩 56%');
    assert.equal(quotas.children[1].textContent, '周窗口');
    quotas.replaceChildren();
    const open = document.getElementById('sidebar-open-btn');
    const close = document.getElementById('sidebar-close-btn');
    for (const el of [open, close]) {
      el.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
      el.focus();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(bubble.hidden, true, `tap on ${el.id}`);
      dismiss();
      el.blur();
      el.focus();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(bubble.hidden, true, `focus restored after Escape on ${el.id}`);
      assert.ok(document.getElementById(el.getAttribute('aria-describedby')).textContent);
    }
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    open.focus();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(bubble.hidden, false, 'keyboard focus after touch');
    open.blur();
    dismiss();

    for (const id of ['send-btn', 'new-thread-btn', 'sidebar', 'chat-messages', 'composer-wrap', 'effort-select']) {
      const el = document.getElementById(id);
      if (id === 'effort-select') continue; // Explicit professional explanation is intentional.
      await hover(el);
      assert.equal(bubble.hidden, true, id);
      assert.equal(el.hasAttribute('aria-describedby'), false, id);
    }
    const host = document.createElement('div');
    host.innerHTML = '<button>关闭</button><button>取消</button><button>确定</button><button>刷新</button><button>保存</button><select><option>模型</option></select><button role="tab">全部</button><button aria-label="关闭">✕</button><span class="thread-item-title" data-tooltip="双击重命名对话">我的标题</span>';
    document.body.append(host);
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const el of [...host.children].slice(0, 7)) { await hover(el); assert.equal(bubble.hidden, true, el.outerHTML); }
    for (const lang of ['en', 'zh', 'en']) {
      setLanguage(lang);
      assert.equal(document.title, '执梦园');
      assert.equal(document.querySelector('meta[name="apple-mobile-web-app-title"]').content, '执梦园');
      for (const el of [host.children[7], host.lastElementChild, document.getElementById('language-toggle-btn'), document.querySelector('[data-tooltip="查看待你决定的事、重复劳动和已验收成果"]')].filter(Boolean)) {
        await hover(el);
        assert.equal(bubble.hidden, false, el.outerHTML);
        const hint = bubble.querySelector('.tt-body').textContent;
        assert(hint);
        assert.equal(/\p{Script=Han}/u.test(hint), lang === 'zh', hint);
        dismiss();
        assert.equal(bubble.hidden, true);
      }
    }
    assert.equal(host.lastElementChild.textContent, '我的标题');
  } finally { dom.window.close(); }
});
