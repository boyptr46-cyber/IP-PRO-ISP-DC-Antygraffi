# AntyRemote PC Agent (Windows / Linux / macOS)

Agen ringan buatan sendiri untuk menghubungkan PC Anda ke Web Dashboard AntyRemote lewat internet (tanpa UltraViewer / AnyDesk / TeamViewer).

## Cara Cepat Jalankan di Windows
1. Buka **Web Dashboard AntyRemote** di browser, lalu klik **"+ Tambah PC"**.
2. Isi Nama PC & PIN keamanan -> klik **Simpan**.
3. Klik **"Download config.json"** dan simpan file `config.json` di folder yang sama dengan `start_agent.bat`.
4. Klik 2x **`start_agent.bat`**.
   - Pertama kali berjalan, script otomatis menginstall dependensi Python di `.venv`.
   - Setelah muncul `[ONLINE] Terhubung ke Dashboard`, PC Anda langsung berstatus **ONLINE** di Web Dashboard dan siap diremot dari PC atau HP!

## Membuat File `.exe` Mandiri (Opsional)
Jalankan **`build_exe.bat`** di PC Windows — akan menghasilkan `dist\AntyRemoteAgent.exe` yang bisa langsung dijalankan tanpa perlu Python lagi (cukup letakkan `config.json` di folder yang sama).

## Fitur Agent
- **Layar Realtime & Multi-Monitor**: Atur FPS, kualitas, resolusi, dan ganti monitor dari browser.
- **Kontrol Mouse & Keyboard**: Klik, drag, scroll, ketik, dan shortcut Windows.
- **Transfer File Dua Arah**: Jelajahi folder PC, upload file ke PC, atau download file dari PC.
- **Clipboard Copy-Paste Sinkron**: Otomatis sinkron antara PC & browser.
- **Audio Sistem Windows (WASAPI)**: Dengarkan suara dari PC target langsung di browser.
- **Aman**: Menggunakan koneksi terenkripsi WSS + Secret Token + PIN + Login Google. Tekan `Ctrl+C` di jendela Agent kapan saja untuk langsung memutus sesi.
