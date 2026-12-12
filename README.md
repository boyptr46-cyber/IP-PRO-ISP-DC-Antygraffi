# antigrafiti By Tenzu Cekking IP Prox

Aplikasi **Node.js Proxy Scanner & Klasifikasi ISP vs Datacenter (DC)** dengan dashboard modern, dukungan **Whoer.net + Multi-Engine**, **Hidden CMD**, dan **ekstrak hasil terpisah antara ISP dan DC**.

## Fitur Utama

1. **Aplikasi Node.js** — Cepat, ringan, mendukung pemindaian paralel (1–40 threads) untuk protokol `HTTP`, `HTTPS`, `SOCKS5`, `SOCKS4`, serta cek IP langsung.
2. **Smart `run.bat` (Instalasi Awal Sekali Saja)** — Saat pertama kali dijalankan, `run.bat` otomatis menjalankan `npm install` satu kali. Pada pemakaian berikutnya, `node_modules` sudah terdeteksi sehingga langsung menjalankan aplikasi tanpa menginstal ulang.
3. **Hidden CMD** — Server Node.js berjalan di latar belakang tanpa jendela CMD terbuka (menggunakan `launcher.vbs` / `run-hidden.vbs`). Untuk menghentikan server, cukup klik tombol **Matikan** di dashboard atau jalankan `stop.bat`.
4. **Dukungan `target.txt`** — Langsung memuat, mengedit, menyimpan, atau mengimpor daftar proxy dari `target.txt` (format `ip:port`, `ip:port:user:pass`, `http://...`, `socks5://...`, `socks4://...`, atau IP langsung).
5. **Informasi Lengkap & Akurat** — Menampilkan **Exit IP**, **Negara + Bendera**, **Latency (`ms`)**, **Tipe (`ISP` atau `DC`)**, **ISP/Organisasi & ASN**, serta **Engine sumber**.
   - **Smart Consensus (Rekomendasi)**: Menggabungkan **Whoer.net** + **ipapi.is** + **ip-api.com** + analisis ASN untuk klasifikasi ISP vs DC yang sangat akurat dan tahan rate-limit.
   - **Whoer.net Priority**: Memprioritaskan `whoer.net` dengan fallback otomatis jika terkena limit/Cloudflare.
   - **ipapi.is** & **ip-api.com**: Dapat dipilih langsung sesuai kebutuhan.
6. **Ekstrak Terpisah ISP & DC** — Hasil scan otomatis dipisahkan dan disimpan ke folder `output/`:
   - `output/isp.txt` — Khusus proxy LIVE bertipe **ISP** (diurutkan dari ping tercepat)
   - `output/dc.txt` — Khusus proxy LIVE bertipe **DC / Datacenter** (diurutkan dari ping tercepat)
   - `output/dead.txt` — Daftar proxy mati / timeout
   - `output/report.csv` & `output/report.json` — Laporan lengkap semua kolom

## Cara Menjalankan (Windows)

1. Pastikan [Node.js LTS](https://nodejs.org/) sudah terinstal.
2. Masukkan daftar proxy Anda ke file `target.txt` (atau langsung tempel di dashboard).
3. Klik dua kali **`run.bat`** (atau **`run-hidden.vbs`** untuk benar-benar tanpa kilatan CMD).
   - Pertama kali jalan: otomatis instal paket `npm` satu kali.
   - Berikutnya: langsung jalan di latar belakang (Hidden CMD) dan membuka dashboard di `http://localhost:3456`.
4. Untuk mematikan server latar belakang, klik tombol **Matikan** di pojok kanan atas dashboard atau klik dua kali **`stop.bat`**.

## Cara Menjalankan (Linux / macOS / Terminal)

```bash
npm install
npm start
```
Lalu buka `http://localhost:3456`.
