/* Fungsi bersama (ditulis gaya ES5 supaya jalan di browser hp lama) */
(function (w) {
  var C = w.CCTV_CONFIG || {};
  var S = { cfg: null };

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  S.$ = function (id) { return document.getElementById(id); };

  S.getPin = function () { try { return localStorage.getItem('cctv_pin') || ''; } catch (e) { return ''; } };
  S.setPin = function (v) { try { localStorage.setItem('cctv_pin', v); } catch (e) {} };
  S.lsGet = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  S.lsSet = function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} };

  S.fmtTime = function (ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  S.fmtDate = function (ms) { var d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  S.stamp = function (ms) {
    var d = new Date(ms);
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  };
  S.fmtSize = function (b) {
    if (!b) return '-';
    if (b < 1048576) return Math.round(b / 1024) + ' KB';
    return (b / 1048576).toFixed(1) + ' MB';
  };
  S.ago = function (ms) {
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return s + ' dtk lalu';
    if (s < 3600) return Math.round(s / 60) + ' mnt lalu';
    if (s < 86400) return Math.floor(s / 3600) + ' jam ' + Math.round((s % 3600) / 60) + ' mnt lalu';
    return Math.floor(s / 86400) + ' hari lalu';
  };

  S.timeout = function (p, ms, msg) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { rej(new Error(msg || 'timeout')); }, ms);
      p.then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); });
    });
  };

  function checkJson(r) {
    return r.json().then(function (j) {
      if (!j || !j.ok) throw new Error((j && j.error) || 'gagal');
      return j;
    });
  }

  S.hasScriptUrl = function () { return C.scriptUrl && C.scriptUrl.indexOf('GANTI_') !== 0; };

  S.apiGet = function (params) {
    var q = ['key=' + encodeURIComponent(S.getPin())];
    for (var k in params) { if (params.hasOwnProperty(k)) q.push(k + '=' + encodeURIComponent(params[k])); }
    return S.timeout(fetch(C.scriptUrl + '?' + q.join('&')), 45000, 'Apps Script tidak merespon').then(checkJson);
  };

  S.apiPost = function (obj) {
    obj.key = S.getPin();
    return S.timeout(fetch(C.scriptUrl, { method: 'POST', body: JSON.stringify(obj) }), 90000, 'Apps Script tidak merespon').then(checkJson);
  };

  S.loadConfig = function () {
    return S.apiGet({ action: 'config' }).then(function (j) {
      if (!j.token || !j.chat || !j.peer) throw new Error('Setup belum lengkap (token/chat id/peer kosong). Jalankan setup() dan findChatId() di Apps Script.');
      S.cfg = j;
      return j;
    });
  };

  S.peerOptions = function () {
    var o = { debug: 0, config: { iceServers: C.iceServers || [{ urls: 'stun:stun.l.google.com:19302' }] } };
    if (C.peerHost) { o.host = C.peerHost; o.port = C.peerPort || 443; o.path = C.peerPath || '/'; o.secure = C.peerSecure !== false; }
    return o;
  };

  /* getFile Telegram: coba langsung, kalau diblokir CORS pakai Apps Script */
  S.tgFileUrl = function (fid) {
    var tok = S.cfg.token;
    function mk(path) { return 'https://api.telegram.org/file/bot' + tok + '/' + path; }
    return S.timeout(fetch('https://api.telegram.org/bot' + tok + '/getFile?file_id=' + encodeURIComponent(fid)), 15000, 'getFile timeout')
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j.ok) throw new Error(j.description || 'getFile gagal'); return mk(j.result.file_path); })
      .catch(function () {
        return S.apiGet({ action: 'file', fid: fid }).then(function (j) { return mk(j.path); });
      });
  };

  w.CCTV = S;
})(window);
