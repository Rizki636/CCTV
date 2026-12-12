/* Mode Kamera: rekam per potongan -> upload ke Telegram -> catat ke Sheet; live lewat WebRTC.
   Ditulis gaya ES5 supaya jalan di browser hp lama. */
(function () {
  var S = window.CCTV, $ = S.$;

  var Q = {
    hemat:  { h: 240, vb: 150000, ab: 24000 },
    normal: { h: 480, vb: 400000, ab: 32000 },
    tajam:  { h: 720, vb: 800000, ab: 48000 }
  };
  var MAX_UPLOAD = 15000000; // batas aman 15 MB per potongan (Telegram: bot hanya bisa unduh <= 20 MB)
  var MAXQ = 20;             // maksimum potongan yang ditahan di RAM saat internet putus

  var stream = null, running = false, restarting = false;
  var curRec = null, segTimer = null, segN = 0, segStart = 0, segMs = 60000, qual = Q.normal, mime = '';
  var queue = [], busy = false, sent = 0, fails = 0, dropped = 0, lastSent = 0, retryMs = 5000;
  var mode = 'langsung', proxyWins = 0;
  var peer = null, viewers = {}, peerTimer = null, wl = null;
  var camId = S.lsGet('cctv_camid');
  if (!camId) { camId = 'c' + Math.random().toString(36).slice(2, 7); S.lsSet('cctv_camid', camId); }
  var camName = 'Kamera 1', baseSegMs = 60000;
  var viewerUrl = location.href.replace(/camera\.html.*$/, 'viewer.html');

  /* ---------- UI helpers ---------- */
  function setState(t, cls) { var e = $('sState'); e.textContent = t; e.className = cls || ''; }
  function setMsg(t, cls) { var e = $('sMsg'); e.textContent = t || '-'; e.className = cls || 'dim'; }
  function liveTxt(t, cls) { var e = $('sLive'); e.textContent = t; e.className = cls || ''; }
  function countViewers() { var n = 0; for (var k in viewers) { if (viewers.hasOwnProperty(k)) n++; } return n; }
  function updLive() { if (peer && peer.open) liveTxt('siap (' + countViewers() + ' penonton)', 'ok'); }

  /* ---------- cek kompatibilitas ---------- */
  (function compat() {
    var hasGum = !!((navigator.mediaDevices && navigator.mediaDevices.getUserMedia) || navigator.webkitGetUserMedia);
    var rows = [
      ['HTTPS (wajib untuk kamera)', (typeof window.isSecureContext !== 'undefined') ? window.isSecureContext : (location.protocol === 'https:' || location.hostname === 'localhost'), true],
      ['Akses kamera', hasGum, true],
      ['Perekam video (MediaRecorder)', typeof MediaRecorder !== 'undefined', true],
      ['fetch + Promise', typeof fetch !== 'undefined' && typeof Promise !== 'undefined', true],
      ['Live view (WebRTC)', typeof RTCPeerConnection !== 'undefined' || typeof webkitRTCPeerConnection !== 'undefined', false]
    ];
    var html = '<b>Cek hp ini</b>', fatal = false;
    for (var i = 0; i < rows.length; i++) {
      var ok = rows[i][1];
      if (!ok && rows[i][2]) fatal = true;
      html += '<div class="kv"><span>' + rows[i][0] + '</span><b class="' + (ok ? 'ok' : (rows[i][2] ? 'bad' : 'warn')) + '">' + (ok ? 'OK' : (rows[i][2] ? 'TIDAK ADA' : 'tidak ada (live mati, rekaman tetap jalan)')) + '</b></div>';
    }
    if (fatal) html += '<p class="note bad">Browser hp ini belum cukup. Coba pakai browser lain (mis. Firefox versi lama yang masih mendukung hp ini) atau perbarui Chrome/WebView dari Play Store.</p>';
    $('compat').innerHTML = html;
    if (fatal) $('btnStart').disabled = true;
  })();

  /* ---------- kamera ---------- */
  function gum(c) {
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) return navigator.mediaDevices.getUserMedia(c);
    var f = navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
    if (!f) return Promise.reject(new Error('Browser tidak mendukung kamera'));
    return new Promise(function (res, rej) { f.call(navigator, c, res, rej); });
  }

  function openCamera() {
    var wantMic = $('mic').checked, face = $('face').value;
    var big = Math.max(qual.w, qual.h), small = Math.min(qual.w, qual.h), ori = $('ori').value;
    var cw = qual.w, ch = qual.h;
    if (ori === 'portrait') { cw = small; ch = big; } else if (ori === 'landscape') { cw = big; ch = small; }
    function vcon(exact) {
      return { facingMode: exact ? { exact: face } : { ideal: face }, width: { ideal: cw }, height: { ideal: ch }, aspectRatio: { ideal: cw / ch }, frameRate: { ideal: 15, max: 20 } };
    }
    // urutan percobaan: kamera yang DIMINTA persis -> kamera yang diminta (longgar) -> kamera apa saja
    function attempt(audio) {
      return gum({ video: vcon(true), audio: audio })
        .catch(function () { return gum({ video: vcon(false), audio: audio }); })
        .catch(function () { return gum({ video: true, audio: audio }); });
    }
    return attempt(wantMic)
      .catch(function (e) { if (wantMic) return attempt(false); throw e; })
      .then(function (s) {
        stream = s;
        var pv = $('pv');
        if ('srcObject' in pv) pv.srcObject = s; else pv.src = URL.createObjectURL(s);
        try { var pr0 = pv.play(); if (pr0 && pr0.catch) pr0.catch(function () {}); } catch (e) {}
        var tracks = s.getTracks();
        for (var i = 0; i < tracks.length; i++) {
          tracks[i].onended = function () { if (running && !restarting) restartCamera(); };
        }
        if (!s.getAudioTracks().length && wantMic) setMsg('Mikrofon tidak aktif, rekam tanpa suara', 'warn');
      });
  }

  function stopTracks() {
    if (stream) { var t = stream.getTracks(); for (var i = 0; i < t.length; i++) { try { t[i].onended = null; t[i].stop(); } catch (e) {} } }
    stream = null;
  }

  function restartCamera() {
    restarting = true;
    setState('kamera terputus, mencoba lagi...', 'warn');
    clearTimeout(segTimer);
    try { if (curRec && curRec.state !== 'inactive') curRec.stop(); } catch (e) {}
    closeViewers();
    stopTracks();
    (function attempt() {
      if (!running) { restarting = false; return; }
      openCamera().then(function () {
        restarting = false;
        setState('merekam', 'ok');
        startSegment();
      }, function (e) {
        setMsg('Kamera gagal: ' + (e && e.name || e) + ' (coba lagi 10 dtk)', 'bad');
        setTimeout(attempt, 10000);
      });
    })();
  }

  /* ---------- perekam ---------- */
  function pickMime() {
    var c = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'];
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    for (var i = 0; i < c.length; i++) { if (MediaRecorder.isTypeSupported(c[i])) return c[i]; }
    return '';
  }

  function startSegment() {
    if (!running || !stream) return;
    var chunks = [], t0 = Date.now(), rec;
    var opts = { videoBitsPerSecond: qual.vb, audioBitsPerSecond: qual.ab };
    if (mime) opts.mimeType = mime;
    try { rec = new MediaRecorder(stream, opts); }
    catch (e) {
      try { rec = new MediaRecorder(stream); }
      catch (e2) { setMsg('MediaRecorder gagal: ' + e2.message, 'bad'); return; }
    }
    rec.ondataavailable = function (ev) { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
    rec.onstop = function () {
      if (chunks.length) enqueue(new Blob(chunks, { type: 'video/webm' }), t0, Date.now() - t0);
    };
    rec.onerror = function (ev) { setMsg('Error rekam: ' + ((ev.error && ev.error.name) || ''), 'bad'); };
    try { rec.start(2000); } catch (e3) { rec.start(); }
    curRec = rec; segN++; segStart = t0;
    clearTimeout(segTimer);
    segTimer = setTimeout(function () {
      var old = rec;
      startSegment(); // mulai potongan baru dulu supaya tidak ada celah
      try { if (old.state !== 'inactive') old.stop(); } catch (e) {}
    }, segMs);
  }

  /* ---------- antrian upload ---------- */
  function enqueue(blob, t, dur) {
    queue.push({ blob: blob, name: 'cctv-' + camId + '-' + S.stamp(t) + '.webm', t: t, dur: dur, meta: null, indexed: false });
    if (queue.length > MAXQ) { queue.splice(busy ? 1 : 0, 1); dropped++; }
    pump();
  }

  function toB64(blob) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { var s = String(fr.result); res(s.substring(s.indexOf(',') + 1)); };
      fr.onerror = function () { rej(new Error('baca file gagal')); };
      fr.readAsDataURL(blob);
    });
  }

  function sendTelegram(it, cap) {
    function direct() {
      var fd = new FormData();
      fd.append('chat_id', S.cfg.chat);
      fd.append('caption', cap);
      fd.append('disable_notification', 'true');
      fd.append('document', it.blob, it.name);
      return S.timeout(fetch('https://api.telegram.org/bot' + S.cfg.token + '/sendDocument', { method: 'POST', body: fd }), 120000, 'upload timeout')
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j.ok) throw new Error(j.description || 'Telegram menolak');
          it.meta = { mid: j.result.message_id, fid: j.result.document.file_id };
        });
    }
    function proxy() {
      return toB64(it.blob).then(function (b64) {
        return S.apiPost({ action: 'upload', data: b64, n: it.name, t: it.t, s: it.blob.size, d: Math.round(it.dur / 1000), cap: cap, c: camId });
      }).then(function (j) { it.meta = { mid: j.mid, fid: j.fid }; it.indexed = true; });
    }
    if (mode === 'proxy') return proxy();
    return direct().then(function () { proxyWins = 0; }, function () {
      return proxy().then(function () {
        proxyWins++;
        if (proxyWins >= 2) {
          mode = 'proxy';
          if (segMs < 120000) segMs = Math.min(120000, segMs * 4); // hemat kuota Apps Script
          setMsg('Upload langsung diblokir, pakai jalur perantara (potongan diperpanjang)', 'warn');
        }
      });
    });
  }

  function upload(it) {
    var cap = '📹 ' + S.fmtDate(it.t) + ' ' + S.fmtTime(it.t) + ' · ' + Math.round(it.dur / 1000) + ' dtk';
    var p = it.meta ? Promise.resolve() : sendTelegram(it, cap);
    return p.then(function () {
      if (it.indexed) return;
      return S.apiPost({ action: 'add', t: it.t, mid: it.meta.mid, fid: it.meta.fid, s: it.blob.size, d: Math.round(it.dur / 1000), n: it.name, c: camId })
        .then(function () { it.indexed = true; });
    });
  }

  function pump() {
    if (busy || !queue.length) return;
    busy = true;
    var it = queue[0];
    upload(it).then(function () {
      var i = queue.indexOf(it); if (i >= 0) queue.splice(i, 1);
      sent++; lastSent = Date.now(); retryMs = 5000; busy = false;
      it.blob = null;
      pump();
    }, function (err) {
      busy = false; fails++;
      setMsg('Upload gagal: ' + (err && err.message || err) + ' (ulang ' + Math.round(retryMs / 1000) + ' dtk)', 'warn');
      setTimeout(pump, retryMs);
      retryMs = Math.min(60000, retryMs * 2);
    });
  }

  /* ---------- live (WebRTC via PeerJS) ---------- */
  function closeViewers() { for (var k in viewers) { if (viewers.hasOwnProperty(k)) dropViewer(k); } }

  function dropViewer(id) {
    var v = viewers[id]; if (!v) return;
    delete viewers[id];
    try { v.call.close(); } catch (e) {}
    try { v.conn.close(); } catch (e) {}
    updLive();
  }

  function callViewer(conn) {
    if (!stream || !peer) return;
    dropViewer(conn.peer);
    var call;
    try { call = peer.call(conn.peer, stream); } catch (e) { return; }
    if (!call) return;
    viewers[conn.peer] = { conn: conn, call: call };
    call.on('close', function () { if (viewers[conn.peer] && viewers[conn.peer].call === call) dropViewer(conn.peer); });
    call.on('error', function () {});
    updLive();
  }

  function recyclePeer(ms) {
    var old = peer; peer = null;
    closeViewers();
    try { if (old) old.destroy(); } catch (e) {}
    clearTimeout(peerTimer);
    if (running) peerTimer = setTimeout(startPeer, ms);
  }

  function startPeer() {
    if (typeof Peer === 'undefined' || peer) return;
    var p;
    try { p = new Peer(S.cfg.peer + '-' + camId, S.peerOptions()); } catch (e) { liveTxt('tidak didukung hp ini', 'warn'); return; }
    peer = p;
    liveTxt('menghubungkan...', 'warn');
    p.on('open', function () { updLive(); });
    p.on('connection', function (conn) {
      conn.on('open', function () { callViewer(conn); });
      conn.on('close', function () { if (viewers[conn.peer] && viewers[conn.peer].conn === conn) dropViewer(conn.peer); });
      conn.on('error', function () { if (viewers[conn.peer] && viewers[conn.peer].conn === conn) dropViewer(conn.peer); });
    });
    p.on('disconnected', function () {
      liveTxt('terputus, mencoba lagi...', 'warn');
      setTimeout(function () { if (peer === p && !p.destroyed) { try { p.reconnect(); } catch (e) {} } }, 4000);
    });
    p.on('error', function (e) {
      var t = e && e.type;
      if (t === 'unavailable-id') { liveTxt('menunggu id lama bebas...', 'warn'); recyclePeer(8000); }
      else if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') { liveTxt('server live bermasalah', 'warn'); recyclePeer(15000); }
    });
    p.on('close', function () { if (peer === p) recyclePeer(5000); });
  }


  /* ---------- notifikasi ke Telegram lewat Apps Script ---------- */
  function sendEvent(type, extra) {
    var o = { action: 'event', type: type, cam: camId, name: camName, url: viewerUrl };
    if (extra) { for (var k in extra) { if (extra.hasOwnProperty(k)) o[k] = extra[k]; } }
    try { S.apiPost(o).then(function () {}, function () {}); } catch (e) {}
  }

  var batteryHooked = false;
  function watchBattery() {
    if (batteryHooked || !navigator.getBattery) return;
    batteryHooked = true;
    navigator.getBattery().then(function (bt) {
      var sent = {}, low = false, wasCharging = bt.charging;
      function lv() { return Math.round(bt.level * 100); }
      function chk() {
        if (!running) return;
        if (bt.charging) {
          sent = {};
          if (low) { low = false; segMs = baseSegMs; }
          wasCharging = true;
          return;
        }
        if (wasCharging) { wasCharging = false; sendEvent('battery', { level: lv(), unplugged: true }); }
        var ths = [5, 10, 20];
        for (var i = 0; i < ths.length; i++) {
          if (lv() <= ths[i]) {
            if (!sent[ths[i]]) { for (var k = i; k < ths.length; k++) sent[ths[k]] = 1; sendEvent('battery', { level: lv() }); }
            break;
          }
        }
        if (lv() <= 10 && !low) { low = true; baseSegMs = segMs; segMs = 15000; } // potongan pendek supaya sedikit yang hilang
      }
      bt.addEventListener('levelchange', chk);
      bt.addEventListener('chargingchange', chk);
      chk();
    }, function () {});
  }

  /* ---------- layar tetap menyala ---------- */
  function requestWake() {
    try {
      if (navigator.wakeLock && navigator.wakeLock.request) {
        navigator.wakeLock.request('screen').then(function (l) { wl = l; }, function () {});
      }
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && running) requestWake(); });

  /* ---------- mulai / berhenti ---------- */
  function saveOpts() {
    S.lsSet('cctv_seg', $('seg').value); S.lsSet('cctv_qual', $('qual').value); S.lsSet('cctv_mic', $('mic').checked ? '1' : '0'); S.lsSet('cctv_ori', $('ori').value); S.lsSet('cctv_rat', $('rat').value); S.lsSet('cctv_name', $('camname').value); S.lsSet('cctv_face', $('face').value);
  }
  function loadOpts() {
    var a = S.lsGet('cctv_seg'), b = S.lsGet('cctv_qual'), c = S.lsGet('cctv_mic'), o = S.lsGet('cctv_ori');
    if (o) $('ori').value = o;
    if (S.lsGet('cctv_rat')) $('rat').value = S.lsGet('cctv_rat');
    if (S.lsGet('cctv_name')) $('camname').value = S.lsGet('cctv_name');
    if (S.lsGet('cctv_face')) $('face').value = S.lsGet('cctv_face');
    if (a) $('seg').value = a; if (b) $('qual').value = b; if (c) $('mic').checked = c === '1';
    $('pin').value = S.getPin();
  }

  function start(auto) {
    var pin = $('pin').value.replace(/^\s+|\s+$/g, '');
    if (!pin) { setMsg('Isi PIN dulu', 'bad'); return; }
    if (!S.hasScriptUrl()) { setMsg('config.js belum diisi URL Apps Script', 'bad'); return; }
    S.setPin(pin); saveOpts();
    camName = ($('camname').value.replace(/^\s+|\s+$/g, '') || 'Kamera') ;
    var qq = Q[$('qual').value] || Q.normal, rat = parseFloat($('rat').value) || 1.7778;
    qual = { w: Math.round(qq.h * rat / 2) * 2, h: qq.h, vb: qq.vb, ab: qq.ab };
    var wantSeg = parseInt($('seg').value, 10) * 1000;
    var maxSeg = Math.floor(MAX_UPLOAD / ((qual.vb + qual.ab) / 8)) * 1000;
    segMs = Math.min(wantSeg, maxSeg); baseSegMs = segMs;
    mime = pickMime();
    $('btnStart').disabled = true;
    setState('menghubungi server...', 'warn');
    S.loadConfig().then(function () { return openCamera(); }).then(function () {
      S.lsSet('cctv_auto', '1');
      running = true;
      setState('merekam', 'ok');
      setMsg('-', 'dim');
      $('setup').className = 'card hide';
      $('btnStop').className = 'btn red'; $('btnBlack').className = 'btn alt';
      startSegment(); startPeer(); requestWake();
      sendEvent('start'); watchBattery();
    }).catch(function (e) {
      $('btnStart').disabled = false;
      var m = (e && e.message) || (e && e.name) || String(e);
      setState('gagal mulai', 'bad'); setMsg(m, 'bad');
      if (auto) setTimeout(function () { start(true); }, 15000);
    });
  }

  function stop() {
    sendEvent('stop');
    running = false;
    S.lsSet('cctv_auto', '0');
    clearTimeout(segTimer); clearTimeout(peerTimer);
    try { if (curRec && curRec.state !== 'inactive') curRec.stop(); } catch (e) {}
    closeViewers();
    try { if (peer) peer.destroy(); } catch (e) {}
    peer = null;
    stopTracks();
    try { if (wl) wl.release(); } catch (e) {}
    $('pv').srcObject = null;
    setState('berhenti (sisa antrian tetap diupload)', 'warn');
    liveTxt('-', '');
    $('setup').className = 'card'; $('btnStart').disabled = false;
    $('btnStop').className = 'btn red hide'; $('btnBlack').className = 'btn alt hide';
  }

  $('btnStart').onclick = function () { start(false); };
  $('btnStop').onclick = stop;
  $('btnBlack').onclick = function () { $('blackout').style.display = 'block'; };
  $('blackout').onclick = function () { $('blackout').style.display = 'none'; };

  setInterval(function () {
    $('sSeg').textContent = running ? ('#' + segN + ' (' + Math.round((Date.now() - segStart) / 1000) + '/' + Math.round(segMs / 1000) + ' dtk)') : '-';
    $('sSent').textContent = sent;
    $('sLast').textContent = lastSent ? S.fmtTime(lastSent) + ' (' + S.ago(lastSent) + ')' : '-';
    $('sQ').textContent = queue.length + ' / ' + fails + ' / ' + dropped;
    $('sMode').textContent = mode === 'proxy' ? 'perantara Apps Script' : 'langsung ke Telegram';
  }, 1000);

  window.addEventListener('online', function () { retryMs = 1000; pump(); });

  /* ---------- lanjut otomatis kalau halaman dibuka ulang ---------- */
  loadOpts();
  if (S.lsGet('cctv_auto') === '1' && S.getPin()) {
    setMsg('Melanjutkan otomatis...', 'warn');
    start(true);
  }
})();
