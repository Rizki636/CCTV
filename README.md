# CCTV Rumah (gratis: GitHub Pages + Telegram + Google Sheet/Apps Script)

Hp bekas merekam per potongan (default 60 detik), tiap potongan langsung dikirim ke chat bot Telegram milikmu lalu dibuang dari memori hp bekas. Daftar rekaman dicatat di Google Sheet. Hp utama membuka `viewer.html` untuk live dan putar ulang.

## 1. Bot Telegram
1. Di Telegram, chat **@BotFather** -> `/newbot` -> ikuti langkahnya -> simpan **token**.
2. Buka bot barumu, tekan **Start**, kirim "halo".
3. Bungkam notifikasi chat bot itu (supaya hp utama tidak bunyi tiap menit).

## 2. Google Sheet + Apps Script
1. Buat Google Sheet baru (nama bebas).
2. Menu **Ekstensi -> Apps Script**. Hapus isi default, tempel isi `apps-script/Code.gs`.
3. Di fungsi `setup()` isi `TOKEN` (dari BotFather) dan `KEY` (PIN panjang buatanmu, jangan angka pendek). Simpan.
4. Pilih fungsi `setup` -> **Run** -> izinkan akses saat diminta.
5. Pilih fungsi `findChatId` -> **Run** (lihat Log: "CHAT ID tersimpan").
6. (Opsional) Run `tes` -> bot kirim "CCTV siap" ke Telegram.
7. **Deploy -> New deployment -> jenis Web app** -> Execute as: **Me**, Who has access: **Anyone** -> Deploy -> salin URL berakhiran `/exec`.
8. Setelah itu kosongkan lagi TOKEN/KEY di `setup()` kalau mau (nilai sudah tersimpan di Script Properties).

> Kalau nanti mengubah Code.gs: **Deploy -> Manage deployments -> edit -> Version: New version**.

## 3. GitHub Pages
1. Buat repo baru, upload semua isi folder ini (kecuali boleh abaikan `README.md`).
2. Buka `config.js`, ganti `GANTI_DENGAN_URL_WEB_APP_APPS_SCRIPT` dengan URL dari langkah 2.7.
3. Repo -> **Settings -> Pages** -> Branch `main`, folder `/ (root)` -> Save.
4. Alamatnya: `https://USERNAME.github.io/NAMA-REPO/`

Tidak ada rahasia di repo. Token bot dan ID live disimpan di Apps Script dan baru dikirim ke perangkat yang memasukkan PIN yang benar.

## 4. Dipakai
**Hp bekas:** buka `.../camera.html` -> isi PIN -> Mulai -> izinkan kamera/mikrofon. Colok charger, aktifkan "Stay awake" di Opsi Pengembang kalau ada, dan matikan penghemat daya untuk browser itu. Tombol "Layar hitam" menggelapkan layar tapi kamera tetap jalan. Kalau browser tertutup/restart, buka lagi halaman itu dan rekaman lanjut sendiri.

**Hp utama:** buka `.../viewer.html` -> PIN -> tab **Live** atau **Rekaman**. Tab Rekaman menyimpan daftar terakhir di hp, jadi tetap terbuka walau sinyal jelek (videonya sendiri tetap butuh sinyal untuk diputar).

## Catatan
- Rekaman berformat WebM (hasil MediaRecorder browser). Putar lewat halaman Pantau; kalau diunduh, pakai VLC/pemutar yang mendukung WebM.
- Live memakai WebRTC peer-to-peer lewat server PeerJS publik gratis. Di sebagian operator seluler perlu server TURN; isi di `config.js` (bagian `iceServers`).
- Batas gratis Apps Script: waktu eksekusi total sekitar 90 menit/hari. Mode normal memakai satu panggilan kecil per potongan, jadi aman untuk sehari. Kalau halaman kamera menampilkan "Jalur upload: perantara Apps Script", potongan otomatis diperpanjang untuk menghemat kuota.
- Telegram: bot hanya bisa mengunduh file sampai 20 MB, makanya potongan dibatasi sekitar 15 MB.
