/**
 * fullscreen.mjs —— 同层全屏入口（酒馆助手「角色脚本」唯一要导入的文件）
 *
 *   import 'https://.../tavern/fullscreen.mjs';
 *
 * 它住在酒馆助手那个 v-show=false 的隐藏脚本 iframe 里，同源，可以直接
 * 操作宿主页面的 DOM；剧本 / 选择 / 发送都通过 postMessage 和跨域的应用页通信。
 *
 * 做的事：
 *   1. 顶栏挂一个「打开剧情界面」按钮
 *   2. 打开时隐藏 #chat / #form_sheld / #top-bar，挂一个全屏 iframe
 *   3. 监听 MESSAGE_RECEIVED —— 楼层里带 <game> 就推给应用页
 *   4. 应用页要发消息（开局提示词 / 地图前往 / 玩家输入）就替它建楼层 + 触发生成
 *   5. 应用页选完分支，把收口后的正文写回那一层（extra 一起带）
 *   6. 返回聊天时把宿主界面原样恢复（草稿、滚动位置都不动）
 *
 * 失败也要能退出去：按钮放在宿主页上，应用页整个挂掉也能点返回。
 */
(function () {
  'use strict';

  var PARENT = window.parent;
  var DOC = PARENT.document;

  var LOCAL_APP = 'http://127.0.0.1:8931/intro-player/pjsk-app.html?host=1';
  var CLOUD_APP = 'https://st-pjsk-live2d.pages.dev/pjsk-app?host=1';

  /**
   * 默认永远走线上 CDN。
   * 之前按「宿主是不是 127.0.0.1」判断，但普通用户的酒馆本来就跑在 localhost，
   * 结果被判定成「开发机」去连 8931——那个端口只有我自己开着的静态服务器才有，
   * 用户点进去必然白屏。现在反过来：只有本机开发时显式加 ?fs=local 才用本地。
   */
  var search = '';
  try { search = String(PARENT.location.search || ''); } catch (e) { search = String(location.search || ''); }
  var forceLocal = /[?&]fs=local/.test(search);
  var forceCloud = false;
  try { forceCloud = !!PARENT.PJSK_FS_FORCE_CLOUD; } catch (e) { /* 跨域就说不上 */ }
  var APP_URL = (forceLocal && !forceCloud) ? (LOCAL_APP + '&cb=' + Date.now()) : CLOUD_APP;

  var S = {
    btn: null,
    root: null,
    frame: null,
    bar: null,
    tip: null,
    visible: false,
    booted: false,      // 应用页内核就绪（收到带 booted 的 ready）
    curId: -1,          // 当前剧本在哪一层
    wantIntro: false,
    sending: false,
    speakOpen: false,
  };

  /* ---------------- 小工具 ---------------- */

  function $(sel, root) { return (root || DOC).querySelector(sel); }

  function el(tag, css, text) {
    var n = DOC.createElement(tag);
    if (css) n.style.cssText = css;
    if (text != null) n.textContent = text;
    return n;
  }

  function toast(text, ms) {
    if (!S.tip) {
      S.tip = el('div', [
        'position:fixed', 'left:50%', 'bottom:96px', 'transform:translateX(-50%)',
        'z-index:2147483600', 'padding:8px 14px', 'border-radius:999px',
        'background:rgba(18,14,20,.92)', 'color:#f4eef6', 'font:13px/1.4 system-ui,sans-serif',
        'pointer-events:none', 'transition:opacity .2s', 'opacity:0',
      ].join(';'));
      DOC.body.appendChild(S.tip);
    }
    S.tip.textContent = text;
    S.tip.style.opacity = '1';
    clearTimeout(S.tip._t);
    S.tip._t = setTimeout(function () { S.tip.style.opacity = '0'; }, ms || 2600);
  }

  function post(msg) {
    if (!S.frame || !S.frame.contentWindow) return false;
    var body = { source: 'pjsk-host' };
    for (var k in msg) body[k] = msg[k];
    S.frame.contentWindow.postMessage(body, '*');
    return true;
  }

  /* ---------------- 样式（只注入一次） ---------------- */

  // 按钮单独用内联样式：酒馆的全局 div / 按钮规则优先级很高，class 里的
  // 背景和颜色经常被冲掉（第一版在真实酒馆里就只剩白字）。
  var BTN_CSS = [
    'min-width:44px', 'height:44px', 'padding:0 14px', 'margin:0',
    'display:flex', 'align-items:center', 'justify-content:center',
    'border-radius:12px', 'border:1px solid rgba(255,255,255,.22)',
    'background:rgba(16,12,20,.82)', 'color:#f2ecf6',
    'font:13px/1 system-ui,"Microsoft YaHei",sans-serif',
    'font-weight:400', 'text-shadow:none', 'text-decoration:none',
    'cursor:pointer', 'user-select:none', 'box-shadow:0 2px 10px rgba(0,0,0,.35)',
  ].join(';');


  function injectCss() {
    if ($('#pjsk-fs-css')) return;
    var css = [
      '#pjsk-entry{position:fixed;right:14px;bottom:14px;z-index:2147482000;',
      'padding:10px 16px;border-radius:999px;border:1px solid rgba(255,255,255,.28);',
      'background:linear-gradient(135deg,#2b2233,#40304c);color:#f6eefb;',
      'font:500 14px/1.2 system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;',
      'box-shadow:0 6px 22px rgba(0,0,0,.35);user-select:none;transition:transform .15s,box-shadow .15s}',
      '#pjsk-entry:hover{transform:translateY(-1px);box-shadow:0 10px 26px rgba(0,0,0,.45)}',
      '#pjsk-entry:focus-visible{outline:2px solid #9ad8ff;outline-offset:3px}',
      'body.pjsk-fs-on #chat,body.pjsk-fs-on #form_sheld,body.pjsk-fs-on #top-bar',
      '{display:none!important}',
      '#pjsk-fs-root{position:fixed;inset:0;z-index:2147483000;background:#07060a}',
      '#pjsk-fs-root iframe{width:100%;height:100%;border:0;display:block;background:#07060a}',
      '#pjsk-fs-bar{position:fixed;top:10px;left:12px;z-index:2147483200;display:flex;gap:8px}',
      '.pjsk-fs-btn{min-width:44px;height:44px;padding:0 14px;display:flex;align-items:center;',
      'justify-content:center;border-radius:12px;border:1px solid rgba(255,255,255,.22);',
      'background:rgba(16,12,20,.72);color:#f2ecf6;font:13px/1 system-ui,sans-serif;',
      'cursor:pointer;backdrop-filter:blur(6px);user-select:none}',
      '.pjsk-fs-btn:hover{background:rgba(40,30,48,.85)}',
      '.pjsk-fs-btn:focus-visible{outline:2px solid #9ad8ff;outline-offset:2px}',
      '#pjsk-speak{position:fixed!important;left:50%!important;bottom:0!important;',
      'transform:translateX(-50%)!important;z-index:2147483300!important;',
      'width:min(720px,92vw)!important;padding:10px 12px 14px!important;',
      'background:rgba(14,11,18,.97)!important;border:1px solid rgba(255,255,255,.18)!important;',
      'border-radius:14px 14px 0 0!important;display:none}',
      '#pjsk-speak.on{display:block!important}',
      '#pjsk-speak textarea{width:100%!important;height:76px!important;resize:none!important;',
      'border-radius:10px!important;border:1px solid rgba(255,255,255,.18)!important;',
      'background:#161219!important;color:#f2ecf6!important;',
      'padding:10px 12px!important;font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif!important;',
      'box-sizing:border-box!important}',
      '#pjsk-speak .row{display:flex;gap:8px;justify-content:flex-end;margin-top:8px}',
    ].join('\n');
    var st = el('style');
    st.id = 'pjsk-fs-css';
    st.textContent = css;
    DOC.head.appendChild(st);
  }

  /* ---------------- 入口按钮 ---------------- */

  function mountButton() {
    if (S.btn || $('#pjsk-entry')) return;
    var b = el('div', null, '打开剧情界面');
    b.id = 'pjsk-entry';
    b.setAttribute('role', 'button');
    b.tabIndex = 0;
    b.addEventListener('click', open);
    b.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
    DOC.body.appendChild(b);
    S.btn = b;
  }

  /* ---------------- 楼层读写 ---------------- */

  function mesText(id) {
    try {
      var arr = getChatMessages(id);
      var m = arr && arr[0];
      return m ? String(m.message || m.mes || '') : '';
    } catch (e) { return ''; }
  }

  /** 从后往前找最近一层带 <game> 的 AI 楼 */
  function lastGameMes() {
    var chat;
    try { chat = SillyTavern.getContext().chat || []; } catch (e) { chat = []; }
    for (var i = chat.length - 1; i >= 0; i--) {
      var m = chat[i];
      if (!m || m.is_user) continue;
      var t = String(m.mes || m.message || '');
      if (/<game>/i.test(t)) return { id: i, text: t };
    }
    return null;
  }

  /** 同层里楼层不再自己长出来，发送 = 建用户楼层 + 触发生成 */
  function sendToTavern(text) {
    if (S.sending) return false;
    S.sending = true;
    Promise.resolve()
      .then(function () { return createChatMessages([{ role: 'user', message: text }]); })
      .then(function () { return triggerSlash('/trigger'); })
      .catch(function (e) {
        console.error('[pjsk-fs] 发送失败', e);
        toast('发送失败：' + ((e && e.message) || e));
      })
      .then(function () { S.sending = false; });
    return true;
  }

  function writeBackChoice(msg) {
    var id = S.curId;
    if (id < 0) return;
    try {
      setChatMessages([{ message_id: id, message: msg.text, extra: msg.extra || {} }], { refresh: 'none' });
    } catch (e) {
      console.warn('[pjsk-fs] 选项写回失败', e);
    }
  }

  /* ---------------- 打开 / 关闭 ---------------- */

  function ensureRoot() {
    if (S.root) return S.root;
    var root = el('div');
    root.id = 'pjsk-fs-root';

    var f = DOC.createElement('iframe');
    f.src = APP_URL;
    f.setAttribute('allow', 'autoplay; fullscreen; clipboard-write');
    f.setAttribute('title', 'PJSK 剧情');
    root.appendChild(f);

    var bar = el('div');
    bar.id = 'pjsk-fs-bar';
    bar.style.cssText = 'position:fixed;top:10px;left:12px;z-index:2147483200;display:flex;gap:8px;';
    var speak = el('div', BTN_CSS, '说话');
    speak.id = 'pjsk-speak-btn';
    speak.addEventListener('click', toggleSpeak);
    var back = el('div', BTN_CSS, '返回聊天');
    back.id = 'pjsk-fs-back';
    back.addEventListener('click', close);
    bar.appendChild(speak);
    bar.appendChild(back);

    var sp = el('div');
    sp.id = 'pjsk-speak';
    var ta = DOC.createElement('textarea');
    ta.placeholder = '说点什么…（Enter 发送，Shift+Enter 换行）';
    var row = el('div', 'display:flex;gap:8px;justify-content:flex-end;margin-top:8px');
    var cancel = el('div', BTN_CSS, '取消');
    cancel.id = 'pjsk-speak-cancel';
    var ok = el('div', BTN_CSS, '发送');
    ok.id = 'pjsk-speak-ok';
    cancel.addEventListener('click', toggleSpeak);
    ok.addEventListener('click', submitSpeak);
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitSpeak(); }
      if (e.key === 'Escape') toggleSpeak();
      e.stopPropagation();
    });
    row.appendChild(cancel);
    row.appendChild(ok);
    sp.appendChild(ta);
    sp.appendChild(row);

    DOC.body.appendChild(root);
    DOC.body.appendChild(bar);
    DOC.body.appendChild(sp);

    S.root = root;
    S.frame = f;
    S.bar = bar;
    S.speak = sp;
    S.speakInput = ta;

    f.addEventListener('load', function () {
      // 应用页可能比我们的监听晚就绪，hello 会重试几次
      var tries = 0;
      (function ping() {
        post({ type: 'hello' });
        if (++tries < 12 && S.visible && !S.booted) setTimeout(ping, 700);
      })();
    });
    return root;
  }

  function toggleSpeak() {
    if (!S.speak) return;
    S.speakOpen = !S.speakOpen;
    S.speak.classList.toggle('on', S.speakOpen);
    if (S.speakOpen) setTimeout(function () { S.speakInput.focus(); }, 30);
    else S.speakInput.blur();
  }

  function submitSpeak() {
    var t = String(S.speakInput.value || '').trim();
    if (!t) return;
    S.speakInput.value = '';
    toggleSpeak();
    sendToTavern(t);
  }

  function open() {
    if (S.visible) return;
    S.visible = true;
    injectCss();
    DOC.body.classList.add('pjsk-fs-on');
    ensureRoot();
    if (S.root) S.root.style.display = '';
    if (S.bar) S.bar.style.display = 'flex';
    lowerForeignLayers();
    if (S.btn) S.btn.style.display = 'none';
    S.fitKey = null;   // 收起来时量不到尺寸，重开要重算一次
    fitFrame(S.lastVw, S.lastVh);
    if (!S.booted) { toast('正在准备剧情界面…', 1800); return; }
    post({ type: 'resume' });
    // 已经就绪就别再推了：同一层剧本重推一次 = 从头重演一遍，
    // 而玩家只是关掉又打开而已。只有「最近一层」跟上次播的不是同一层才重推。
    var last = lastGameMes();
    var wantId = last ? Number(last.id) : -1;
    if (wantId !== S.curId) playCurrent();
  }

  /**
   * 别人的扩展（Izumi 的浮动窗口之类）z-index 能到 2147483646，直接压在我们画面上。
   * 不去删它们，只把位次压到我们下面，关闭时还原。
   */
  function lowerForeignLayers() {
    var kids = DOC.body.children;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (!n.id || /^pjsk-/.test(n.id)) continue;
      var cs;
      try { cs = getComputedStyle(n); } catch (e) { continue; }
      if (cs.position !== 'fixed') continue;
      var z = parseInt(cs.zIndex, 10);
      if (!isFinite(z) || z < 1000) continue;
      if (!n.dataset.pjskZ) n.dataset.pjskZ = cs.zIndex;
      n.style.setProperty('z-index', '1000', 'important');
    }
  }

  function restoreForeignLayers() {
    var kids = DOC.body.children;
    for (var i = 0; i < kids.length; i++) {
      var n = kids[i];
      if (n.dataset && n.dataset.pjskZ) {
        n.style.removeProperty('z-index');
        delete n.dataset.pjskZ;
      }
    }
  }

  function close() {
    if (!S.visible) return;
    S.visible = false;
    DOC.body.classList.remove('pjsk-fs-on');
    restoreForeignLayers();
    if (S.btn) S.btn.style.display = '';
    if (S.speakOpen) toggleSpeak();
    // 只隐藏，不销毁。
    // 销毁 iframe 等于把整个应用重新冷启动：重新拉素材索引、重新解模型、
    // 重建 WebGL 上下文，一次 8~10 秒。玩家只是关掉看一眼聊天再打开而已，
    // 画面应该原地停着，回来接着看。
    post({ type: 'suspend' });
    S.fitKey = null;
    if (S.root) S.root.style.display = 'none';
    if (S.bar) S.bar.style.display = 'none';
    if (S.speak) S.speak.classList.remove('on');
    S.speakOpen = false;
  }

  /**
   * 告诉应用页「可见区域到底有多大」。
   *
   * 应用页是按自己的 innerWidth/innerHeight 排版的。正常情况这两个值就等于
   * iframe 元素的尺寸；但跨站 iframe（应用页在 Cloudflare Pages）配上系统显示
   * 缩放时，子帧拿到的是没缩放过的视口，会比元素本身大一圈 —— 于是排版比可见
   * 区域大，最下面那行台词被裁在屏幕外，还多一条滚动条。
   *
   * 一开始想直接把 iframe 撑成「它以为的尺寸」再整体缩小，但那会反噬：
   * 子帧视口是跟着元素尺寸按比例变的，越撑越大，一路滚到 27000px 宽。
   * 所以改成单向下发：把这边的真实像素尺寸报给应用页，由它自己把根盒收缩进去，
   * 不再改动 iframe 的尺寸。
   */
  function fitFrame(vw, vh, force) {
    var r = S.root;
    if (!r) return;
    var cw = r.clientWidth, ch = r.clientHeight;
    if (!cw || !ch) return;   // 收起来时量不到，等下次 open 再说
    var key = cw + 'x' + ch;
    // force：首次 open 时 iframe 还是空白文档，那条消息发出去就没了，
    // 但尺寸已经记下、之后不再重发 —— 所以应用页说「我好了」的时候必须再发一次。
    if (!force && S.fitKey === key) return;
    S.fitKey = key;
    post({ type: 'fit', w: cw, h: ch, vw: vw || 0, vh: vh || 0 });
  }

  /** 打开时播什么：有进度就从最近一层剧本接着演，没有就播开场白 */
  function playCurrent() {
    var last = lastGameMes();
    if (last) {
      S.curId = last.id;
      S.wantIntro = false;
      post({ type: 'script', id: 'mes-' + last.id, text: last.text });
    } else {
      S.curId = -1;
      S.wantIntro = true;
      post({ type: 'intro' });
    }
  }

  /* ---------------- 应用页回来的消息 ----------------
   * 应用页（全屏 iframe）postMessage 打给的是 window.parent —— 也就是**酒馆页面**，
   * 而这段脚本自己跑在酒馆给的 srcdoc 子帧里。只听 window 的话，ready/loaded/end/choice
   * 这些 App→宿主 的消息一条都收不到（现象：开场白/剧本能推下去，但宿主永远以为内核没就绪，
   * 选项写回、到期提醒全都不生效）。所以父页和自己的 window 都要听，事件对象去重。
   */
  var seenEv = typeof WeakSet === 'function' ? new WeakSet() : null;

  function onAppMessage(ev) {
    if (seenEv) {
      if (seenEv.has(ev)) return;
      seenEv.add(ev);
    }
    var d = ev.data;
    if (!d || d.source !== 'pjsk-app') return;
    if (!S.visible && d.type !== 'fatal') return;

    if (d.type === 'ready') {
      if (!d.booted) return;
      fitFrame(d.vw, d.vh, true);
      if (S.booted) return;
      S.booted = true;
      playCurrent();
    } else if (d.type === 'loaded') {
      if (!d.ok) {
        toast('这段剧本没演起来' + (d.reason ? '：' + d.reason : ''));
        return;
      }
      if (!S.wantIntro && S.curId < 0 && d.id && d.id.indexOf('mes-') === 0) {
        S.curId = Number(d.id.slice(4));
      }
    } else if (d.type === 'intent') {
      toast('已交给酒馆，等下一幕…', 3200);
      sendToTavern(String(d.text || ''));
    } else if (d.type === 'choice') {
      writeBackChoice(d);
    } else if (d.type === 'end') {
      // 一楼剧本演到底了：告诉玩家下一步怎么走（开场白不收尾提示，它后面是世界面板）
      if (!S.wantIntro) toast('这一幕演完了 · 点右上角「说话」接着聊', 3600);
    } else if (d.type === 'viewport') {
      fitFrame(d.vw, d.vh);
    } else if (d.type === 'fatal') {
      toast('界面出错了：' + (d.title || '') , 6000);
      console.error('[pjsk-fs] 应用页致命错误', d.title, d.lines);
    }
  }

  // 浏览器窗口一变，可视区跟着变，补偿要重算
  try {
    PARENT.addEventListener('resize', function () {
      if (S.lastVw && S.lastVh && S.visible) fitFrame(S.lastVw, S.lastVh);
    });
  } catch (e) { /* 跨域就听自己的 */ }

  (function listenApp() {
    var targets = [];
    try { if (PARENT && PARENT !== window) targets.push(PARENT); } catch (e) { /* 跨域就只听自己 */ }
    targets.push(window);
    targets.forEach(function (w) {
      try { w.addEventListener('message', onAppMessage); } catch (e) { /* ignore */ }
    });
  })();

  /* ---------------- 新楼层 = 新剧本 ---------------- */

  eventOn(tavern_events.MESSAGE_RECEIVED, function (id) {
    if (!S.visible) return;
    var t = mesText(id);
    if (!/<game>/i.test(t)) return;
    S.curId = Number(id);
    S.wantIntro = false;
    post({ type: 'script', id: 'mes-' + id, text: t });
  });

  /* ---------------- 生命周期 ---------------- */

  // 切角色卡 / 停用脚本 / 关页面：界面先还回去，免得留一个黑屏
  window.addEventListener('pagehide', close);
  window.addEventListener('beforeunload', close);

  // 酒馆换卡时会重渲染聊天区；顺手把被隐藏的节点还回去
  eventOn(tavern_events.CHAT_CHANGED, function () {
    if (!S.visible) return;
    DOC.body.classList.add('pjsk-fs-on');
  });

  function start() {
    injectCss();
    mountButton();
  }

  if (DOC.readyState === 'loading') {
    DOC.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    // 脚本可能比酒馆主界面晚就绪，轮询到 body 有内容为止
    var n = 0;
    (function wait() {
      if (DOC.body && $('.chat, #chat, #send_form')) return start();
      if (++n > 40) return start();
      setTimeout(wait, 250);
    })();
  }

  window.PJSK_FS = { open: open, close: close, state: S };
})();
