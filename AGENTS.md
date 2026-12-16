# Aturan Kolaborasi & Auto-Update Chat (Multi-Akun)

Proyek ini dikerjakan bersama oleh 2 orang menggunakan akun Antigravity yang berbeda (Akun Allen dan Akun Boyptr) melalui repository GitHub ini. Ikuti aturan berikut di **setiap percakapan** tanpa perlu diminta ulang:

## 1. Wajib di Awal Percakapan Baru
Sebelum menjawab pesan pertama dari user di percakapan baru:
1. Jalankan `git pull --rebase` untuk memastikan file lokal dan `CHAT_LOG.md` sudah paling baru dari GitHub.
2. Baca file `CHAT_LOG.md` untuk mengetahui konteks terakhir, progres yang sudah selesai, dan tugas berikutnya.
3. Di awal balasan pertama, tampilkan kotak ringkasan singkat (**"Status Terakhir dari CHAT_LOG.md"**) berisi 2–4 poin agar user langsung melihat kelanjutan dari sesi sebelumnya dan tidak bingung melihat chat baru.

## 2. Wajib Auto-Update `CHAT_LOG.md`
Setiap kali selesai mengerjakan perintah, perubahan kode, atau keputusan penting:
1. Tambahkan entri baru di bagian **paling atas** daftar riwayat pada `CHAT_LOG.md` dengan format:
   - **Waktu (WIB)**
   - **Permintaan / Topik**
   - **Yang Sudah Dikerjakan**
   - **File Terkait** (jika ada)
   - **Langkah Selanjutnya (Next Steps)**
2. Perbarui juga bagian **"Status Saat Ini"** di bagian atas `CHAT_LOG.md` agar selalu mencerminkan kondisi terbaru.
3. Lakukan `git add CHAT_LOG.md` (beserta perubahan file lain yang relevan), `git commit`, dan `git push origin main` agar akun lain langsung mendapatkan pembaruan terbaru.

## 3. Bahasa & Gaya
- Gunakan Bahasa Indonesia yang jelas, ringkas, dan langsung ke inti.
- Jangan menimpa atau menghapus riwayat lama di `CHAT_LOG.md` (cukup tambahkan entri baru di bagian atas).
