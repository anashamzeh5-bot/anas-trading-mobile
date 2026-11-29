/* ANAS Trading - mobile PWA, phase 1
 * Talks to ANAS_CloudBridge.mq5 through the Apps Script cloud relay (Code.gs).
 * No build step - plain JS, runs straight off the static files.
 */
(function () {
  'use strict';

  // ---- settings (persisted in this browser only) -------------------------
  var SETTINGS_KEY = 'anas_trading_settings_v1';
  var DEFAULT_SETTINGS = {
    relayUrl: '', relaySecret: '',
    ghRepo: 'anashamzeh5-bot/anas-trading-feed-relay', ghToken: '',
    interval: 10000
  };

  function loadSettings() {
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return Object.assign({}, DEFAULT_SETTINGS);
      return Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw));
    } catch (e) { return Object.assign({}, DEFAULT_SETTINGS); }
  }
  function saveSettings(s) { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }

  var ST = loadSettings();

  // ---- desk analyst display names (mirrors the desktop app) --------------
  var DESK_NAMES = {
    hafs_briefing: ['Hafs', 'Desk Manager - compiled briefing'],
    ahmed: ['Ahmed', 'Volatility / Events'],
    mohammed: ['Mohammed', 'Directional Analyst'],
    helwa: ['Helwa', 'Risk Analyst'],
    yousef_4h: ['Yousef', 'Chart Analyst - 4H'],
    yousef_daily: ['Yousef', 'Chart Analyst - Daily'],
    yousef_weekly: ['Yousef', 'Chart Analyst - Weekly'],
    ali: ['Ali', 'News Analyst'],
    elia: ['Elia', 'Macro Analyst'],
    batool: ['Batool', 'Sentiment Analyst'],
    bahar: ['Bahar', 'Statistics Analyst']
  };
  var DESK_ORDER = ['hafs_briefing', 'ahmed', 'mohammed', 'helwa', 'yousef_4h', 'yousef_daily',
    'yousef_weekly', 'ali', 'elia', 'batool', 'bahar'];

  // ---- small helpers -------------------------------------------------------
  function $(id) { return document.getElementById(id); }
  function fmt(v, d) {
    if (v === null || v === undefined || isNaN(v)) return '-';
    return Number(v).toLocaleString(undefined, { minimumFractionDigits: d || 2, maximumFractionDigits: d || 2 });
  }
  function ageText(iso) {
    if (!iso) return 'no data yet';
    var s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    return Math.round(s / 3600) + 'h ago';
  }
  function setDot(state) { // 'on' | 'stale' | 'off'
    var d = $('connDot');
    d.className = 'dot dot-' + state;
  }

  // ---- navigation -----------------------------------------------------------
  var PAGES = ['dashboard', 'trade', 'mytrades', 'signals', 'desk', 'settings'];
  function showPage(name) {
    PAGES.forEach(function (p) {
      $('page-' + p).classList.toggle('active', p === name);
    });
    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-page') === name);
    });
    if (name === 'desk' && !DESK.loaded) refreshDesk();
  }
  document.querySelectorAll('.tab').forEach(function (t) {
    t.addEventListener('click', function () { showPage(t.getAttribute('data-page')); });
  });

  // ---- relay calls ----------------------------------------------------------
  function relayGet(action, extra) {
    if (!ST.relayUrl || !ST.relaySecret) return Promise.reject(new Error('Set the relay URL and secret in My rules first.'));
    var url = ST.relayUrl + (ST.relayUrl.indexOf('?') >= 0 ? '&' : '?') + 'secret=' + encodeURIComponent(ST.relaySecret) + '&action=' + action + (extra || '');
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('relay HTTP ' + r.status);
      return r.json();
    });
  }
  function relayPost(body) {
    if (!ST.relayUrl || !ST.relaySecret) return Promise.reject(new Error('Set the relay URL and secret in My rules first.'));
    body = Object.assign({ secret: ST.relaySecret }, body);
    return fetch(ST.relayUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids a CORS preflight against Apps Script
      body: JSON.stringify(body)
    }).then(function (r) {
      if (!r.ok) throw new Error('relay HTTP ' + r.status);
      return r.json();
    });
  }

  // 12-field command line (relay prepends the id as field 0 to make 13, matching
  // the same layout ANAS_CloudBridge.mq5 already parses for the local file bridge)
  function queueCommand(fields) {
    var line = fields.join(';');
    return relayPost({ action: 'command', line: line });
  }
  function pollCommandResult(id, timeoutMs) {
    var start = Date.now();
    timeoutMs = timeoutMs || 20000;
    return new Promise(function (resolve, reject) {
      (function tick() {
        relayGet('command_status', '&id=' + encodeURIComponent(id)).then(function (res) {
          if (!res.pending) { resolve(res); return; }
          if (Date.now() - start > timeoutMs) { reject(new Error('timed out waiting for CloudBridge')); return; }
          setTimeout(tick, 1500);
        }).catch(reject);
      })();
    });
  }

  // MT5 constants used when building command lines
  var TRADE_ACTION_DEAL = 1, TRADE_ACTION_PENDING = 5, TRADE_ACTION_SLTP = 6, TRADE_ACTION_REMOVE = 8;
  var ORDER_TYPE = {
    buy: 0, sell: 1, buy_limit: 2, sell_limit: 3, buy_stop: 4, sell_stop: 5
  };

  // ---- feed polling ----------------------------------------------------------
  var FEED = { data: null, receivedAt: null };

  function pollFeed() {
    if (!ST.relayUrl || !ST.relaySecret) { setDot('off'); return; }
    relayGet('feed').then(function (res) {
      FEED.data = res.data; FEED.receivedAt = res.receivedAt;
      renderFeed();
    }).catch(function () { setDot('off'); });
  }

  function renderFeed() {
    if (!FEED.data) { setDot('off'); return; }
    var ageSec = FEED.receivedAt ? (Date.now() - new Date(FEED.receivedAt).getTime()) / 1000 : 9e9;
    setDot(ageSec < 120 ? 'on' : 'stale');
    $('feedAge').textContent = 'Feed updated ' + ageText(FEED.receivedAt) + '.';

    var acc = FEED.data.account || {};
    $('k-balance').textContent = fmt(acc.balance, 2);
    $('k-equity').textContent = fmt(acc.equity, 2);
    $('k-margin').textContent = fmt(acc.margin, 2);
    $('k-freemargin').textContent = fmt(acc.free_margin, 2);

    renderSymbolSelect();
    renderDashboardPositions();
    renderMyTrades();
    renderSignals();
  }

  function symbolList() {
    if (!FEED.data || !FEED.data.charts) return [];
    return Object.keys(FEED.data.charts).sort();
  }

  function renderSymbolSelect() {
    var sel = $('t-symbol');
    var syms = symbolList();
    if (!syms.length) return;
    var current = sel.value;
    sel.innerHTML = syms.map(function (s) { return '<option value="' + s + '">' + s + '</option>'; }).join('');
    if (syms.indexOf(current) >= 0) sel.value = current;
  }

  function positionsList() { return (FEED.data && FEED.data.positions) || []; }

  function renderDashboardPositions() {
    var list = positionsList();
    var el = $('dashPositions');
    if (!list.length) { el.innerHTML = '<div class="muted">No open positions.</div>'; return; }
    el.innerHTML = list.map(function (p) {
      return '<div class="item">' +
        '<div class="item-head"><span class="item-sym">' + p.symbol + '</span>' +
        '<span class="item-side-' + p.side + '">' + p.side.toUpperCase() + ' ' + fmt(p.volume, 2) + '</span></div>' +
        '<div class="item-row"><span>Open</span><span>' + fmt(p.open_price, 5) + '</span></div>' +
        '<div class="item-row"><span>P/L</span><span>' + fmt(p.profit, 2) + '</span></div>' +
        '</div>';
    }).join('');
  }

  function renderMyTrades() {
    var list = positionsList();
    var el = $('mtList');
    if (!list.length) { el.innerHTML = '<div class="muted">No open positions.</div>'; return; }
    el.innerHTML = list.map(function (p, idx) {
      return '<div class="item">' +
        '<div class="item-head"><span class="item-sym">' + p.symbol + '</span>' +
        '<span class="item-side-' + p.side + '">' + p.side.toUpperCase() + ' ' + fmt(p.volume, 2) + '</span></div>' +
        '<div class="item-row"><span>Open</span><span>' + fmt(p.open_price, 5) + '</span></div>' +
        '<div class="item-row"><span>SL / TP</span><span>' + fmt(p.sl, 5) + ' / ' + fmt(p.tp, 5) + '</span></div>' +
        '<div class="item-row"><span>P/L</span><span>' + fmt(p.profit, 2) + '</span></div>' +
        '<div class="item-actions">' +
        '<button class="btn btn-outline btn-small" data-act="be" data-idx="' + idx + '">Breakeven</button>' +
        '<button class="btn btn-danger btn-small" data-act="close" data-idx="' + idx + '">Close</button>' +
        '</div>' +
        '<div class="status" id="mt-status-' + idx + '"></div>' +
        '</div>';
    }).join('');

    el.querySelectorAll('button[data-act]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(btn.getAttribute('data-idx'));
        var pos = list[idx];
        var act = btn.getAttribute('data-act');
        var statusEl = $('mt-status-' + idx);
        if (act === 'close') doClosePosition(pos, statusEl);
        else if (act === 'be') doBreakeven(pos, statusEl);
      });
    });
  }

  function renderSignals() {
    var el = $('sigList');
    var syms = symbolList();
    var rows = [];
    syms.forEach(function (s) {
      var c = FEED.data.charts[s];
      if (c && c.signal) rows.push([s, c.signal]);
    });
    if (!rows.length) { el.innerHTML = '<div class="muted">No signal data in the feed yet.</div>'; return; }
    el.innerHTML = rows.map(function (r) {
      var sym = r[0], sig = r[1];
      return '<div class="item">' +
        '<div class="item-head"><span class="item-sym">' + sym + '</span></div>' +
        '<pre style="margin:0;font-size:12px;white-space:pre-wrap;color:var(--sub)">' + JSON.stringify(sig, null, 1) + '</pre>' +
        '</div>';
    }).join('');
  }

  // ---- command actions --------------------------------------------------------
  function setStatus(el, text, cls) { el.textContent = text; el.className = 'status ' + (cls || ''); }

  function sendCommandAndWatch(fields, statusEl, okLabel) {
    setStatus(statusEl, 'Sending to CloudBridge...', 'pending');
    return queueCommand(fields).then(function (res) {
      if (!res.ok) throw new Error('relay rejected the command');
      setStatus(statusEl, 'Queued, waiting for CloudBridge...', 'pending');
      return pollCommandResult(res.id);
    }).then(function (result) {
      if (result.ok) { setStatus(statusEl, okLabel + ' (order ' + result.order + ')', 'ok'); pollFeed(); }
      else setStatus(statusEl, 'Failed: retcode ' + result.retcode + (result.comment ? ' - ' + result.comment : ''), 'err');
      return result;
    }).catch(function (err) {
      setStatus(statusEl, 'Error: ' + err.message, 'err');
      throw err;
    });
  }

  function doClosePosition(pos, statusEl) {
    // close = opposite-side deal on the same position ticket, full volume
    var otype = pos.side === 'buy' ? ORDER_TYPE.sell : ORDER_TYPE.buy;
    var fields = [TRADE_ACTION_DEAL, pos.symbol, otype, pos.volume, 0, 0, 0, 20, 0, pos.ticket || pos.position || 0, 0, 'mobile close'];
    sendCommandAndWatch(fields, statusEl, 'Closed');
  }

  function doBreakeven(pos, statusEl) {
    var fields = [TRADE_ACTION_SLTP, pos.symbol, 0, 0, 0, pos.open_price, pos.tp || 0, 0, 0, pos.ticket || pos.position || 0, 0, 'mobile BE'];
    sendCommandAndWatch(fields, statusEl, 'Moved to breakeven');
  }

  // ---- New Trade page ----------------------------------------------------------
  function tickFor(symbol) {
    return FEED.data && FEED.data.charts && FEED.data.charts[symbol] && FEED.data.charts[symbol].tick;
  }

  function updateSizeModeUI() {
    var mode = $('t-sizemode').value;
    $('t-lot-wrap').classList.toggle('hidden', mode !== 'lot');
    $('t-risk-wrap').classList.toggle('hidden', mode !== 'risk');
    updateLotPreview();
  }
  function updateLotPreview() {
    var out = $('t-lotResult');
    if ($('t-sizemode').value !== 'risk') { out.textContent = ''; return; }
    var risk = parseFloat($('t-risk').value);
    var slPips = parseFloat($('t-slpips').value);
    var pipValue = parseFloat($('t-pipvalue').value);
    if (!risk || !slPips || !pipValue) { out.textContent = 'Enter risk amount, SL (pips) and pip value to see the lot.'; return; }
    var perLot = pipValue * slPips;
    var lot = perLot > 0 ? Math.floor((risk / perLot) * 100) / 100 : 0; // round down to 0.01
    out.textContent = 'Lot ≈ ' + lot.toFixed(2) + ' (risking ' + fmt(lot * perLot, 2) + ')';
  }
  $('t-sizemode').addEventListener('change', updateSizeModeUI);
  ['t-risk', 't-slpips', 't-pipvalue'].forEach(function (id) { $(id).addEventListener('input', updateLotPreview); });

  $('t-submit').addEventListener('click', function () {
    var statusEl = $('t-status');
    var symbol = $('t-symbol').value;
    if (!symbol) { setStatus(statusEl, 'No symbol available - check the feed is connected.', 'err'); return; }
    var side = $('t-side').value;
    var orderType = $('t-ordertype').value;
    var priceInput = parseFloat($('t-price').value);
    var deviation = parseInt($('t-deviation').value, 10) || 20;
    var comment = ($('t-comment').value || 'mobile').slice(0, 24);

    var tick = tickFor(symbol);
    var pip = tick ? tick.pip : null;

    var lot;
    if ($('t-sizemode').value === 'lot') {
      lot = parseFloat($('t-lot').value);
    } else {
      var risk = parseFloat($('t-risk').value);
      var slPips = parseFloat($('t-slpips').value);
      var pipValue = parseFloat($('t-pipvalue').value);
      if (!risk || !slPips || !pipValue) { setStatus(statusEl, 'Fill in risk amount, SL (pips) and pip value first.', 'err'); return; }
      var perLot = pipValue * slPips;
      lot = perLot > 0 ? Math.floor((risk / perLot) * 100) / 100 : 0;
    }
    if (!lot || lot <= 0) { setStatus(statusEl, 'Enter a valid lot size.', 'err'); return; }

    var otype;
    if (orderType === 'market') otype = side === 'buy' ? ORDER_TYPE.buy : ORDER_TYPE.sell;
    else if (orderType === 'limit') otype = side === 'buy' ? ORDER_TYPE.buy_limit : ORDER_TYPE.sell_limit;
    else otype = side === 'buy' ? ORDER_TYPE.buy_stop : ORDER_TYPE.sell_stop;

    var action = orderType === 'market' ? TRADE_ACTION_DEAL : TRADE_ACTION_PENDING;
    var price = (orderType === 'market') ? (priceInput || 0) : priceInput;
    if (orderType !== 'market' && !priceInput) { setStatus(statusEl, 'Pending orders need an entry price.', 'err'); return; }

    var slPipsVal = parseFloat($('t-slpips').value);
    var tpPipsVal = parseFloat($('t-tppips').value);
    var sl = 0, tp = 0;
    if (slPipsVal || tpPipsVal) {
      if (!pip) { setStatus(statusEl, 'No live pip size for ' + symbol + ' yet - wait for the feed or size without SL/TP.', 'err'); return; }
      var refPrice = priceInput || (tick && (side === 'buy' ? tick.ask : tick.bid)) || 0;
      if (!refPrice) { setStatus(statusEl, 'No reference price for ' + symbol + ' yet - try again once the feed ticks.', 'err'); return; }
      var dir = side === 'buy' ? 1 : -1;
      if (slPipsVal) sl = refPrice - dir * slPipsVal * pip;
      if (tpPipsVal) tp = refPrice + dir * tpPipsVal * pip;
    }

    var fields = [action, symbol, otype, lot.toFixed(2), price || 0, sl || 0, tp || 0, deviation, 0, 0, 0, comment];
    sendCommandAndWatch(fields, statusEl, 'Order placed').then(function () {
      $('t-price').value = ''; $('t-slpips').value = ''; $('t-tppips').value = '';
    });
  });

  // ---- Desk reports (GitHub) ----------------------------------------------------
  var DESK = { loaded: false, busy: false };

  function parseIso(s) { var t = Date.parse(s); return isNaN(t) ? null : t; }

  function refreshDesk() {
    if (DESK.busy) return;
    if (!ST.ghToken) { $('deskStatus').textContent = 'Set a GitHub token in My rules first.'; return; }
    DESK.busy = true;
    $('deskStatus').textContent = 'Loading from GitHub...';
    var url = 'https://api.github.com/repos/' + ST.ghRepo + '/contents/reports.json';
    fetch(url, {
      headers: { Authorization: 'Bearer ' + ST.ghToken, Accept: 'application/vnd.github.raw' }
    }).then(function (r) {
      if (!r.ok) throw new Error('GitHub HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      DESK.loaded = true; DESK.busy = false;
      renderDesk(data, null);
    }).catch(function (err) {
      DESK.busy = false;
      renderDesk(null, err);
    });
  }

  function renderDesk(data, err) {
    var list = $('deskList');
    list.innerHTML = '';
    if (err) { $('deskStatus').textContent = 'Could not load: ' + err.message; return; }
    if (!data) { $('deskStatus').textContent = 'No reports found.'; return; }

    var keys = DESK_ORDER.filter(function (k) { return data[k]; })
      .concat(Object.keys(data).filter(function (k) { return DESK_ORDER.indexOf(k) < 0; }));

    keys.forEach(function (k) {
      var r = data[k];
      var nameRole = DESK_NAMES[k] || [k, ''];
      var ageMs = r.receivedAt ? Date.now() - parseIso(r.receivedAt) : null;
      var age = r.receivedAt ? ageText(r.receivedAt) : '';
      var box = document.createElement('div');
      box.className = 'desk-box';
      box.innerHTML = '<div class="desk-head"><span class="desk-name">' + nameRole[0] +
        (nameRole[1] ? ' <span class="muted">- ' + nameRole[1] + '</span>' : '') + '</span><span>' + age + '</span></div>' +
        '<div class="desk-body"></div>';
      box.querySelector('.desk-body').textContent = r.text || '';
      list.appendChild(box);
    });
    $('deskStatus').textContent = keys.length + ' reports - ' + ST.ghRepo;
  }
  $('desk-refresh').addEventListener('click', refreshDesk);
  $('mt-refresh').addEventListener('click', pollFeed);

  // ---- Settings page ----------------------------------------------------------
  function loadSettingsIntoForm() {
    $('s-relayurl').value = ST.relayUrl;
    $('s-relaysecret').value = ST.relaySecret;
    $('s-ghrepo').value = ST.ghRepo;
    $('s-ghtoken').value = ST.ghToken;
    $('s-interval').value = String(ST.interval);
  }
  $('s-save').addEventListener('click', function () {
    ST.relayUrl = $('s-relayurl').value.trim();
    ST.relaySecret = $('s-relaysecret').value.trim();
    ST.ghRepo = $('s-ghrepo').value.trim() || DEFAULT_SETTINGS.ghRepo;
    ST.ghToken = $('s-ghtoken').value.trim();
    ST.interval = parseInt($('s-interval').value, 10) || 0;
    saveSettings(ST);
    setStatus($('s-status'), 'Saved.', 'ok');
    restartPolling();
    pollFeed();
  });

  // ---- polling loop -------------------------------------------------------------
  var pollTimer = null;
  function restartPolling() {
    if (pollTimer) clearInterval(pollTimer);
    if (ST.interval > 0) pollTimer = setInterval(pollFeed, ST.interval);
  }

  // ---- service worker + install -------------------------------------------------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('service-worker.js').catch(function () {});
    });
  }

  // ---- boot -----------------------------------------------------------------------
  loadSettingsIntoForm();
  updateSizeModeUI();
  setDot('off');
  pollFeed();
  restartPolling();
})();
