/* Mode Pantau: live (WebRTC) + putar ulang rekaman dari Telegram. */
(function () {
  var S = window.CCTV, $ = S.$;

  var peer = null, conn = null, liveWanted = false, liveTimer = null, connTimer = null;
  var items = [];          // urut dari lama -> baru
  var shown = [];          // item yang tampil (sesuai tanggal), urut baru -> lama
  var cur = -1;            // index di items
  var listTimer = null;

  function hLive(t, cls) { var e = $('hLive'); e.textContent = t; e.className = cls || ''; }

  /* ---------- login ---------- */
  function enter() {
    var pin = $('pin').value.replace(/^\s+|\s+$/g, '');
    if (!pin) return;
    if (!S.hasScriptUrl()) { $('gateMsg').textContent = 'config.js belum diisi URL Apps Script.'; return; }
    S.setPin(pin);
    $('btnLogin').disabled = true;
    $('gateMsg').textContent = 'Memeriksa...';
    S.loadConfig().then(function () {
      $('gate').className = 'card hide';
      $('app').className = '';
      loadCached();
      refresh();
      listTimer = setInterval(function () { if (!document.hidden) refresh(true); }, 30000);
    }).catch(function (e) {
      $('btnLogin').disabled = false;
      var cached = S.lsGet('cctv_cfg');
      if (cached && /Failed|timeout|merespon|NetworkError|Load failed/i.test(String(e.message))) {
        // sinyal buruk: pakai konfigurasi tersimpan supaya tetap bisa buka daftar rekaman lama
        try { S.cfg = JSON.parse(cached); $('gate').className = 'card hide'; $('app').className = ''; loadCached(); refresh(); return; } catch (x) {}
      }
      $('gateMsg').textContent = 'Gagal: ' + e.message;
    });
  }
  $('btnLogin').onclick = enter;
  $('pin').value = S.getPin();
  $('btnLogout').onclick = function () { S.setPin(''); S.lsSet('cctv_cfg', ''); location.reload(); };

  /* simpan konfigurasi biar bisa dipakai saat sinyal jelek */
  var origLoad = S.loadConfig;
  S.loadConfig = function () { return origLoad().then(function (j) { S.lsSet('cctv_cfg', JSON.stringify(j)); return j; }); };

  /* ---------- tab ---------- */
  function tab(live) {
    $('tabLive').className = live ? 'on' : ''; $('tabRec').className = live ? '' : 'on';
    $('paneLive').className = live ? '' : 'hide'; $('paneRec').className = live ? 'hide' : '';
  }
  $('tabLive').onclick = function () { tab(true); };
  $('tabRec').onclick = function () { tab(false); };

  /* ---------- LIVE ---------- */
  function clearLive() {
    clearTimeout(liveTimer); clearTimeout(connTimer);
    try { if (conn) conn.close(); } catch (e) {}
    try { if (peer) peer.destroy(); } catch (e) {}
    conn = null; peer = null;
  }
  function retryLive(ms) {
    clearTimeout(liveTimer);
    if (liveWanted) liveTimer = setTimeout(connectLive, ms);
  }
  function connectLive() {
    clearLive();
    if (!liveWanted) return;
    if (typeof Peer === 'undefined') { hLive('browser tidak mendukung', 'bad'); return; }
    hLive('menyambung...', 'warn');
    var p;
    try { p = new Peer(undefined, S.peerOptions()); } catch (e) { hLive('gagal: ' + e.message, 'bad'); return; }
    peer = p;
    p.on('open', function () {
      var c = p.connect(S.cfg.peer, { reliable: true });
      conn = c;
      connTimer = setTimeout(function () { if (peer === p) { hLive('kamera tidak menjawab (offline/sinyal lemah)', 'warn'); clearLive(); retryLive(10000); } }, 25000);
      c.on('close', function () { if (peer === p) { hLive('terputus', 'warn'); clearLive(); retryLive(5000); } });
      c.on('error', function () { if (peer === p) { clearLive(); retryLive(8000); } });
    });
    p.on('call', function (call) {
      call.answer();
      call.on('stream', function (st) {
        clearTimeout(connTimer);
        var v = $('lv');
        if ('srcObject' in v) v.srcObject = st; else v.src = URL.createObjectURL(st);
        try { var pr0 = v.play(); if (pr0 && pr0.catch) pr0.catch(function () {}); } catch (e) {}
        hLive('LIVE', 'ok');
      });
      call.on('close', function () { if (peer === p) { hLive('terputus', 'warn'); clearLive(); retryLive(4000); } });
    });
    p.on('error', function (e) {
      if (peer !== p) return;
      var t = e && e.type;
      hLive(t === 'peer-unavailable' ? 'kamera offline' : 'server live bermasalah (' + t + ')', 'warn');
      clearLive(); retryLive(12000);
    });
    p.on('disconnected', function () { /* biarkan timeout yang menangani */ });
  }
  $('btnLive').onclick = function () {
    liveWanted = !liveWanted;
    $('btnLive').textContent = liveWanted ? 'Putuskan' : 'Sambungkan';
    $('btnLive').className = liveWanted ? 'btn red' : 'btn';
    if (liveWanted) connectLive(); else { clearLive(); hLive('mati', ''); var v = $('lv'); try { v.srcObject = null; } catch (e) {} }
  };
  $('btnMute').onclick = function () {
    var v = $('lv'); v.muted = !v.muted;
    $('btnMute').textContent = v.muted ? '🔇 Suara' : '🔊 Suara';
  };

  /* ---------- REKAMAN ---------- */
  function loadCached() {
    var c = S.lsGet('cctv_list');
    if (c) { try { items = JSON.parse(c); build(); } catch (e) {} }
  }

  function refresh(quiet) {
    if (!quiet) $('listNote').textContent = 'Memuat daftar...';
    S.apiGet({ action: 'list', limit: 600 }).then(function (j) {
      items = j.items || [];   // ganti seluruh daftar, jadi yang dihapus di Sheet ikut hilang
      S.lsSet('cctv_list', JSON.stringify(items));
      build();
      $('listNote').textContent = items.length ? items.length + ' rekaman di daftar.' : 'Belum ada rekaman.';
    }, function (e) {
      $('listNote').textContent = 'Gagal memuat (' + e.message + '). Menampilkan daftar terakhir yang tersimpan di hp ini.';
    });
  }
  $('btnRefresh').onclick = function () { refresh(); };

  function build() {
    var h = $('hLast');
    if (items.length) {
      var last = items[items.length - 1].t, age = (Date.now() - last) / 1000;
      h.textContent = S.fmtTime(last) + ' (' + S.ago(last) + ')';
      h.className = age > 240 ? 'bad' : 'ok';
    } else { h.textContent = '-'; h.className = ''; }

    // tanggal
    var dates = [], seen = {};
    for (var i = items.length - 1; i >= 0; i--) {
      var d = S.fmtDate(items[i].t);
      if (!seen[d]) { seen[d] = 1; dates.push(d); }
    }
    var sel = $('dateSel'), keep = sel.value;
    sel.innerHTML = '';
    for (var k = 0; k < dates.length; k++) { var o = document.createElement('option'); o.value = dates[k]; o.textContent = dates[k]; sel.appendChild(o); }
    if (keep && seen[keep]) sel.value = keep;
    renderList();
  }
  $('dateSel').onchange = renderList;

  function renderList() {
    var d = $('dateSel').value, box = $('list');
    box.innerHTML = '';
    shown = [];
    for (var i = items.length - 1; i >= 0; i--) { if (S.fmtDate(items[i].t) === d) shown.push(i); }
    for (var k = 0; k < shown.length; k++) {
      (function (idx) {
        var it = items[idx];
        var div = document.createElement('div');
        div.className = 'item' + (idx === cur ? ' on' : '');
        div.setAttribute('data-i', idx);
        div.innerHTML = '<span>' + S.fmtTime(it.t) + '</span><span>' + (it.d || '?') + ' dtk · ' + S.fmtSize(it.s) + '</span>';
        div.onclick = function () { play(idx); };
        box.appendChild(div);
      })(shown[k]);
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
    info.textContent = 'Menyiapkan ' + S.fmtDate(it.t) + ' ' + S.fmtTime(it.t) + '...';
    S.tgFileUrl(it.fid).then(function (url) {
      if (cur !== idx) return;
      var v = $('pl');
      v.src = url;
      info.textContent = 'Memutar ' + S.fmtDate(it.t) + ' ' + S.fmtTime(it.t) + ' (' + (it.d || '?') + ' dtk)';
      var a = $('dl'); a.href = url; a.className = 'btn alt';
      var pr = v.play(); if (pr && pr.catch) pr.catch(function () {});
    }, function (e) {
      info.textContent = 'Gagal ambil rekaman: ' + e.message + ' (sinyal lemah? coba lagi)';
    });
  }

  /* WebM dari MediaRecorder tidak punya durasi -> dibetulkan supaya bisa digeser */
  var pl = $('pl');
  pl.addEventListener('loadedmetadata', function () {
    if (pl.duration === Infinity) {
      var fix = function () { pl.removeEventListener('timeupdate', fix); pl.currentTime = 0; var pr = pl.play(); if (pr && pr.catch) pr.catch(function () {}); };
      pl.addEventListener('timeupdate', fix);
      pl.currentTime = 1e101;
    }
  });
  pl.addEventListener('ended', function () {
    if (!$('autoNext').checked) return;
    // lanjut ke rekaman yang lebih baru (satu indeks di atasnya pada items)
    if (cur >= 0 && cur + 1 < items.length) play(cur + 1);
  });


  /* ---------- putar tampilan (0/90/180/270) + layar penuh ---------- */
  function isFs(w) { return document.fullscreenElement === w || document.webkitFullscreenElement === w; }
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
  var rotFns = [];
  function setupRot(videoId, btnId, key) {
    var vid = $(videoId), deg = parseInt(S.lsGet(key) || '0', 10) || 0;
    function go() { applyRot(vid, deg); }
    $(btnId).onclick = function () { deg = (deg + 90) % 360; S.lsSet(key, String(deg)); go(); };
    vid.addEventListener('loadedmetadata', go);
    vid.addEventListener('resize', go);
    window.addEventListener('resize', go);
    rotFns.push(go);
    go();
  }
  setupRot('lv', 'btnRotLive', 'cctv_rot_live');
  setupRot('pl', 'btnRotRec', 'cctv_rot_rec');
  function allGo() { for (var i = 0; i < rotFns.length; i++) rotFns[i](); setTimeout(function () { for (var j = 0; j < rotFns.length; j++) rotFns[j](); }, 250); }
  document.addEventListener('fullscreenchange', allGo);
  document.addEventListener('webkitfullscreenchange', allGo);
  $('fitCover').checked = S.lsGet('cctv_fit') === '1';
  $('fitCover').onchange = function () { S.lsSet('cctv_fit', $('fitCover').checked ? '1' : '0'); allGo(); };

  $('btnFsLive').onclick = function () {
    var w = $('lvw'), f = w.requestFullscreen || w.webkitRequestFullscreen;
    if (!f) { alert('Layar penuh tidak didukung browser ini. Pakai tombol Putar tampilan.'); return; }
    var pr = f.call(w);
    var lock = function () { try { screen.orientation.lock('landscape').catch(function () {}); } catch (e) {} };
    if (pr && pr.then) pr.then(lock, function () {}); else lock();
  };

  /* kalau PIN sudah tersimpan, langsung masuk */
  if (S.getPin() && S.hasScriptUrl()) enter();
})();
