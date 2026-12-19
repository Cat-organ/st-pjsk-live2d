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
 *   6. 返回酒馆时把宿主界面原样恢复（草稿、滚动位置都不动）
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
  // 显式指定应用页地址：自己部署到别的域名，或者不想等 CDN 更新时用这个
  var override = '';
  try { override = String(PARENT.PJSK_FS_APP_URL || ''); } catch (e) { override = ''; }
  var APP_URL = override
    || ((forceLocal && !forceCloud) ? (LOCAL_APP + '&cb=' + Date.now()) : CLOUD_APP);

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
    pending: false,     // 已发出消息，等 AI 回复（应用页据此显示「等待回复」）
    speakOpen: false,
    trad: false,        // 应用页开了「切换繁体」：宿主自己的按钮 / 输入层也跟着转
  };

  /* ---------------- 小工具 ---------------- */

  function $(sel, root) { return (root || DOC).querySelector(sel); }

  function el(tag, css, text) {
    var n = DOC.createElement(tag);
    if (css) n.style.cssText = css;
    if (text != null) n.textContent = text;
    return n;
  }

  /* ---------------- 界面繁体 ----------------
   * 按钮 / 说话输入层是宿主 DOM，不在应用页 iframe 里。应用页开「切换繁体」后
   * 会发 locale 消息过来，这里按需动态加载同目录的 s2t.js（跟应用页同一份表），
   * 把宿主自己的文字也折成繁体；加载不到就保持简体，不影响功能。
   */
  var trFn = null;
  var trLoading = null;

  function loadTrad() {
    if (trFn) return Promise.resolve(trFn);
    if (trLoading) return trLoading;
    try {
      trLoading = import('./s2t.js').then(function () {
        trFn = (typeof window !== 'undefined' && window.PJSK_S2T) || null;
        return trFn;
      }).catch(function () { trFn = null; return null; });
    } catch (e) { trLoading = Promise.resolve(null); }
    return trLoading;
  }

  function T(text) {
    return (S.trad && trFn) ? trFn(String(text)) : text;
  }

  function applyHostLang() {
    var b = $('#pjsk-entry');
    if (b) b.textContent = T('打开剧情界面');
    var spk = $('#pjsk-speak-btn');
    if (spk) spk.textContent = T('对话');
    var back = $('#pjsk-fs-back');
    if (back) back.textContent = T('返回酒馆');
    var ta = S.speakInput;
    if (ta) ta.placeholder = T('说点什么…（Enter 发送，Shift+Enter 换行）');
    var cancel = $('#pjsk-speak-cancel');
    if (cancel) cancel.textContent = T('取消');
    var ok = $('#pjsk-speak-ok');
    if (ok) ok.textContent = T('发送');
    if (S.btn) S.btn.textContent = T('打开剧情界面');
  }

  function setTrad(on) {
    S.trad = !!on;
    if (S.trad) loadTrad().then(function () { applyHostLang(); });
    applyHostLang();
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
    S.tip.textContent = T(text);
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

  /** 发出去了 -> 收到回复之间，通知应用页把「等待回复」提示亮着 */
  var pendingTimer = 0;
  function setPending(on) {
    on = !!on;
    if (S.pending === on) return;
    S.pending = on;
    clearTimeout(pendingTimer);
    if (on) {
      // 生成事件万一没来（接口挂死 / 扩展异常），最多挂 5 分钟就自己收掉
      pendingTimer = setTimeout(function () {
        if (S.pending) setPending(false);
      }, 300000);
    }
    post({ type: 'pending', on: on });
  }

  /* ---------------- 酒馆接口桥 ----------------
   * 应用页跑在跨域 iframe（Cloudflare Pages）里，拿不到酒馆注入的
   * TavernHelper / getChatMessages / getWorldbook 等函数，于是好感变量读不到、
   * 剧情面板没有条目、学年人设开关显示「不在酒馆里」。
   * 这里跑在酒馆页面的脚本帧里，能直接调这些接口：应用页发
   * {type:'api', name, args} 过来，调完把结果 JSON 化发回去。
   * 只放行白名单里的接口，不把任意函数暴露给跨域页面。
   */
  var API_WHITELIST = {
    getChatMessages: 1,
    getCurrentMessageId: 1,
    getLastMessageId: 1,
    getVariables: 1,
    getAllVariables: 1,
    getWorldbook: 1,
    getWorldbookNames: 1,
    replaceWorldbook: 1,
    updateWorldbookWith: 1,
  };

  function findApi(name) {
    if (!API_WHITELIST[name]) return null;
    var roots = [window];
    try { if (PARENT && PARENT !== window) roots.push(PARENT); } catch (e) { /* ignore */ }
    for (var i = 0; i < roots.length; i++) {
      var r = roots[i];
      try {
        if (r.TavernHelper && typeof r.TavernHelper[name] === 'function') {
          return { fn: r.TavernHelper[name], self: r.TavernHelper };
        }
        if (typeof r[name] === 'function') return { fn: r[name], self: r };
      } catch (e) { /* 跨域访问父页会抛，试下一个 */ }
    }
    return null;
  }

  function handleApi(d) {
    var id = d.id;
    function back(msg) {
      msg.type = 'api-result';
      msg.id = id;
      post(msg);
    }
    var hit = findApi(d.name);
    if (!hit) { back({ ok: false, error: 'noapi', noapi: true }); return; }
    var args = [];
    try { args = JSON.parse(d.args || '[]'); } catch (e) { args = []; }
    if (!Array.isArray(args)) args = [args];
    Promise.resolve()
      .then(function () { return hit.fn.apply(hit.self, args); })
      .then(function (val) {
        var json = 'null';
        try { json = JSON.stringify(val === undefined ? null : val); }
        catch (e) {
          back({ ok: false, error: '无法序列化返回值: ' + ((e && e.message) || e) });
          return;
        }
        back({ ok: true, json: json });
      })
      .catch(function (e) {
        back({ ok: false, error: String((e && e.message) || e) });
      });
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
      '#pjsk-speak{position:fixed!important;left:50%!important;',
      'bottom:var(--pjsk-kb,0px)!important;',
      'transform:translateX(-50%)!important;z-index:2147483300!important;',
      'width:min(720px,92vw)!important;padding:10px 12px 14px!important;',
      'background:rgba(14,11,18,.97)!important;border:1px solid rgba(255,255,255,.18)!important;',
      'border-radius:14px 14px 0 0!important;display:none}',
      '#pjsk-speak.on{display:block!important}',
      /* 竖屏手机上（伪横屏也是竖屏布局）改成整屏竖版输入层：
         软键盘只认设备方向，输入框跟它同向才不会横竖打架。
         高度由 JS 按「视口高 - 键盘高」写进 --pjsk-speak-h：
         酒馆移动端给 <html> 挂了 transform，fixed 的 inset:0 会被压成 0 高。 */
      '#pjsk-speak.full{left:0!important;right:0!important;top:0!important;bottom:auto!important;',
      'width:auto!important;height:var(--pjsk-speak-h,100%)!important;',
      'transform:none!important;border:0!important;border-radius:0!important;',
      'padding:16px 16px calc(16px + env(safe-area-inset-bottom,0px))!important;',
      'display:none!important;flex-direction:column;justify-content:flex-end;',
      'background:rgba(8,6,10,.95)!important}',
      '#pjsk-speak.full.on{display:flex!important}',
      '#pjsk-speak.full textarea{height:min(34vh,220px)!important;font-size:16px!important;',
      'background:#1b1620!important;border-color:rgba(255,255,255,.22)!important}',
      '#pjsk-speak.full .row{margin-top:12px!important}',
      '#pjsk-speak.full .row > div{height:46px!important;min-width:88px!important;font-size:15px!important}',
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
    var b = el('div', null, T('打开剧情界面'));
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
    if (S.sending) {
      if (S.pending) toast('上一条还在等回复…', 1800);
      return false;
    }
    S.sending = true;
    setPending(true);
    Promise.resolve()
      .then(function () { return createChatMessages([{ role: 'user', message: text }]); })
      .then(function () { return triggerSlash('/trigger'); })
      .catch(function (e) {
        console.error('[pjsk-fs] 发送失败', e);
        setPending(false);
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

  /* ---------------- 兜底按钮条 / 手机沉浸横屏 ---------------- */

  function showBar() { if (S.bar) S.bar.style.display = 'flex'; }
  function hideBar() { if (S.bar) S.bar.style.display = 'none'; }

  /**
   * 应用页迟迟不就绪（CDN 挂了 / 白屏）时把「返回酒馆」露出来，否则玩家出不去。
   * 冷启动要拉素材索引 + 解模型，实测 8~10 秒；给足 12 秒再判定。
   */
  var fbTimer = 0;
  function armFallbackBar() {
    clearTimeout(fbTimer);
    fbTimer = setTimeout(function () {
      if (S.visible && !S.booted) showBar();
    }, 12000);
  }

  /**
   * 手机竖持时尽量换成系统真横屏。
   * 播放器在窄屏竖屏上是 CSS 转 90° 假装横屏的：画面横了，但软键盘只认
   * 设备方向，于是「画面横着、键盘竖着」。真正能让键盘也横过来的只有
   * screen.orientation.lock —— 而它得先全屏，且必须在用户手势里发起
   * （所以放在 #pjsk-entry 的 click 里调，放到 message 回调里就没手势了）。
   * iOS Safari 既不给元素全屏也不给方向锁，失败就退回伪横屏 + 竖版输入层。
   */
  var immersive = false;

  function isPhonePortrait() {
    try {
      var s = window.screen || {};
      var w = Number(s.width) || 0, h = Number(s.height) || 0;
      return !!w && h > w && w < 540;
    } catch (e) { return false; }
  }

  function tryImmersive() {
    if (!isPhonePortrait()) return;
    try { if (PARENT.PJSK_FS_NO_IMMERSIVE) return; } catch (e) { /* 跨域就照常试 */ }
    var de = DOC.documentElement;
    var req = de.requestFullscreen || de.webkitRequestFullscreen;
    if (!req) return;
    var p;
    try { p = req.call(de); } catch (e) { return; }
    Promise.resolve(p).then(function () {
      immersive = true;
      try {
        var so = window.screen && window.screen.orientation;
        var lp = so && so.lock && so.lock('landscape');
        if (lp && typeof lp.catch === 'function') {
          lp.catch(function () { /* 没有方向锁也还能全屏，画面按伪横屏走 */ });
        }
      } catch (e) { /* ignore */ }
      // 全屏 + 转屏之后尺寸会变两次，等稳了再让两边重新对齐
      setTimeout(function () {
        if (!S.visible) return;
        fitFrame(0, 0, true);
        // 个别内嵌浏览器全屏之后会把 fixed 层压成 0 高（画面直接没了）。
        // 这种就别硬撑全屏了，退回窗口模式，横竖再难看也好过黑屏。
        var r = S.root;
        var h = r ? r.getBoundingClientRect().height : 0;
        if (!h || h < hostSize().h * 0.6) releaseImmersive();
      }, 320);
    }).catch(function () {
      immersive = false;   // 被浏览器拦了（iOS / 微信 / 非手势），静默退回
    });
  }

  function releaseImmersive() {
    if (!immersive) return;
    immersive = false;
    try {
      var so = window.screen && window.screen.orientation;
      if (so && so.unlock) so.unlock();
    } catch (e) { /* ignore */ }
    try {
      var exit = DOC.exitFullscreen || DOC.webkitExitFullscreen;
      if (DOC.fullscreenElement || DOC.webkitFullscreenElement) {
        if (exit) exit.call(DOC);
      }
    } catch (e) { /* ignore */ }
  }

  /** 播放器菜单里的「对话 / 返回酒馆」 */
  function handleUi(action) {
    if (action === 'speak') { if (!S.speakOpen) toggleSpeak(); }
    else if (action === 'chat') { close(); }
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
    // 平时藏起来：按钮已经并进播放器菜单了，只在应用页起不来 / 报错时露出来兜底
    bar.style.cssText = 'position:fixed;top:10px;left:12px;z-index:2147483200;display:none;gap:8px;';
    var speak = el('div', BTN_CSS, T('对话'));
    speak.id = 'pjsk-speak-btn';
    speak.addEventListener('click', toggleSpeak);
    var back = el('div', BTN_CSS, T('返回酒馆'));
    back.id = 'pjsk-fs-back';
    back.addEventListener('click', close);
    bar.appendChild(speak);
    bar.appendChild(back);

    var sp = el('div');
    sp.id = 'pjsk-speak';
    var ta = DOC.createElement('textarea');
    ta.placeholder = T('说点什么…（Enter 发送，Shift+Enter 换行）');
    ta.setAttribute('enterkeyhint', 'send');
    var row = el('div', 'display:flex;gap:8px;justify-content:flex-end;margin-top:8px');
    var cancel = el('div', BTN_CSS, T('取消'));
    cancel.id = 'pjsk-speak-cancel';
    var ok = el('div', BTN_CSS, T('发送'));
    ok.id = 'pjsk-speak-ok';
    cancel.addEventListener('click', toggleSpeak);
    ok.addEventListener('click', submitSpeak);
    // 竖版整屏时点空白处收起（不会误伤「取消」——那是个按钮）
    sp.addEventListener('click', function (e) { if (e.target === sp) toggleSpeak(); });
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

    // 软键盘弹出会改 visualViewport（不改 innerHeight 的浏览器也有），
    // 竖版输入层靠它把自己抬到键盘上沿
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', syncKb);
      window.visualViewport.addEventListener('scroll', syncKb);
    }
    window.addEventListener('resize', syncKb);
    window.addEventListener('resize', sizeRoot);
    // 转屏 / 拉窗口时宿主尺寸变了：脚本帧自己是隐藏的，收不到自己的 resize，
    // 得挂在宿主 window 上（同源才挂得动，跨域就听天由命）
    try {
      PARENT.addEventListener('resize', function () { sizeRoot(); syncKb(); });
      PARENT.addEventListener('orientationchange', function () { sizeRoot(); syncKb(); });
    } catch (e) { /* 跨域 */ }
    sizeRoot();
    return root;
  }

  /* ---------------- 说话面板 ----------------
   * 两种形态：
   *   横着的时候（桌面、或者手机已经是真横屏）→ 底部一条，跟原来一样；
   *   竖着的时候（手机竖持，播放器是 CSS 转 90° 的伪横屏）→ 整屏竖版。
   * 后者是为了软键盘：系统键盘只认设备方向，硬把它塞进一条居中的窄栏里，
   * 键盘从底下顶上来会把输入框盖掉，而且方向跟画面差 90°，打字很别扭。
   */
  function isTouch() {
    try {
      return (DOC.documentElement && 'ontouchstart' in DOC.documentElement)
        || (window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
    } catch (e) { return false; }
  }

  function isPortraitUi() {
    var v = hostSize();
    return (v.h || 0) >= (v.w || 0);
  }

  /**
   * 宿主页的可视尺寸。
   * ⚠ 不能读 window.innerWidth —— 这段脚本跑在酒馆助手那个 v-show=false 的
   * 隐藏脚本帧里，自己的视口是 0×0，什么都量不到；跨域读 PARENT.innerWidth
   * 又会被拦。宿主文档是同源的，html.clientWidth/clientHeight 就是可视区。
   */
  function hostSize() {
    try {
      var de = DOC.documentElement;
      if (de && de.clientWidth && de.clientHeight) {
        return { w: de.clientWidth, h: de.clientHeight };
      }
    } catch (e) { /* ignore */ }
    return { w: window.innerWidth || 0, h: window.innerHeight || 0 };
  }

  /** 软键盘占掉的高度：把面板整体抬到键盘上沿，别被盖住 */
  function syncKb() {
    if (!S.speak) return;
    var v = hostSize();
    var vv = window.visualViewport;
    var kb = 0;
    // 宿主自己的 visualViewport 拿不到（跨域），只能拿窗口高度与可视区比较；
    // Android 会把 layout viewport 一起缩，iOS 不会 —— iOS 那边靠 focusing
    // 浏览器自动滚动，面板高度仍是整屏，textarea 贴在底部也够用。
    if (vv && v.h) {
      var bottom = (vv.offsetTop || 0) + (vv.height || 0);
      if (bottom > 0 && bottom < v.h) kb = Math.max(0, Math.round(v.h - bottom));
    }
    S.speak.style.setProperty('--pjsk-kb', kb + 'px');
    S.speak.style.setProperty('--pjsk-speak-h', Math.max(0, v.h) + 'px');
  }

  /**
   * 全屏层用像素尺寸，不用 inset:0。
   * 酒馆移动端给 <html> 挂了 transform（matrix(1,0,0,1,0,0)），fixed 的
   * containing block 就成了 <html> 的内容框 —— 而它高度是 0，
   * 于是 inset:0 的层量出来 390×0，iframe 一条线，画面全黑。
   */
  function sizeRoot() {
    if (!S.root) return;
    var v = hostSize();
    if (v.w) S.root.style.setProperty('width', v.w + 'px', 'important');
    if (v.h) S.root.style.setProperty('height', v.h + 'px', 'important');
  }

  function toggleSpeak() {
    if (!S.speak) return;
    S.speakOpen = !S.speakOpen;
    S.speak.classList.toggle('full', S.speakOpen && isTouch() && isPortraitUi());
    S.speak.classList.toggle('on', S.speakOpen);
    syncKb();
    if (S.speakOpen) {
      // 等整屏面板布局好再聚焦，否则 iOS 会把焦点算在旧的底部条上
      setTimeout(function () {
        try { S.speakInput.focus(); } catch (e) { /* ignore */ }
      }, S.speak.classList.contains('full') ? 80 : 30);
    } else {
      S.speakInput.blur();
      S.speak.classList.remove('full');
    }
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
    tryImmersive();      // 必须还在用户点击的手势栈里
    injectCss();
    DOC.body.classList.add('pjsk-fs-on');
    ensureRoot();
    sizeRoot();
    if (S.root) S.root.style.display = '';
    hideBar();           // 按钮在播放器菜单里；这一条只在出事时露脸
    lowerForeignLayers();
    if (S.btn) S.btn.style.display = 'none';
    S.fitKey = null;   // 收起来时量不到尺寸，重开要重算一次
    fitFrame(S.lastVw, S.lastVh);
    if (!S.booted) { toast('正在准备剧情界面…', 1800); armFallbackBar(); return; }
    post({ type: 'resume' });
    // 已经就绪就别再推了：同一层剧本重推一次 = 从头重演一遍，
    // 而玩家只是关掉又打开而已。只有「最近一层」跟上次播的不是同一层才重推。
    var last = lastGameMes();
    var wantId = last ? Number(last.id) : -1;
    if (wantId !== S.curId) playCurrent();
    post({ type: 'pending', on: !!S.pending });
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
    hideBar();
    releaseImmersive();   // 回聊天页时把全屏 / 方向锁还回去，别让聊天界面横着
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
    if (!S.visible && d.type !== 'fatal' && d.type !== 'api') return;

    if (d.type === 'ready') {
      if (!d.booted) return;
      fitFrame(d.vw, d.vh, true);
      if (S.booted) return;
      S.booted = true;
      clearTimeout(fbTimer);
      hideBar();
      setTrad(!!d.trad);
      playCurrent();
      post({ type: 'pending', on: !!S.pending });
    } else if (d.type === 'locale') {
      setTrad(!!d.trad);
    } else if (d.type === 'ui') {
      handleUi(d.action);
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
      if (!S.wantIntro) toast(T('这一幕演完了 · 点右上角「对话」接着聊'), 3600);
    } else if (d.type === 'viewport') {
      fitFrame(d.vw, d.vh);
    } else if (d.type === 'api') {
      handleApi(d);
    } else if (d.type === 'fatal') {
      showBar();          // 画面挂了，菜单点不到，只能靠这条把自己送回去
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

  /** 这条楼层是不是 AI 回复（玩家自己发的那条不算「回复到了」） */
  function isAiReply(id) {
    try {
      var chat = SillyTavern.getContext().chat || [];
      var m = chat[Number(id)];
      if (m) return !m.is_user;
    } catch (e) { /* 读不到就按 AI 回复算 */ }
    return true;
  }

  eventOn(tavern_events.MESSAGE_RECEIVED, function (id) {
    var wasPending = S.pending;
    var ai = isAiReply(id);
    if (ai) setPending(false);   // 回复到了：等待提示立刻收掉（界面关着也要收）
    if (!S.visible) return;
    var t = mesText(id);
    if (!/<game>/i.test(t)) {
      if (wasPending && ai) toast('回复到了，但这一层没有 <game> 剧本', 4200);
      return;
    }
    S.curId = Number(id);
    S.wantIntro = false;
    post({ type: 'script', id: 'mes-' + id, text: t });
  });

  // 生成被停掉 / 异常结束（没走到 MESSAGE_RECEIVED）：别让提示一直挂着
  if (tavern_events.GENERATION_STOPPED) {
    eventOn(tavern_events.GENERATION_STOPPED, function () { setPending(false); });
  }
  if (tavern_events.GENERATION_ENDED) {
    eventOn(tavern_events.GENERATION_ENDED, function () { setPending(false); });
  }

  /* ---------------- 生命周期 ---------------- */

  // 切角色卡 / 停用脚本 / 关页面：界面先还回去，免得留一个黑屏
  window.addEventListener('pagehide', close);
  window.addEventListener('beforeunload', close);

  // 酒馆换卡时会重渲染聊天区；顺手把被隐藏的节点还回去
  eventOn(tavern_events.CHAT_CHANGED, function () {
    setPending(false);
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
