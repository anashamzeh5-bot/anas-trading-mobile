/* ANAS Trading - mobile PWA, phase 2
 * Talks to ANAS_CloudBridge.mq5 through the Apps Script cloud relay (Code.gs).
 * No build step - plain JS, runs straight off the static files.
 */
(function () {
  'use strict';

  // ---- settings (persisted in this browser only) -------------------------
  var SETTINGS_KEY = 'anas_trading_settings_v1';
  var DEFAULT_SETTINGS = {
    relayUrl: '', relaySecret: '',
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
  function pnlColor(v) { return v >= 0 ? 'var(--green)' : 'var(--red)'; }

  // ---- navigation -----------------------------------------------------------
  var PAGES = ['dashboard', 'trade', 'mytrades', 'signals', 'ledger', 'settings'];
  function showPage(name) {
    PAGES.forEach(function (p) {
      $('page-' + p).classList.toggle('active', p === name);
    });
    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-page') === name);
    });
    if (name === 'ledger' && !LEDGER.loaded) refreshLedger();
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
    renderRisk();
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

  // age is in H4 bars back from "now" (0 = current/forming bar). Turn it into a
  // rough human time span so "age":39 reads as something useful.
  function barsAgoText(ageBars) {
    var hours = ageBars * 4;
    if (hours < 24) return hours + 'h ago';
    var days = Math.round(hours / 24);
    return days + 'd ago';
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
    // Most recent first.
    rows.sort(function (a, b) { return (a[1].age || 0) - (b[1].age || 0); });
    el.innerHTML = rows.map(function (r) {
      var sym = r[0], sig = r[1];
      var dir = sig.dir || 'none';
      var dirLabel = dir === 'buy' ? 'BUY' : dir === 'sell' ? 'SELL' : 'NONE';
      var dirColor = dir === 'buy' ? 'var(--green)' : dir === 'sell' ? 'var(--red)' : 'var(--sub)';
      var c = FEED.data.charts[sym];
      var digits = (c && c.tick && c.tick.digits) || 5;
      var priceRows = '';
      if (sig.entry != null) priceRows += '<div class="item-row"><span>Entry</span><span>' + fmt(sig.entry, digits) + '</span></div>';
      if (sig.sl != null) priceRows += '<div class="item-row"><span>Stop loss</span><span>' + fmt(sig.sl, digits) + '</span></div>';
      if (sig.tp1 != null) priceRows += '<div class="item-row"><span>Target 1</span><span>' + fmt(sig.tp1, digits) + '</span></div>';
      if (sig.tp2 != null) priceRows += '<div class="item-row"><span>Target 2</span><span>' + fmt(sig.tp2, digits) + '</span></div>';
      if (sig.tp3 != null) priceRows += '<div class="item-row"><span>Target 3</span><span>' + fmt(sig.tp3, digits) + '</span></div>';
      var approxNote = sig.attached === false
        ? '<div class="item-row"><span class="muted" style="font-size:11px;">No live chart for this pair - using default indicator settings, not your tuned profile</span></div>'
        : '';
      return '<div class="item">' +
        '<div class="item-head"><span class="item-sym">' + sym + '</span>' +
        '<span style="color:' + dirColor + ';font-weight:700;">' + dirLabel + '</span></div>' +
        '<div class="item-row"><span>Grade</span><span>' + (sig.grade != null ? sig.grade : '-') + '</span></div>' +
        '<div class="item-row"><span>Signal age</span><span>' + barsAgoText(sig.age || 0) + '</span></div>' +
        priceRows +
        approxNote +
        '</div>';
    }).join('');
  }

  // ---- Ledger / P&L / exposure (reads the relay's Google Sheet) -------------------
  var LEDGER = { loaded: false, busy: false };

  // Same default numbers as the Warn/Breach inputs in ANAS_CloudBridge.mq5 (v1.07's
  // risk monitor). These are a starting-point assumption, not tuned to this account -
  // if you change the EA's inputs, change these to match so the badges here agree
  // with the phone alerts CloudBridge actually sends.
  var RISK_LIMITS = {
    marginWarn: 25, marginBreach: 40,          // margin used, % of equity
    floatWarn: 4, floatBreach: 7,              // floating loss, % of equity
    posWarn: 8, posBreach: 12,                 // open position count
    groupWarn: 0.06, groupBreach: 0.10         // gross lots in one correlated group
  };
  function riskGroupOf(sym) {
    var s = String(sym || '').toUpperCase();
    if (s.indexOf('XAU') >= 0 || s.indexOf('XAG') >= 0) return 'Metals';
    if (s.indexOf('BRENT') >= 0 || s.indexOf('OIL') >= 0 || s.indexOf('WTI') >= 0) return 'Energy';
    if (s.indexOf('US30') >= 0 || s.indexOf('US100') >= 0 || s.indexOf('US500') >= 0 || s.indexOf('US2000') >= 0 ||
      s.indexOf('JPN225') >= 0 || s.indexOf('GER') >= 0 || s.indexOf('SPOT') >= 0 || s.indexOf('NAS') >= 0 ||
      s.indexOf('SPX') >= 0 || s.indexOf('DOW') >= 0) return 'Indices';
    return 'FX';
  }
  function levelColor(level) {
    return level === 'breach' ? 'var(--red)' : level === 'warn' ? 'var(--amber)' : 'var(--green)';
  }
  function levelOf(value, warn, breach) {
    if (value >= breach) return 'breach';
    if (value >= warn) return 'warn';
    return 'ok';
  }
  function badge(level) {
    var label = level === 'breach' ? 'BREACH' : level === 'warn' ? 'WARN' : 'OK';
    return '<span style="color:' + levelColor(level) + ';font-weight:700;">' + label + '</span>';
  }

  function renderRisk() {
    if (!FEED.data) return;
    var acc = FEED.data.account || {};
    var positions = positionsList();
    var floating = positions.reduce(function (s, p) { return s + (parseFloat(p.profit) || 0); }, 0);
    var margin = parseFloat(acc.margin) || 0;
    var equity = parseFloat(acc.equity) || 0;
    var marginPct = equity > 0 ? (margin / equity * 100) : 0;
    var floatLossPct = (equity > 0 && floating < 0) ? (-floating / equity * 100) : 0;

    var marginLevel = levelOf(marginPct, RISK_LIMITS.marginWarn, RISK_LIMITS.marginBreach);
    var floatLevel = levelOf(floatLossPct, RISK_LIMITS.floatWarn, RISK_LIMITS.floatBreach);
    var posLevel = levelOf(positions.length, RISK_LIMITS.posWarn, RISK_LIMITS.posBreach);

    $('risk-openct').innerHTML = positions.length + ' ' + badge(posLevel);
    $('risk-floating').textContent = fmt(floating, 2);
    $('risk-floating').style.color = pnlColor(floating);
    $('risk-marginpct').innerHTML = (equity > 0 ? fmt(marginPct, 1) + '% ' : '- ') + badge(marginLevel);
    $('risk-marginlevel').textContent = margin > 0 ? fmt(equity / margin * 100, 1) + '%' : (positions.length ? 'no margin used' : '-');

    var bySym = {}, byGroup = {};
    positions.forEach(function (p) {
      var sym = p.symbol || '?';
      bySym[sym] = bySym[sym] || { buy: 0, sell: 0 };
      var vol = parseFloat(p.volume) || 0;
      if (p.side === 'sell') bySym[sym].sell += vol; else bySym[sym].buy += vol;
      var grp = riskGroupOf(sym);
      byGroup[grp] = (byGroup[grp] || 0) + vol;
    });
    var keys = Object.keys(bySym).sort();
    var el = $('riskBySymbol');
    var rows = [];
    if (floatLevel !== 'ok') {
      rows.push('<div class="item-row"><span>Floating loss</span><span>' + fmt(floatLossPct, 1) + '% of equity ' + badge(floatLevel) + '</span></div>');
    }
    Object.keys(byGroup).sort().forEach(function (g) {
      var lots = byGroup[g];
      var gl = levelOf(lots, RISK_LIMITS.groupWarn, RISK_LIMITS.groupBreach);
      rows.push('<div class="item-row"><span>' + g + ' group</span><span>' + fmt(lots, 2) + ' lots ' + (gl !== 'ok' ? badge(gl) : '') + '</span></div>');
    });
    keys.forEach(function (s) {
      var b = bySym[s];
      var parts = [];
      if (b.buy) parts.push('buy ' + fmt(b.buy, 2));
      if (b.sell) parts.push('sell ' + fmt(b.sell, 2));
      rows.push('<div class="item-row"><span>' + s + '</span><span>' + parts.join(' / ') + '</span></div>');
    });
    el.innerHTML = rows.length ? rows.join('') : '<div class="muted">No open exposure.</div>';
  }

  function renderPnlSummary(rows) {
    var total = 0, wins = 0, weekTotal = 0;
    var weekCutoff = Date.now() - 7 * 86400 * 1000;
    rows.forEach(function (r) {
      var p = parseFloat(r['Profit']) || 0;
      total += p;
      if (p > 0) wins++;
      var t = Date.parse(r['Time (UTC)']);
      if (!isNaN(t) && t >= weekCutoff) weekTotal += p;
    });
    $('pnl-total').textContent = fmt(total, 2);
    $('pnl-total').style.color = pnlColor(total);
    $('pnl-count').textContent = rows.length;
    $('pnl-winrate').textContent = rows.length ? fmt(wins / rows.length * 100, 1) + '%' : '-';
    $('pnl-week').textContent = fmt(weekTotal, 2);
    $('pnl-week').style.color = pnlColor(weekTotal);
  }

  function renderLedgerTrades(rows) {
    var el = $('ledgerTrades');
    if (!rows.length) { el.innerHTML = '<div class="muted">No closed trades yet.</div>'; return; }
    var recent = rows.slice(-20).reverse();
    el.innerHTML = recent.map(function (r) {
      var p = parseFloat(r['Profit']) || 0;
      var side = String(r['Side'] || '').toLowerCase();
      return '<div class="item">' +
        '<div class="item-head"><span class="item-sym">' + r['Symbol'] + '</span>' +
        '<span class="item-side-' + (side === 'sell' ? 'sell' : 'buy') + '">' + side.toUpperCase() + ' ' + fmt(r['Volume'], 2) + '</span></div>' +
        '<div class="item-row"><span>' + (r['Time (UTC)'] ? new Date(r['Time (UTC)']).toLocaleString() : '') + '</span>' +
        '<span style="color:' + pnlColor(p) + '">' + fmt(p, 2) + '</span></div>' +
        '</div>';
    }).join('');
  }

  function renderCashflow(rows) {
    var el = $('ledgerCashflow');
    if (!rows.length) { el.innerHTML = '<div class="muted">No deposits/withdrawals recorded.</div>'; return; }
    var recent = rows.slice(-20).reverse();
    el.innerHTML = recent.map(function (r) {
      var amt = parseFloat(r['Amount']) || 0;
      return '<div class="item-row"><span>' +
        (r['Time (UTC)'] ? new Date(r['Time (UTC)']).toLocaleDateString() : '') + ' - ' + (r['Type'] || '') + '</span>' +
        '<span style="color:' + pnlColor(amt) + '">' + fmt(amt, 2) + '</span></div>';
    }).join('');
  }

  function renderEquitySnap(rows) {
    if (!rows.length) { $('eq-asof').textContent = 'No snapshots yet.'; return; }
    var last = rows[rows.length - 1];
    $('eq-balance').textContent = fmt(last['Balance'], 2);
    $('eq-equity').textContent = fmt(last['Equity'], 2);
    $('eq-asof').textContent = last['Timestamp (UTC)'] ? 'As of ' + new Date(last['Timestamp (UTC)']).toLocaleString() : '';
  }

  function refreshLedger() {
    if (LEDGER.busy) return;
    if (!ST.relayUrl || !ST.relaySecret) { $('ledgerStatus').textContent = 'Set the relay URL and secret in My rules first.'; return; }
    LEDGER.busy = true;
    $('ledgerStatus').textContent = 'Loading...';
    Promise.all([
      relayGet('ledger_read', '&limit=1000'),
      relayGet('cashflow_read', '&limit=500'),
      relayGet('equity_read', '&limit=50')
    ]).then(function (res) {
      LEDGER.loaded = true; LEDGER.busy = false;
      var ledgerRows = res[0].rows || [];
      var cashflowRows = res[1].rows || [];
      var equityRows = res[2].rows || [];
      renderPnlSummary(ledgerRows);
      renderLedgerTrades(ledgerRows);
      renderCashflow(cashflowRows);
      renderEquitySnap(equityRows);
      $('ledgerStatus').textContent = ledgerRows.length + ' closed trades - updated ' + new Date().toLocaleTimeString();
    }).catch(function (err) {
      LEDGER.busy = false;
      $('ledgerStatus').textContent = 'Could not load: ' + err.message;
    });
  }
  $('ledger-refresh').addEventListener('click', refreshLedger);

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

  $('mt-refresh').addEventListener('click', pollFeed);

  // ---- Settings page ----------------------------------------------------------
  function loadSettingsIntoForm() {
    $('s-relayurl').value = ST.relayUrl;
    $('s-relaysecret').value = ST.relaySecret;
    $('s-interval').value = String(ST.interval);
  }
  $('s-save').addEventListener('click', function () {
    ST.relayUrl = $('s-relayurl').value.trim();
    ST.relaySecret = $('s-relaysecret').value.trim();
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
