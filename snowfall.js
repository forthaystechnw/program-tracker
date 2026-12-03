/*!
 * Snowfall overlay: drop-in Christmas snow that piles up on page elements.
 *
 * Usage (put it anywhere in the page, <head> or <body>):
 *   <script src="snowfall.js" defer><\/script>
 *
 * Optional settings, as attributes on the same script tag:
 *   data-density="1"        how heavy the snow is (0.5 = half, 2 = double)
 *   data-speed="1"          how fast it falls (0.5 = slow drift, 2 = fast)
 *   data-wind="1"           how much it blows sideways (0 = straight down)
 *   data-max-pile="14"      tallest a pile can get, in pixels
 *   data-ground="true"      pile snow along the bottom of the window
 *   data-brush="true"       moving the mouse through a pile knocks it off
 *   data-toggle="false"     show a ❄ button that opens a settings panel
 *                           (on/off, heaviness, speed, wind, pile height)
 *   data-season="12-01:01-06"  only snow between these dates (MM-DD:MM-DD)
 *   data-z-index="2147483000"
 *
 * From the console or your own code:
 *   Snowfall.start()  Snowfall.stop()  Snowfall.toggle()  Snowfall.clear()
 *   Snowfall.set({ density: 2, speed: 0.6, wind: 1.5, maxPile: 20 })
 *
 * Changes made in the settings panel are remembered in that browser.
 *
 * It never changes the page's own elements or styles. It draws on one
 * click-through <canvas> laid over the page, so links, buttons and forms
 * keep working as before.
 */
(function () {
  'use strict';
  if (window.__snowfallLoaded) return;
  window.__snowfallLoaded = true;

  var script = document.currentScript;
  function opt(name, def) {
    var v = script && script.getAttribute('data-' + name);
    if (v == null || v === '') return def;
    if (typeof def === 'number') { var n = parseFloat(v); return isNaN(n) ? def : n; }
    if (typeof def === 'boolean') return v !== 'false' && v !== '0';
    return v;
  }

  var CFG = {
    density: opt('density', 1),
    speed: opt('speed', 1),
    wind: opt('wind', 1),
    maxPile: opt('max-pile', 14),
    ground: opt('ground', true),
    brush: opt('brush', true),
    toggle: opt('toggle', false),
    season: opt('season', ''),
    zIndex: opt('z-index', 2147483000)
  };

  var STORE_KEY = 'snowfall-off';
  var SETTINGS_KEY = 'snowfall-settings';
  var TUNABLE = ['density', 'speed', 'wind', 'maxPile'];
  var COL = 3;              // width of one pile column, px
  var REPOSE = 1.2;         // max height step between neighbouring columns
  var MAX_SURFACES = 220;

  var canvas, ctx, btn, host, panel;
  var W = 0, H = 0, dpr = 1;
  var running = false, raf = 0, last = 0, t = 0;
  var flakes = [], puffs = [], sprites = [];
  var surfaces = [];
  var piles = new WeakMap();
  var groundPile = null;
  var scanTimer = 0, scanInterval = 0, observer = null;
  var mouse = { x: -1, y: -1, px: -1, py: -1, active: false };

  /* ---------- helpers ---------- */

  function safe(fn) {
    return function () {
      try { return fn.apply(this, arguments); }
      catch (e) { if (window.console) console.warn('[snowfall]', e); }
    };
  }

  function store(get, val) {
    try {
      if (get) return localStorage.getItem(STORE_KEY) === '1';
      if (val) localStorage.setItem(STORE_KEY, '1'); else localStorage.removeItem(STORE_KEY);
    } catch (e) { return false; }
  }

  function inSeason() {
    var m = String(CFG.season).match(/^(\d\d)-(\d\d):(\d\d)-(\d\d)$/);
    if (!m) return true;
    var d = new Date(), cur = (d.getMonth() + 1) * 100 + d.getDate();
    var s = +m[1] * 100 + +m[2], e = +m[3] * 100 + +m[4];
    return s <= e ? (cur >= s && cur <= e) : (cur >= s || cur <= e);
  }

  function reducedMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (e) { return false; }
  }

  /* ---------- canvas + sprites ---------- */

  function makeCanvas() {
    canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.setAttribute('data-snowfall', '');
    canvas.style.cssText =
      'position:fixed!important;top:0!important;left:0!important;' +
      'pointer-events:none!important;z-index:' + CFG.zIndex + '!important;' +
      'margin:0!important;padding:0!important;border:0!important;' +
      'background:transparent!important;display:block!important;' +
      'max-width:none!important;max-height:none!important;' +
      'transform:none!important;filter:none!important;opacity:1!important;';
    document.documentElement.appendChild(canvas);
    ctx = canvas.getContext('2d');
  }

  function makeSprites() {
    sprites = [];
    for (var i = 0; i < 7; i++) {
      var r = 0.9 + i * 0.6;
      var size = Math.ceil((r + 2) * 2 * dpr);
      var c = document.createElement('canvas');
      c.width = c.height = size;
      var g = c.getContext('2d');
      var cx = size / 2, R = (r + 1.5) * dpr;
      // faint dark halo so flakes stay visible on white backgrounds
      var halo = g.createRadialGradient(cx, cx, 0, cx, cx, R);
      halo.addColorStop(0, 'rgba(60,80,110,0.28)');
      halo.addColorStop(1, 'rgba(60,80,110,0)');
      g.fillStyle = halo;
      g.beginPath(); g.arc(cx, cx, R, 0, 6.2832); g.fill();
      var core = g.createRadialGradient(cx, cx, 0, cx, cx, r * dpr);
      core.addColorStop(0, 'rgba(255,255,255,1)');
      core.addColorStop(0.65, 'rgba(255,255,255,0.95)');
      core.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = core;
      g.beginPath(); g.arc(cx, cx, r * dpr, 0, 6.2832); g.fill();
      sprites.push({ c: c, r: r, size: size / dpr });
    }
  }

  function resize() {
    W = window.innerWidth; H = window.innerHeight;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.setProperty('width', W + 'px', 'important');
    canvas.style.setProperty('height', H + 'px', 'important');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    makeSprites();
    setFlakeCount();
    groundPile = fitPile(groundPile, W, CFG.maxPile * 1.4);
    scheduleScan(50);
  }

  /* ---------- flakes ---------- */

  function setFlakeCount() {
    var target = Math.min(1200, Math.round((W * H) / 8000 * CFG.density));
    while (flakes.length < target) flakes.push(newFlake(false));
    if (flakes.length > target) flakes.length = target;
  }

  function newFlake(fromTop) {
    var r = 0.8 + Math.pow(Math.random(), 2.2) * 3.8;
    var si = Math.min(sprites.length - 1, Math.max(0, Math.round((r - 0.9) / 0.6)));
    return {
      x: Math.random() * (W + 100) - 50,
      y: fromTop ? -10 - Math.random() * 60 : Math.random() * H,
      py: 0,
      r: r,
      si: si,
      vy: 18 + r * 13 + Math.random() * 10,
      phase: Math.random() * 6.28,
      sway: 6 + Math.random() * 16,
      swf: 0.4 + Math.random() * 1.1,
      lands: r > 1.25            // tiny "far away" flakes drift past everything
    };
  }

  /* ---------- piles ---------- */

  function fitPile(p, width, cap) {
    var n = Math.max(2, Math.ceil(width / COL));
    if (p && p.cols.length === n && p.cap === cap) return p;
    var cols = new Float32Array(n);
    if (p) {   // element resized: stretch the existing snow to the new width
      var old = p.cols, m = old.length;
      for (var i = 0; i < n; i++) cols[i] = old[Math.min(m - 1, Math.floor(i * m / n))];
    }
    var caps = new Float32Array(n);
    var taper = Math.max(2, Math.min(n / 3, cap / COL * 1.3));
    for (var j = 0; j < n; j++) {
      var d = Math.min(j, n - 1 - j) + 0.5;
      caps[j] = cap * Math.sqrt(Math.min(1, d / taper));
      if (cols[j] > caps[j]) cols[j] = caps[j];
    }
    return { cols: cols, caps: caps, cap: cap, sum: 0 };
  }

  function deposit(p, i, amt) {
    var c = p.cols, n = c.length;
    var w = [0.2, 0.6, 0.2];
    for (var k = -1; k <= 1; k++) {
      var j = i + k;
      if (j >= 0 && j < n) c[j] = Math.min(p.caps[j], c[j] + amt * w[k + 1]);
    }
    p.sum = 1;
  }

  function settle(p) {
    var c = p.cols, caps = p.caps, n = c.length, any = 0;
    for (var pass = 0; pass < 2; pass++) {
      for (var i = 0; i < n - 1; i++) {
        var d = c[i] - c[i + 1];
        if (d > REPOSE) { var m = (d - REPOSE) * 0.3; c[i] -= m; c[i + 1] = Math.min(caps[i + 1], c[i + 1] + m); }
        else if (d < -REPOSE) { var m2 = (-d - REPOSE) * 0.3; c[i + 1] -= m2; c[i] = Math.min(caps[i], c[i] + m2); }
      }
    }
    // gentle smoothing so drifts look soft and rounded
    for (var k = 1; k < n - 1; k++) {
      var avg = (c[k - 1] + c[k + 1]) * 0.5;
      c[k] = Math.min(caps[k], c[k] + (avg - c[k]) * 0.025);
    }
    for (var j = 0; j < n; j++) if (c[j] > 0.05) { any = 1; break; }
    p.sum = any;
  }

  /* ---------- finding surfaces ---------- */

  function transparent(color) {
    return !color || color === 'transparent' || /,\s*0\)$|\/\s*0\)$/.test(color);
  }

  function isBoxy(el, cs) {
    var tag = el.tagName.toUpperCase();
    if (/^(IMG|VIDEO|CANVAS|IFRAME|BUTTON|INPUT|SELECT|TEXTAREA|PICTURE|SVG)$/.test(tag)) return true;
    if (!transparent(cs.backgroundColor)) return true;
    if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
    if (parseFloat(cs.borderTopWidth) >= 1 && cs.borderTopStyle !== 'none' &&
        cs.borderTopStyle !== 'hidden' && !transparent(cs.borderTopColor)) return true;
    if (cs.boxShadow && cs.boxShadow !== 'none') return true;
    return false;
  }

  function topVisible(el, r) {
    var y = r.top + 2;
    if (y < 0 || y > H) return false;
    var xs = [0.15, 0.5, 0.85];
    for (var i = 0; i < xs.length; i++) {
      var x = r.left + r.width * xs[i];
      if (x < 0 || x > W) continue;
      var hit = document.elementFromPoint(x, y);
      if (hit && (hit === el || el.contains(hit))) return true;
    }
    return false;
  }

  var scan = safe(function () {
    if (!running || !document.body) return;
    var all = document.body.getElementsByTagName('*');
    var found = [];
    var limit = Math.min(all.length, 6000);
    for (var i = 0; i < limit && found.length < MAX_SURFACES; i++) {
      var el = all[i];
      if (el === btn || el === canvas) continue;
      var r = el.getBoundingClientRect();
      if (r.width < 30 || r.height < 12) continue;
      if (r.top < 0 || r.top > H - 4 || r.right < 0 || r.left > W) continue;
      if (r.width > W * 0.97 && r.height > H * 0.7) continue;   // page-sized wrappers
      var cs = window.getComputedStyle(el);
      if (cs.visibility !== 'visible' || parseFloat(cs.opacity) < 0.3) continue;
      if (!isBoxy(el, cs)) continue;
      if (!topVisible(el, r)) continue;
      found.push(el);
    }
    surfaces = found.map(function (el) {
      return { el: el, l: 0, r: 0, t: 0, p: null };
    });
  });

  function scheduleScan(ms) {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, ms);
  }

  function updateRects() {
    for (var i = surfaces.length - 1; i >= 0; i--) {
      var s = surfaces[i];
      if (!s.el.isConnected) { surfaces.splice(i, 1); continue; }
      var r = s.el.getBoundingClientRect();
      s.l = r.left; s.r = r.right; s.t = r.top;
      var cap = Math.min(CFG.maxPile, r.width / 7);
      var p = piles.get(s.el);
      var fitted = fitPile(p, r.width, cap);
      if (fitted !== p) piles.set(s.el, fitted);
      s.p = fitted;
    }
  }

  /* ---------- mouse brushing ---------- */

  function onMove(e) {
    mouse.x = e.clientX; mouse.y = e.clientY; mouse.active = true;
  }

  function brush() {
    if (!CFG.brush || !mouse.active || mouse.px < 0) { mouse.px = mouse.x; mouse.py = mouse.y; return; }
    var vx = mouse.x - mouse.px, vy = mouse.y - mouse.py;
    mouse.px = mouse.x; mouse.py = mouse.y;
    if (Math.abs(vx) + Math.abs(vy) < 1) return;
    var list = surfaces.concat(CFG.ground ? [{ l: 0, r: W, t: H, p: groundPile }] : []);
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s.p || !s.p.sum) continue;
      if (mouse.x < s.l - 10 || mouse.x > s.r + 10) continue;
      if (mouse.y < s.t - s.p.cap - 8 || mouse.y > s.t + 4) continue;
      var c = s.p.cols, n = c.length;
      var ci = Math.round((mouse.x - s.l) / COL), rad = 5;
      for (var j = Math.max(0, ci - rad); j <= Math.min(n - 1, ci + rad); j++) {
        if (c[j] > 0.5 && puffs.length < 300) {
          for (var k = 0; k < Math.min(3, c[j] / 3); k++) {
            puffs.push({
              x: s.l + j * COL, y: s.t - Math.random() * c[j],
              vx: vx * (0.6 + Math.random() * 0.8) * 8 + (Math.random() - 0.5) * 40,
              vy: -30 - Math.random() * 60 + vy * 4,
              r: 0.8 + Math.random() * 1.6, life: 1
            });
          }
        }
        c[j] = 0;
      }
    }
  }

  /* ---------- main loop ---------- */

  function wind() {
    return Math.sin(t * 0.13) * 14 + Math.sin(t * 0.41 + 1.3) * 7;
  }

  function step(dt) {
    var wv = wind();
    var gTop = H;
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.py = f.y;
      f.y += f.vy * CFG.speed * dt;
      f.x += (wv * CFG.wind * 1.6 + Math.sin(t * f.swf * CFG.speed + f.phase) * f.sway * Math.sqrt(CFG.speed)) * dt;
      if (f.x < -60) f.x += W + 120; else if (f.x > W + 60) f.x -= W + 120;

      if (f.lands) {
        var landed = false;
        for (var s = 0; s < surfaces.length; s++) {
          var su = surfaces[s];
          if (f.x < su.l || f.x >= su.r || !su.p) continue;
          var ci = ((f.x - su.l) / COL) | 0;
          var line = su.t - su.p.cols[ci];
          // each box catches only some flakes so lower boxes get snow too
          if (f.py <= line && f.y >= line && Math.random() < 0.3) {
            deposit(su.p, ci, f.r * 9);
            landed = true; break;
          }
        }
        if (!landed && CFG.ground && f.x >= 0 && f.x < W) {
          var gi = (f.x / COL) | 0;
          var gl = gTop - groundPile.cols[gi];
          if (f.y >= gl) { deposit(groundPile, gi, f.r * 3); landed = true; }
        }
        if (landed) { flakes[i] = newFlake(true); continue; }
      }
      if (f.y > H + 10) flakes[i] = newFlake(true);
    }

    for (var s2 = 0; s2 < surfaces.length; s2++) if (surfaces[s2].p && surfaces[s2].p.sum) settle(surfaces[s2].p);
    if (CFG.ground && groundPile.sum) settle(groundPile);

    for (var p = puffs.length - 1; p >= 0; p--) {
      var q = puffs[p];
      q.vy += 260 * dt; q.vx *= 0.96;
      q.x += q.vx * dt; q.y += q.vy * dt; q.life -= dt * 0.9;
      if (q.life <= 0 || q.y > H + 10) puffs.splice(p, 1);
    }
  }

  function drawPile(p, left, top) {
    var c = p.cols, n = c.length;
    if (top - p.cap > H || top < -2) return;
    ctx.beginPath();
    ctx.moveTo(left, top);
    var x0 = left, y0 = top - c[0];
    ctx.lineTo(x0, y0);
    for (var i = 1; i < n; i++) {
      var x = left + i * COL, y = top - c[i];
      ctx.quadraticCurveTo(x0, y0, (x0 + x) / 2, (y0 + y) / 2);
      x0 = x; y0 = y;
    }
    ctx.lineTo(left + (n - 1) * COL, top - c[n - 1]);
    ctx.lineTo(left + (n - 1) * COL, top);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(140,165,195,0.75)';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    for (var s = 0; s < surfaces.length; s++) {
      var su = surfaces[s];
      if (su.p && su.p.sum) drawPile(su.p, su.l, su.t);
    }
    if (CFG.ground && groundPile.sum) drawPile(groundPile, 0, H);

    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i], sp = sprites[f.si];
      ctx.drawImage(sp.c, f.x - sp.size / 2, f.y - sp.size / 2, sp.size, sp.size);
    }
    for (var p = 0; p < puffs.length; p++) {
      var q = puffs[p], sp2 = sprites[1];
      ctx.globalAlpha = Math.max(0, q.life);
      ctx.drawImage(sp2.c, q.x - sp2.size / 2, q.y - sp2.size / 2, sp2.size, sp2.size);
    }
    ctx.globalAlpha = 1;
  }

  var frame = safe(function (now) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    var dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now; t += dt;
    updateRects();
    brush();
    step(dt);
    draw();
  });

  /* ---------- start / stop ---------- */

  function onScroll() { scheduleScan(120); }
  function onVis() {
    if (!running) return;
    cancelAnimationFrame(raf);
    if (!document.hidden) { last = 0; raf = requestAnimationFrame(frame); }
  }

  var start = safe(function () {
    if (running) return;
    if (!document.body) { document.addEventListener('DOMContentLoaded', start, { once: true }); return; }
    running = true;
    if (!canvas) makeCanvas();
    canvas.style.setProperty('display', 'block', 'important');
    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('visibilitychange', onVis);
    if (window.MutationObserver) {
      observer = new MutationObserver(function () { scheduleScan(400); });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    }
    scanInterval = setInterval(scan, 3000);
    scan();
    last = 0;
    raf = requestAnimationFrame(frame);
    updateButton();
  });

  var stop = safe(function () {
    if (!running) return;
    running = false;
    cancelAnimationFrame(raf);
    clearTimeout(scanTimer); clearInterval(scanInterval);
    window.removeEventListener('resize', resize);
    document.removeEventListener('scroll', onScroll, { capture: true });
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('visibilitychange', onVis);
    if (observer) { observer.disconnect(); observer = null; }
    if (ctx) ctx.clearRect(0, 0, W, H);
    if (canvas) canvas.style.setProperty('display', 'none', 'important');
    updateButton();
  });

  function clear() {
    surfaces.forEach(function (s) { piles.delete(s.el); });
    piles = new WeakMap();
    groundPile = fitPile(null, W, CFG.maxPile * 1.4);
  }

  /* ---------- settings ---------- */

  function loadSettings() {
    try {
      var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      if (saved) TUNABLE.forEach(function (k) { if (typeof saved[k] === 'number') CFG[k] = saved[k]; });
    } catch (e) {}
  }

  function saveSettings() {
    try {
      var o = {};
      TUNABLE.forEach(function (k) { o[k] = CFG[k]; });
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(o));
    } catch (e) {}
  }

  var set = safe(function (o, remember) {
    o = o || {};
    TUNABLE.forEach(function (k) {
      if (typeof o[k] === 'number' && !isNaN(o[k])) CFG[k] = Math.max(0, o[k]);
    });
    if (canvas && W) {
      setFlakeCount();
      groundPile = fitPile(groundPile, W, CFG.maxPile * 1.4);
    }
    if (remember) saveSettings();
    syncPanel();
  });

  /* ---------- optional ❄ button + settings panel ---------- */

  var SLIDERS = [
    { key: 'density', label: 'Heaviness', min: 0.1, max: 4, step: 0.1, fmt: function (v) { return v < 0.6 ? 'Flurries' : v < 1.5 ? 'Steady' : v < 2.6 ? 'Heavy' : 'Blizzard'; } },
    { key: 'speed', label: 'Speed', min: 0.2, max: 3, step: 0.1, fmt: function (v) { return v < 0.6 ? 'Drifting' : v < 1.4 ? 'Normal' : v < 2.2 ? 'Fast' : 'Very fast'; } },
    { key: 'wind', label: 'Wind', min: 0, max: 4, step: 0.1, fmt: function (v) { return v < 0.2 ? 'Calm' : v < 1.3 ? 'Breezy' : v < 2.5 ? 'Windy' : 'Gusty'; } },
    { key: 'maxPile', label: 'Pile height', min: 0, max: 40, step: 1, fmt: function (v) { return v < 1 ? 'No piling' : Math.round(v) + ' px'; } }
  ];
  var DEFAULTS = { density: opt('density', 1), speed: opt('speed', 1), wind: opt('wind', 1), maxPile: opt('max-pile', 14) };

  function makeControls() {
    host = document.createElement('div');
    host.setAttribute('data-snowfall', '');
    host.style.cssText = 'position:fixed!important;left:0!important;bottom:0!important;width:0!important;height:0!important;' +
      'margin:0!important;padding:0!important;border:0!important;z-index:' + (CFG.zIndex + 1) + '!important;';
    // Shadow DOM keeps the page's CSS out of the panel and the panel's CSS out of the page
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var rows = SLIDERS.map(function (s) {
      return '<label class="row"><span class="lbl">' + s.label + '<em data-v="' + s.key + '"></em></span>' +
        '<input type="range" data-k="' + s.key + '" min="' + s.min + '" max="' + s.max + '" step="' + s.step + '"></label>';
    }).join('');
    root.innerHTML =
      '<style>' +
      ':host{all:initial}' +
      '*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}' +
      '.btn{position:fixed;left:12px;bottom:12px;width:38px;height:38px;border-radius:50%;border:1px solid rgba(160,185,215,.6);' +
      'background:rgba(18,38,68,.82);color:#fff;font-size:19px;line-height:36px;text-align:center;padding:0;cursor:pointer}' +
      '.btn:hover{background:rgba(28,58,100,.95)}' +
      '.panel{position:fixed;left:12px;bottom:58px;width:250px;padding:14px 16px 12px;border-radius:12px;' +
      'background:rgba(16,30,52,.94);color:#e8f0fa;border:1px solid rgba(160,185,215,.35);box-shadow:0 8px 24px rgba(0,0,0,.3);font-size:13px}' +
      '.panel[hidden]{display:none}' +
      '.head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;font-weight:600;font-size:14px}' +
      '.sw{position:relative;width:40px;height:22px;border-radius:11px;background:#5a6b82;border:0;cursor:pointer;padding:0}' +
      '.sw::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}' +
      '.sw[aria-checked="true"]{background:#4a9be8}.sw[aria-checked="true"]::after{left:21px}' +
      '.row{display:block;margin:9px 0}' +
      '.lbl{display:flex;justify-content:space-between;margin-bottom:3px}' +
      '.lbl em{font-style:normal;color:#9fb6d2}' +
      'input[type=range]{width:100%;margin:0;accent-color:#4a9be8;cursor:pointer}' +
      '.foot{display:flex;gap:8px;margin-top:12px}' +
      '.foot button{flex:1;padding:6px 0;border-radius:6px;border:1px solid rgba(160,185,215,.4);background:transparent;color:#e8f0fa;cursor:pointer;font-size:12px}' +
      '.foot button:hover{background:rgba(255,255,255,.08)}' +
      '</style>' +
      '<div class="panel" hidden role="dialog" aria-label="Snow settings">' +
      '<div class="head"><span>❄ Snow</span><button class="sw" role="switch" aria-label="Snow on or off"></button></div>' +
      rows +
      '<div class="foot"><button data-a="clear">Clear piles</button><button data-a="reset">Reset</button></div>' +
      '</div>' +
      '<button class="btn" aria-label="Snow settings" title="Snow settings">❄</button>';
    btn = root.querySelector('.btn');
    panel = root.querySelector('.panel');
    btn.addEventListener('click', function () { panel.hidden = !panel.hidden; });
    root.querySelector('.sw').addEventListener('click', function () {
      if (running) { stop(); store(false, true); } else { store(false, false); start(); }
    });
    Array.prototype.forEach.call(root.querySelectorAll('input[data-k]'), function (inp) {
      inp.addEventListener('input', function () {
        var o = {}; o[inp.getAttribute('data-k')] = parseFloat(inp.value);
        set(o, true);
      });
    });
    root.querySelector('[data-a="clear"]').addEventListener('click', clear);
    root.querySelector('[data-a="reset"]').addEventListener('click', function () {
      try { localStorage.removeItem(SETTINGS_KEY); } catch (e) {}
      set(DEFAULTS, false);
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && panel) panel.hidden = true; });
    document.body.appendChild(host);
    panel.__root = root;
    syncPanel();
  }

  function syncPanel() {
    if (!panel) return;
    var root = panel.__root;
    SLIDERS.forEach(function (s) {
      var inp = root.querySelector('input[data-k="' + s.key + '"]');
      if (inp && document.activeElement !== host) inp.value = CFG[s.key];
      var v = root.querySelector('em[data-v="' + s.key + '"]');
      if (v) v.textContent = s.fmt(CFG[s.key]);
    });
    updateButton();
  }

  function updateButton() {
    if (!btn) return;
    btn.style.opacity = running ? '1' : '0.55';
    var sw = panel && panel.__root.querySelector('.sw');
    if (sw) sw.setAttribute('aria-checked', running ? 'true' : 'false');
  }

  /* ---------- boot ---------- */

  window.Snowfall = { start: start, stop: stop, toggle: function () { running ? stop() : start(); }, clear: clear, set: function (o) { set(o, false); }, settings: function () { var o = {}; TUNABLE.forEach(function (k) { o[k] = CFG[k]; }); return o; }, isRunning: function () { return running; } };

  var boot = safe(function () {
    if (!inSeason()) return;
    loadSettings();
    if (CFG.toggle) makeControls();
    if (store(true) || reducedMotion()) return;   // user turned it off, or prefers less motion
    start();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
