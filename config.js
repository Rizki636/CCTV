// ====== PENGATURAN (edit file ini setelah deploy Apps Script) ======
window.CCTV_CONFIG = {
  // URL Web App dari Apps Script (berakhiran /exec)
  scriptUrl: 'https://script.google.com/macros/s/AKfycbzZtN2KGfpcU4ucK5ARTlTR8jELihKByDCZzg3BA6S9mvMxHZats2mIFmGHR_05ZDacOA/exec',

  // Server perantara untuk live view (gratis, publik). Biarkan default.
  // peerHost: '0.peerjs.com', peerPort: 443, peerPath: '/', peerSecure: true,

  // Server STUN/TURN untuk live view. STUN saja sudah cukup di banyak jaringan.
  // Kalau live sering gagal tersambung lewat data seluler, tambahkan TURN gratis
  // (mis. daftar gratis di metered.ca -> Open Relay) lalu isi di sini:
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
    // { urls: 'turn:HOST:443?transport=tcp', username: 'USER', credential: 'PASS' }
  ]
};
