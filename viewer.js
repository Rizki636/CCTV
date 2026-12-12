/* Mode Pantau: live banyak kamera (WebRTC) + putar ulang rekaman dari Telegram. ES5. */
(function () {
  var S = window.CCTV, $ = S.$;

  var items = [];            // rekaman, urut lama -> baru
  var cur = -1;              // index di items yang sedang diputar
  var camInfo = {};          // id -> {id,name,active,last}
  var tiles = {};            // id -> tile live
  var peer = null, peerOpen = false, peerWait = [];
  var listTimer = null;

  /* penanda "sedang mengambil data" dengan hitungan detik */
  function ticker(el, base) {
    var t0 = Date.now();
    function upd() { el.textContent = '\u23F3 ' + base + ' (' + Math.round((Date.now() - t0) / 1000) + ' dtk)'; }
    upd();
    var id = setInterval(upd, 1000);
    return function () { clearInterval(id); };
  }

  /* ---------- login ---------- */
  function enter() {
    var pin = $('pin').value.replace(/^\s+|\s+$/g, '');
    if (!pin) return;
    if (!S.hasScriptUrl()) { $('gateMsg').textContent = 'config.js belum diisi URL Apps Script.'; return; }
    S.setPin(pin);
    $('btnLogin').disabled = true;
    var stopGate = ticker($('gateMsg'), 'Memeriksa PIN... kalau sinyal lemah ini bisa lama, tunggu saja');
    S.loadConfig().then(function () {
      stopGate();
      S.lsSet('cctv_cfg', JSON.stringify(S.cfg));
      show();
    }).catch(function (e) {
      stopGate();
      $('btnLogin').disabled = false;
      var cached = S.lsGet('cctv_cfg');
      if (cached && /Failed|timeout|merespon|NetworkError|Load failed/i.test(String(e.message))) {
        try { S.cfg = JSON.parse(cached); show(); return; } catch (x) {}
      }
      $('gateMsg').textContent = 'Gagal: ' + e.message;
    });
  }
  function show() {
    $('gate').className = 'card hide';
    $('app').className = '';
    loadCached();
    refresh();
    refreshCams();
    listTimer = setInterval(function () { if (!document.hidden) { refresh(true); refreshCams(); } }, 30000);
  }
  $('btnLogin').onclick = enter;
  $('pin').value = S.getPin();
  $('btnLogout').onclick = function () { S.setPin(''); S.lsSet('cctv_cfg', ''); location.reload(); };

  function tab(live) {
    $('tabLive').className = live ? 'on' : ''; $('tabRec').className = live ? '' : 'on';
    $('paneLive').className = live ? '' : 'hide'; $('paneRec').className = live ? 'hide' : '';
  }
  $('tabLive').onclick = function () { tab(true); };
  $('tabRec').onclick = function () { tab(false); };

  /* ---------- putar tampilan + layar penuh ---------- */
  function isFs(w) { return document.fullscreenElement === w || document.webkitFullscreenElement === w || /(^| )pfs( |$)/.test(w.className); }
  function fitCover() { return !!$('fitCover').checked; }

  function applyRot(video, deg) {
    var w = video.parentNode, W = w.clientWidth;
    var fit = 'object-fit:' + (fitCover() ? 'cover' : 'contain') + ';';
    var tf = deg === 180 ? 'rotate(180deg)' : 'none';
    if (isFs(w)) {
      w.style.height = '';
      var FW = w.clientWidth, FH = w.clientHeight;
      if (deg === 0 || deg === 180) {
        video.style.cssText = 'position:static;width:' + FW + 'px;height:' + FH + 'px;max-height:none;' + fit + 'transform:' + tf;
      } else {
        video.style.cssText = 'position:absolute;left:50%;top:50%;max-height:none;width:' + FH + 'px;height:' + FW + 'px;' + fit + 'transform:translate(-50%,-50%) rotate(' + deg + 'deg)';
      }
      return;
    }
    var r = (video.videoWidth && video.videoHeight) ? video.videoWidth / video.videoHeight : 16 / 9;
    if (deg === 0 || deg === 180) {
      w.style.height = '';
      video.style.cssText = 'width:100%;height:auto;position:static;transform:' + tf;
      return;
    }
    var H = Math.min(W * r, window.innerHeight * 0.72), vw = H, vh = H / r;
    w.style.height = H + 'px';
    video.style.cssText = 'position:absolute;left:50%;top:50%;max-height:none;width:' + vw + 'px;height:' + vh + 'px;transform:translate(-50%,-50%) rotate(' + deg + 'deg)';
  }

  var rotRegs = [];  // {video, key, deg}
  function regRot(video, key) {
    var reg = { video: video, key: key, deg: parseInt(S.lsGet(key) || '0', 10) || 0 };
    function go() { applyRot(video, reg.deg); }
    reg.go = go;
    video.addEventListener('loadedmetadata', go);
    video.addEventListener('resize', go);
    rotRegs.push(reg);
    go();
    return reg;
  }
  function unregRot(reg) { var i = rotRegs.indexOf(reg); if (i >= 0) rotRegs.splice(i, 1); }
  function allGo() {
    for (var i = 0; i < rotRegs.length; i++) rotRegs[i].go();
    setTimeout(function () { for (var j = 0; j < rotRegs.length; j++) rotRegs[j].go(); }, 250);
  }
  window.addEventListener('resize', allGo);
  document.addEventListener('fullscreenchange', allGo);
  document.addEventListener('webkitfullscreenchange', allGo);

  // default: isi layar (potong tepi) kecuali pernah dimatikan
  $('fitCover').checked = S.lsGet('cctv_fit') !== '0';
  $('fitCover').onchange = function () { S.lsSet('cctv_fit', $('fitCover').checked ? '1' : '0'); allGo(); };

  /* ---------- LIVE: satu tile per kamera aktif ---------- */
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function setStatus(t, txt, cls) { t.st.textContent = txt; t.st.className = 'pill ' + (cls || ''); }

  function makeTile(c) {
    var el = document.createElement('div');
    el.className = 'card tile';
    el.innerHTML =
      '<div class="head"><b>' + esc(c.name) + '</b><span class="pill">mati</span></div>' +
      '<div class="vw"><video autoplay playsinline muted></video><button class="fsx" type="button">✕</button></div>' +
      '<div class="row" style="margin-top:8px"><button class="btn bConn" type="button">Sambungkan</button><button class="btn alt bMute" type="button">🔇 Suara</button></div>' +
      '<div class="row"><button class="btn alt bRot" type="button">⟳ Putar tampilan</button><button class="btn alt bFs" type="button">⛶ Layar penuh</button></div>';
    $('tiles').appendChild(el);
    var t = {
      id: c.id, name: c.name, peerId: S.cfg.peer + '-' + c.id, el: el,
      st: el.querySelector('.pill'), wrap: el.querySelector('.vw'), video: el.querySelector('video'),
      bConn: el.querySelector('.bConn'), wanted: false, live: false, conn: null, timer: null, connTimer: null
    };
    t.reg = regRot(t.video, 'cctv_rot_' + c.id);
    el.querySelector('.bMute').onclick = function () {
      t.video.muted = !t.video.muted;
      this.textContent = t.video.muted ? '🔇 Suara' : '🔊 Suara';
    };
    el.querySelector('.bRot').onclick = function () { t.reg.deg = (t.reg.deg + 90) % 360; S.lsSet(t.reg.key, String(t.reg.deg)); t.reg.go(); };
    el.querySelector('.bFs').onclick = function () { goFs(t); };
    el.querySelector('.fsx').onclick = function () { leaveFs(t); };
    t.bConn.onclick = function () { if (t.wanted) tileStop(t); else tileConnect(t); };
    tiles[c.id] = t;
    return t;
  }

  function removeTile(t) {
    tileStop(t);
    unregRot(t.reg);
    if (t.el.parentNode) t.el.parentNode.removeChild(t.el);
    delete tiles[t.id];
  }

  function goFs(t) {
    var w = t.wrap, f = w.requestFullscreen || w.webkitRequestFullscreen;
    function pseudo() { w.className = 'vw pfs'; allGo(); }
    if (!f) { pseudo(); return; }
    var pr;
    try { pr = f.call(w); } catch (e) { pseudo(); return; }
    var lock = function () {
      try {
        var land = (t.video.videoWidth >= t.video.videoHeight) !== (t.reg.deg % 180 !== 0);
        screen.orientation.lock(land ? 'landscape' : 'portrait').catch(function () {});
      } catch (e) {}
    };
    if (pr && pr.then) pr.then(lock, pseudo); else lock();
  }
  function leaveFs(t) {
    t.wrap.className = 'vw';
    try { if (document.fullscreenElement === t.wrap) document.exitFullscreen(); else if (document.webkitFullscreenElement === t.wrap) document.webkitExitFullscreen(); } catch (e) {}
    try { screen.orientation.unlock(); } catch (e) {}
    allGo();
  }

  function tileByPeer(pid) { for (var k in tiles) { if (tiles.hasOwnProperty(k) && tiles[k].peerId === pid) return tiles[k]; } return null; }

  function closeConn(t) {
    clearTimeout(t.connTimer);
    var c = t.conn; t.conn = null;
    try { if (c) c.close(); } catch (e) {}
  }
  function tileRetry(t, ms) {
    clearTimeout(t.timer);
    if (t.wanted) t.timer = setTimeout(function () { tileConnect(t); }, ms);
  }
  function tileStop(t) {
    t.wanted = false; t.live = false;
    clearTimeout(t.timer); closeConn(t);
    try { t.video.srcObject = null; } catch (e) {}
    t.bConn.textContent = 'Sambungkan'; t.bConn.className = 'btn bConn';
    setStatus(t, 'mati', '');
  }

  function resetPeer() {
    var old = peer; peer = null; peerOpen = false; peerWait = [];
    for (var k in tiles) { if (tiles.hasOwnProperty(k)) { tiles[k].conn = null; tiles[k].live = false; } }
    try { if (old) old.destroy(); } catch (e) {}
  }

  function ensurePeer(cb) {
    if (peer && peerOpen) { cb(); return; }
    peerWait.push(cb);
    if (peer) return;
    if (typeof Peer === 'undefined') {
      for (var k in tiles) { if (tiles.hasOwnProperty(k)) setStatus(tiles[k], 'browser tidak mendukung live', 'bad'); }
      peerWait = []; return;
    }
    var p;
    try { p = new Peer(undefined, S.peerOptions()); } catch (e) { peerWait = []; return; }
    peer = p; peerOpen = false;
    p.on('open', function () {
      if (peer !== p) return;
      peerOpen = true;
      var w = peerWait; peerWait = [];
      for (var i = 0; i < w.length; i++) w[i]();
    });
    p.on('call', function (call) {
      var t = tileByPeer(call.peer);
      if (!t || !t.wanted) { try { call.close(); } catch (e) {} return; }
      call.answer();
      call.on('stream', function (st) {
        t.live = true; clearTimeout(t.connTimer);
        if ('srcObject' in t.video) t.video.srcObject = st; else t.video.src = URL.createObjectURL(st);
        try { var pr = t.video.play(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
        setStatus(t, 'LIVE', 'ok');
        t.reg.go();
      });
      call.on('close', function () {
        if (t.live) { t.live = false; setStatus(t, 'terputus', 'warn'); closeConn(t); tileRetry(t, 4000); }
      });
    });
    p.on('error', function (e) {
      if (peer !== p) return;
      var type = e && e.type, msg = String((e && e.message) || '');
      if (type === 'peer-unavailable') {
        for (var k in tiles) {
          if (tiles.hasOwnProperty(k) && msg.indexOf(tiles[k].peerId) >= 0) {
            setStatus(tiles[k], 'kamera offline', 'warn'); closeConn(tiles[k]); tileRetry(tiles[k], 12000);
          }
        }
        return;
      }
      resetPeer();
      for (var j in tiles) { if (tiles.hasOwnProperty(j) && tiles[j].wanted) { setStatus(tiles[j], 'server live bermasalah', 'warn'); tileRetry(tiles[j], 12000); } }
    });
    p.on('disconnected', function () { try { if (peer === p && !p.destroyed) p.reconnect(); } catch (e) {} });
  }

  function tileConnect(t) {
    t.wanted = true;
    t.bConn.textContent = 'Putuskan'; t.bConn.className = 'btn red bConn';
    setStatus(t, 'menyambung...', 'warn');
    ensurePeer(function () {
      if (!t.wanted || !peer) return;
      closeConn(t);
      var c = peer.connect(t.peerId, { reliable: true });
      t.conn = c;
      t.connTimer = setTimeout(function () {
        if (t.conn === c && !t.live) { setStatus(t, 'kamera tidak menjawab', 'warn'); closeConn(t); tileRetry(t, 10000); }
      }, 25000);
      c.on('close', function () { if (t.conn === c) { t.conn = null; t.live = false; setStatus(t, 'terputus', 'warn'); tileRetry(t, 5000); } });
      c.on('error', function () { if (t.conn === c) { closeConn(t); tileRetry(t, 8000); } });
    });
  }

  var camBusy = false;
  function refreshCams() {
    if (camBusy) return;   // jangan menumpuk permintaan kalau sinyal lambat
    camBusy = true;
    var note = $('camNote'), first = !$('tiles').children.length;
    note.className = 'card';
    var stopTick = ticker(note, 'Mengambil daftar kamera yang aktif... kalau sinyal lemah ini bisa lama, tunggu saja');
    S.apiGet({ action: 'cams' }).then(function (j) {
      stopTick(); camBusy = false;
      note.className = 'card hide';
      var active = {}, n = 0;
      camInfo = {};
      (j.cams || []).forEach(function (c) {
        camInfo[c.id] = c;
        if (c.active) {
          active[c.id] = 1; n++;
          if (!tiles[c.id]) makeTile(c);
          else { tiles[c.id].name = c.name; tiles[c.id].el.querySelector('b').textContent = c.name; }
        }
      });
      for (var id in tiles) {
        if (tiles.hasOwnProperty(id) && !active[id] && !tiles[id].wanted && !tiles[id].live) removeTile(tiles[id]);
      }
      var count = 0; for (var k in tiles) { if (tiles.hasOwnProperty(k)) count++; }
      $('noCam').className = count ? 'card hide' : 'card';
      $('hLive').textContent = n ? (n + ' kamera aktif') : 'tidak ada';
      $('hLive').className = n ? 'ok' : 'dim';
      fillCamSel(); renderList();
    }, function (e) {
      stopTick(); camBusy = false;
      note.className = 'card';
      note.innerHTML = '';
      var sp = document.createElement('span'); sp.className = 'warn';
      sp.textContent = '\u26A0 Gagal mengambil daftar kamera (' + e.message + '). Akan dicoba lagi otomatis. ';
      var bt = document.createElement('button'); bt.type = 'button'; bt.className = 'btn sm alt'; bt.textContent = 'Coba lagi sekarang';
      bt.onclick = refreshCams;
      note.appendChild(sp); note.appendChild(bt);
      $('hLive').textContent = 'belum diketahui'; $('hLive').className = 'warn';
    });
  }

  /* ---------- REKAMAN ---------- */
  function camName(id) { return (camInfo[id] && camInfo[id].name) || (id ? id : 'Kamera'); }

  function loadCached() {
    var c = S.lsGet('cctv_list');
    if (c) { try { items = JSON.parse(c); build(); } catch (e) {} }
  }

  var listBusy = false;
  function refresh(quiet) {
    if (listBusy) return;
    listBusy = true;
    var stopL = quiet ? function () {} : ticker($('listNote'), 'Mengambil daftar rekaman... kalau sinyal lemah ini bisa lama');
    S.apiGet({ action: 'list', limit: 600 }).then(function (j) {
      stopL(); listBusy = false;
      items = j.items || [];   // ganti seluruh daftar, jadi yang dihapus di Sheet ikut hilang
      S.lsSet('cctv_list', JSON.stringify(items));
      build();
      $('listNote').textContent = items.length ? items.length + ' rekaman di daftar.' : 'Belum ada rekaman.';
    }, function (e) {
      stopL(); listBusy = false;
      $('listNote').textContent = 'Gagal memuat (' + e.message + '). Menampilkan daftar terakhir yang tersimpan di hp ini.';
    });
  }
  $('btnRefresh').onclick = function () { refresh(); refreshCams(); };

  function fillCamSel() {
    var sel = $('camSel'), keep = sel.value, ids = {}, order = [], i;
    for (i = 0; i < items.length; i++) { var c = items[i].c || ''; if (!ids[c]) { ids[c] = 1; order.push(c); } }
    for (var k in camInfo) { if (camInfo.hasOwnProperty(k) && !ids[k]) { ids[k] = 1; order.push(k); } }
    sel.innerHTML = '';
    var o = document.createElement('option'); o.value = '*'; o.textContent = 'Semua kamera'; sel.appendChild(o);
    for (i = 0; i < order.length; i++) { var x = document.createElement('option'); x.value = order[i]; x.textContent = camName(order[i]); sel.appendChild(x); }
    sel.value = keep && (keep === '*' || ids[keep]) ? keep : '*';
  }

  function build() {
    var h = $('hLast');
    if (items.length) {
      var last = items[items.length - 1].t, age = (Date.now() - last) / 1000;
      h.textContent = S.fmtTime(last) + ' (' + S.ago(last) + ')';
      h.className = age > 240 ? 'bad' : 'ok';
    } else { h.textContent = '-'; h.className = ''; }

    var dates = [], seen = {};
    for (var i = items.length - 1; i >= 0; i--) {
      var d = S.fmtDate(items[i].t);
      if (!seen[d]) { seen[d] = 1; dates.push(d); }
    }
    var sel = $('dateSel'), keep = sel.value;
    sel.innerHTML = '';
    for (var k = 0; k < dates.length; k++) { var o = document.createElement('option'); o.value = dates[k]; o.textContent = dates[k]; sel.appendChild(o); }
    if (keep && seen[keep]) sel.value = keep;
    fillCamSel();
    renderList();
  }
  $('dateSel').onchange = renderList;
  $('camSel').onchange = renderList;

  function renderList() {
    var d = $('dateSel').value, cs = $('camSel').value || '*', box = $('list');
    box.innerHTML = '';
    var multi = false, firstC = null;
    for (var q = 0; q < items.length; q++) { if (firstC === null) firstC = items[q].c || ''; else if ((items[q].c || '') !== firstC) { multi = true; break; } }
    for (var i = items.length - 1; i >= 0; i--) {
      (function (idx) {
        var it = items[idx];
        if (S.fmtDate(it.t) !== d) return;
        if (cs !== '*' && (it.c || '') !== cs) return;
        var div = document.createElement('div');
        div.className = 'item' + (idx === cur ? ' on' : '');
        div.setAttribute('data-i', idx);
        div.innerHTML = '<span>' + S.fmtTime(it.t) + (multi || cs === '*' && it.c ? ' · ' + esc(camName(it.c)) : '') + '</span><span>' + (it.d || '?') + ' dtk · ' + S.fmtSize(it.s) + '</span>';
        div.onclick = function () { play(idx); };
        box.appendChild(div);
      })(i);
    }
  }

  function mark() {
    var nodes = $('list').children;
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].className = 'item' + (parseInt(nodes[i].getAttribute('data-i'), 10) === cur ? ' on' : '');
    }
  }

  function play(idx) {
    var it = items[idx]; if (!it) return;
    cur = idx; mark();
    var info = $('plInfo');
    info.textContent = 'Menyiapkan ' + camName(it.c) + ' ' + S.fmtDate(it.t) + ' ' + S.fmtTime(it.t) + '...';
    S.tgFileUrl(it.fid).then(function (url) {
      if (cur !== idx) return;
      var v = $('pl');
      v.src = url;
      info.textContent = 'Memutar ' + camName(it.c) + ' · ' + S.fmtDate(it.t) + ' ' + S.fmtTime(it.t) + ' (' + (it.d || '?') + ' dtk)';
      var a = $('dl'); a.href = url; a.className = 'btn alt';
      var pr = v.play(); if (pr && pr.catch) pr.catch(function () {});
    }, function (e) {
      info.textContent = 'Gagal ambil rekaman: ' + e.message + ' (sinyal lemah? coba lagi)';
    });
  }

  var pl = $('pl');
  var plReg = regRot(pl, 'cctv_rot_rec');
  $('btnRotRec').onclick = function () { plReg.deg = (plReg.deg + 90) % 360; S.lsSet(plReg.key, String(plReg.deg)); plReg.go(); };

  /* WebM dari MediaRecorder tidak punya durasi -> dibetulkan supaya bisa digeser */
  pl.addEventListener('loadedmetadata', function () {
    if (pl.duration === Infinity) {
      var fix = function () { pl.removeEventListener('timeupdate', fix); pl.currentTime = 0; var pr = pl.play(); if (pr && pr.catch) pr.catch(function () {}); };
      pl.addEventListener('timeupdate', fix);
      pl.currentTime = 1e101;
    }
  });
  pl.addEventListener('ended', function () {
    if (!$('autoNext').checked || cur < 0) return;
    var c = items[cur] ? (items[cur].c || '') : '';
    for (var i = cur + 1; i < items.length; i++) { if ((items[i].c || '') === c) { play(i); return; } }
  });

  /* kalau PIN sudah tersimpan, langsung masuk */
  if (S.getPin() && S.hasScriptUrl()) enter();
})();
