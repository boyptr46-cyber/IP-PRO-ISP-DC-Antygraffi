"""
AntyRemote Windows/Cross-Platform PC Agent
Menghubungkan PC target ke Relay Server Anda sendiri (tanpa UltraViewer/AnyDesk).
Fitur:
- Live screen streaming (multi-monitor, FPS & kualitas adaptif)
- Kontrol penuh Mouse & Keyboard (pyautogui / ctypes)
- Transfer File dua arah + Remote File Explorer
- Clipboard Copy-Paste sinkron dua arah
- Streaming Audio sistem Windows (WASAPI loopback via pyaudiowpatch / sounddevice)
- Auto-reconnect otomatis jika internet sempat putus
"""

import asyncio
import base64
import hashlib
import io
import json
import os
import platform
import shutil
import socket
import struct
import sys
import threading
import time
from pathlib import Path

try:
    import mss
    from PIL import Image
    import pyautogui
    import pyperclip
    import websockets
except ImportError as exc:
    print(f"[ERROR] Dependensi belum lengkap: {exc}")
    print("Jalankan: pip install -r requirements.txt")
    sys.exit(1)

# Optional WASAPI loopback audio capture for Windows
AUDIO_BACKEND = None
try:
    import pyaudiowpatch as pyaudio_mod  # type: ignore
    AUDIO_BACKEND = "pyaudiowpatch"
except ImportError:
    try:
        import sounddevice as sd_mod  # type: ignore
        import numpy as np_mod  # type: ignore
        AUDIO_BACKEND = "sounddevice"
    except ImportError:
        AUDIO_BACKEND = None

pyautogui.FAILSAFE = False
pyautogui.PAUSE = 0

FRAME_TYPE_VIDEO = 0x01
FRAME_TYPE_AUDIO = 0x02

CONFIG_PATH = Path(__file__).resolve().parent / "config.json"


def load_config() -> dict:
    if not CONFIG_PATH.exists():
        print(f"[ERROR] File konfigurasi tidak ditemukan: {CONFIG_PATH}")
        print("Download config.json dari Web Dashboard Anda dan letakkan di folder yang sama dengan remote_agent.py.")
        sys.exit(1)
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        cfg = json.load(f)
    for required in ("serverUrl", "deviceId", "agentSecret"):
        if not cfg.get(required):
            print(f"[ERROR] Field '{required}' kosong di config.json")
            sys.exit(1)
    return cfg


def get_ws_url(server_url: str) -> str:
    url = server_url.strip().rstrip("/")
    if url.startswith("https://"):
        url = "wss://" + url[len("https://"):]
    elif url.startswith("http://"):
        url = "ws://" + url[len("http://"):]
    elif not (url.startswith("wss://") or url.startswith("ws://")):
        url = "wss://" + url
    return f"{url}/ws?role=agent"


def list_drives_and_shortcuts() -> list[dict]:
    items = []
    home = Path.home()
    for label, p in [
        ("Desktop", home / "Desktop"),
        ("Documents", home / "Documents"),
        ("Downloads", home / "Downloads"),
        ("Home", home),
    ]:
        if p.exists():
            items.append({"name": label, "path": str(p), "isDir": True, "size": 0, "shortcut": True})

    if platform.system() == "Windows":
        import string
        for letter in string.ascii_uppercase:
            drive = f"{letter}:\\"
            if os.path.exists(drive):
                items.append({"name": f"Drive {letter}:", "path": drive, "isDir": True, "size": 0, "shortcut": True})
    else:
        items.append({"name": "Root /", "path": "/", "isDir": True, "size": 0, "shortcut": True})
    return items


def list_directory(path_str: str) -> dict:
    if not path_str or path_str == "__ROOT__":
        return {"path": "__ROOT__", "parent": None, "entries": list_drives_and_shortcuts()}

    target = Path(path_str).expanduser()
    if not target.exists() or not target.is_dir():
        raise FileNotFoundError(f"Folder tidak ditemukan: {path_str}")

    entries = []
    try:
        with os.scandir(target) as it:
            for entry in it:
                try:
                    stat = entry.stat(follow_symlinks=False)
                    entries.append({
                        "name": entry.name,
                        "path": entry.path,
                        "isDir": entry.is_dir(follow_symlinks=False),
                        "size": 0 if entry.is_dir(follow_symlinks=False) else stat.st_size,
                        "mtime": int(stat.st_mtime * 1000),
                    })
                except OSError:
                    continue
    except PermissionError:
        raise PermissionError(f"Akses ditolak ke folder: {path_str}")

    entries.sort(key=lambda e: (not e["isDir"], e["name"].lower()))
    parent = str(target.parent) if target.parent != target else "__ROOT__"
    return {"path": str(target), "parent": parent, "entries": entries[:500]}


def map_browser_key(key: str) -> str | None:
    if not key:
        return None
    mapping = {
        "Enter": "enter",
        "Backspace": "backspace",
        "Tab": "tab",
        "Escape": "esc",
        "Delete": "delete",
        "Insert": "insert",
        "Home": "home",
        "End": "end",
        "PageUp": "pageup",
        "PageDown": "pagedown",
        "ArrowUp": "up",
        "ArrowDown": "down",
        "ArrowLeft": "left",
        "ArrowRight": "right",
        "Control": "ctrl",
        "Alt": "alt",
        "Shift": "shift",
        "Meta": "win",
        "CapsLock": "capslock",
        " ": "space",
        "Space": "space",
        "PrintScreen": "printscreen",
    }
    if key in mapping:
        return mapping[key]
    if len(key) == 1:
        return key.lower()
    if key.startswith("F") and key[1:].isdigit():
        return key.lower()
    return None


class RemoteAgent:
    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.ws = None
        self.loop: asyncio.AbstractEventLoop | None = None
        self.viewer_connected = False
        self.monitor_index = 1
        self.quality = int(cfg.get("quality", 60))
        self.scale = float(cfg.get("scale", 0.85))
        self.fps = int(cfg.get("fps", 12))
        self.audio_enabled = False
        self.audio_stop_event = threading.Event()
        self.audio_thread: threading.Thread | None = None
        self.last_clipboard = ""
        self.upload_streams: dict[str, dict] = {}
        self.monitors_info: list[dict] = []
        self.active_monitor_rect = {"left": 0, "top": 0, "width": 1920, "height": 1080}
        self._refresh_monitors()

    def _refresh_monitors(self):
        with mss.mss() as sct:
            self.monitors_info = []
            for idx, mon in enumerate(sct.monitors):
                label = "Semua Layar" if idx == 0 else f"Monitor {idx}"
                self.monitors_info.append({
                    "index": idx,
                    "label": label,
                    "left": mon["left"],
                    "top": mon["top"],
                    "width": mon["width"],
                    "height": mon["height"],
                })
            if len(sct.monitors) > 1:
                self.monitor_index = min(self.monitor_index, len(sct.monitors) - 1)
                self.active_monitor_rect = dict(sct.monitors[self.monitor_index])
            else:
                self.monitor_index = 0
                self.active_monitor_rect = dict(sct.monitors[0])

    async def send_json(self, payload: dict):
        if self.ws is not None:
            try:
                await self.ws.send(json.dumps(payload))
            except Exception:
                pass

    async def send_bytes(self, data: bytes):
        if self.ws is not None:
            try:
                await self.ws.send(data)
            except Exception:
                pass

    def _capture_frame_bytes(self) -> bytes | None:
        with mss.mss() as sct:
            idx = self.monitor_index
            if idx < 0 or idx >= len(sct.monitors):
                idx = 1 if len(sct.monitors) > 1 else 0
            mon = sct.monitors[idx]
            self.active_monitor_rect = dict(mon)
            raw = sct.grab(mon)
            img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
            if 0.25 <= self.scale < 0.99:
                new_w = max(320, int(img.width * self.scale))
                new_h = max(180, int(img.height * self.scale))
                img = img.resize((new_w, new_h), Image.Resampling.BILINEAR)
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=max(20, min(95, self.quality)), optimize=False)
            return bytes([FRAME_TYPE_VIDEO]) + buf.getvalue()

    async def screen_stream_loop(self):
        while True:
            if self.viewer_connected and self.ws is not None:
                started = time.perf_counter()
                try:
                    frame = await asyncio.to_thread(self._capture_frame_bytes)
                    if frame and self.viewer_connected:
                        await self.send_bytes(frame)
                except Exception as exc:
                    print(f"[VIDEO] Error capture: {exc}")
                    await asyncio.sleep(0.5)
                    continue
                elapsed = time.perf_counter() - started
                interval = 1.0 / max(2, min(25, self.fps))
                await asyncio.sleep(max(0.01, interval - elapsed))
            else:
                await asyncio.sleep(0.25)

    async def clipboard_watch_loop(self):
        while True:
            if self.viewer_connected and self.ws is not None:
                try:
                    current = await asyncio.to_thread(pyperclip.paste)
                    if isinstance(current, str) and current != self.last_clipboard and len(current) <= 50000:
                        self.last_clipboard = current
                        await self.send_json({"type": "clipboard_update", "text": current})
                except Exception:
                    pass
                await asyncio.sleep(1.2)
            else:
                await asyncio.sleep(0.5)

    def _start_audio_capture(self):
        if self.audio_thread and self.audio_thread.is_alive():
            return
        self.audio_stop_event.clear()

        if AUDIO_BACKEND is None:
            if self.loop:
                asyncio.run_coroutine_threadsafe(
                    self.send_json({
                        "type": "audio_status",
                        "enabled": False,
                        "message": "Library audio belum terpasang di PC target (install pyaudiowpatch untuk Windows audio).",
                    }),
                    self.loop,
                )
            return

        def worker():
            sample_rate = 24000
            channels = 1
            if AUDIO_BACKEND == "pyaudiowpatch":
                p = pyaudio_mod.PyAudio()
                stream = None
                try:
                    wasapi_info = p.get_host_api_info_by_type(pyaudio_mod.paWASAPI)
                    default_speakers = p.get_device_info_by_index(wasapi_info["defaultOutputDevice"])
                    if not default_speakers.get("isLoopbackDevice"):
                        for loopback in p.get_loopback_device_info_generator():
                            if default_speakers["name"] in loopback["name"]:
                                default_speakers = loopback
                                break

                    dev_rate = int(default_speakers["defaultSampleRate"])
                    dev_channels = min(2, int(default_speakers["maxInputChannels"]) or 2)
                    chunk_frames = max(480, int(dev_rate * 0.05))  # ~50ms chunks

                    if self.loop:
                        asyncio.run_coroutine_threadsafe(
                            self.send_json({
                                "type": "audio_status",
                                "enabled": True,
                                "sampleRate": dev_rate,
                                "channels": dev_channels,
                                "device": default_speakers["name"],
                            }),
                            self.loop,
                        )

                    stream = p.open(
                        format=pyaudio_mod.paInt16,
                        channels=dev_channels,
                        rate=dev_rate,
                        frames_per_buffer=chunk_frames,
                        input=True,
                        input_device_index=default_speakers["index"],
                    )
                    header = struct.pack("<BIH", FRAME_TYPE_AUDIO, dev_rate, dev_channels)
                    while not self.audio_stop_event.is_set() and self.viewer_connected:
                        pcm = stream.read(chunk_frames, exception_on_overflow=False)
                        if self.loop and pcm:
                            asyncio.run_coroutine_threadsafe(self.send_bytes(header + pcm), self.loop)
                except Exception as exc:
                    if self.loop:
                        asyncio.run_coroutine_threadsafe(
                            self.send_json({"type": "audio_status", "enabled": False, "message": f"Audio error: {exc}"}),
                            self.loop,
                        )
                finally:
                    if stream is not None:
                        try:
                            stream.stop_stream()
                            stream.close()
                        except Exception:
                            pass
                    p.terminate()
            elif AUDIO_BACKEND == "sounddevice":
                try:
                    if self.loop:
                        asyncio.run_coroutine_threadsafe(
                            self.send_json({
                                "type": "audio_status",
                                "enabled": True,
                                "sampleRate": sample_rate,
                                "channels": channels,
                                "device": "Default Input",
                            }),
                            self.loop,
                        )
                    header = struct.pack("<BIH", FRAME_TYPE_AUDIO, sample_rate, channels)

                    def callback(indata, frames, time_info, status):
                        if self.audio_stop_event.is_set() or not self.viewer_connected:
                            raise sd_mod.CallbackStop()
                        pcm = (np_mod.clip(indata, -1.0, 1.0) * 32767).astype(np_mod.int16).tobytes()
                        if self.loop:
                            asyncio.run_coroutine_threadsafe(self.send_bytes(header + pcm), self.loop)

                    with sd_mod.InputStream(samplerate=sample_rate, channels=channels, blocksize=1200, callback=callback):
                        while not self.audio_stop_event.is_set() and self.viewer_connected:
                            time.sleep(0.1)
                except Exception as exc:
                    if self.loop:
                        asyncio.run_coroutine_threadsafe(
                            self.send_json({"type": "audio_status", "enabled": False, "message": f"Audio error: {exc}"}),
                            self.loop,
                        )

        self.audio_thread = threading.Thread(target=worker, daemon=True)
        self.audio_thread.start()

    def _stop_audio_capture(self):
        self.audio_enabled = False
        self.audio_stop_event.set()

    def _to_abs_coords(self, nx: float, ny: float) -> tuple[int, int]:
        rect = self.active_monitor_rect
        x = int(rect["left"] + max(0.0, min(1.0, float(nx))) * rect["width"])
        y = int(rect["top"] + max(0.0, min(1.0, float(ny))) * rect["height"])
        return x, y

    def _handle_input_sync(self, msg: dict):
        t = msg.get("type")
        if t == "mouse_move":
            x, y = self._to_abs_coords(msg.get("x", 0), msg.get("y", 0))
            pyautogui.moveTo(x, y, _pause=False)
        elif t == "mouse_down":
            x, y = self._to_abs_coords(msg.get("x", 0), msg.get("y", 0))
            btn = msg.get("button", "left")
            if btn not in ("left", "right", "middle"):
                btn = "left"
            pyautogui.mouseDown(x=x, y=y, button=btn, _pause=False)
        elif t == "mouse_up":
            x, y = self._to_abs_coords(msg.get("x", 0), msg.get("y", 0))
            btn = msg.get("button", "left")
            if btn not in ("left", "right", "middle"):
                btn = "left"
            pyautogui.mouseUp(x=x, y=y, button=btn, _pause=False)
        elif t == "mouse_click":
            x, y = self._to_abs_coords(msg.get("x", 0), msg.get("y", 0))
            btn = msg.get("button", "left")
            clicks = int(msg.get("clicks", 1))
            if btn not in ("left", "right", "middle"):
                btn = "left"
            pyautogui.click(x=x, y=y, clicks=max(1, min(3, clicks)), button=btn, _pause=False)
        elif t == "mouse_scroll":
            dy = int(msg.get("deltaY", 0))
            pyautogui.scroll(dy, _pause=False)
        elif t == "key_down":
            mapped = map_browser_key(msg.get("key", ""))
            if mapped:
                pyautogui.keyDown(mapped, _pause=False)
        elif t == "key_up":
            mapped = map_browser_key(msg.get("key", ""))
            if mapped:
                pyautogui.keyUp(mapped, _pause=False)
        elif t == "key_text":
            text = str(msg.get("text", ""))
            if text:
                pyautogui.write(text, interval=0.005, _pause=False)
        elif t == "hotkey":
            keys = msg.get("keys", [])
            if isinstance(keys, list) and 1 <= len(keys) <= 4:
                clean = [str(k).lower() for k in keys]
                pyautogui.hotkey(*clean, _pause=False)

    async def handle_message(self, raw: str):
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            return

        t = msg.get("type")
        if t == "viewer_joined":
            self.viewer_connected = True
            self._refresh_monitors()
            print("[SESSION] Viewer terhubung — mulai streaming layar.")
            await self.send_json({
                "type": "agent_info",
                "hostname": socket.gethostname(),
                "os": f"{platform.system()} {platform.release()}",
                "monitors": self.monitors_info,
                "monitorIndex": self.monitor_index,
                "quality": self.quality,
                "scale": self.scale,
                "fps": self.fps,
                "audioAvailable": AUDIO_BACKEND is not None,
            })
        elif t == "viewer_left":
            self.viewer_connected = False
            self._stop_audio_capture()
            print("[SESSION] Viewer terputus — streaming dijeda.")
        elif t == "stream_settings":
            if "quality" in msg:
                self.quality = max(20, min(95, int(msg["quality"])))
            if "scale" in msg:
                self.scale = max(0.3, min(1.0, float(msg["scale"])))
            if "fps" in msg:
                self.fps = max(2, min(25, int(msg["fps"])))
            if "monitorIndex" in msg:
                idx = int(msg["monitorIndex"])
                if 0 <= idx < len(self.monitors_info):
                    self.monitor_index = idx
        elif t == "audio_toggle":
            enable = bool(msg.get("enabled", False))
            self.audio_enabled = enable
            if enable:
                self._start_audio_capture()
            else:
                self._stop_audio_capture()
                await self.send_json({"type": "audio_status", "enabled": False})
        elif t in ("mouse_move", "mouse_down", "mouse_up", "mouse_click", "mouse_scroll", "key_down", "key_up", "key_text", "hotkey"):
            await asyncio.to_thread(self._handle_input_sync, msg)
        elif t == "clipboard_set":
            text = str(msg.get("text", ""))
            self.last_clipboard = text
            try:
                await asyncio.to_thread(pyperclip.copy, text)
                await self.send_json({"type": "clipboard_ack", "ok": True})
            except Exception as exc:
                await self.send_json({"type": "clipboard_ack", "ok": False, "error": str(exc)})
        elif t == "clipboard_get":
            try:
                text = await asyncio.to_thread(pyperclip.paste)
                self.last_clipboard = text if isinstance(text, str) else ""
                await self.send_json({"type": "clipboard_update", "text": self.last_clipboard})
            except Exception as exc:
                await self.send_json({"type": "clipboard_update", "text": "", "error": str(exc)})
        elif t == "fs_list":
            req_id = msg.get("requestId")
            path_str = msg.get("path", "__ROOT__")
            try:
                result = await asyncio.to_thread(list_directory, path_str)
                await self.send_json({"type": "fs_list_result", "requestId": req_id, "ok": True, **result})
            except Exception as exc:
                await self.send_json({"type": "fs_list_result", "requestId": req_id, "ok": False, "error": str(exc)})
        elif t == "file_upload_start":
            transfer_id = str(msg.get("transferId", ""))
            target_dir = msg.get("targetDir") or str(Path.home() / "Downloads")
            filename = os.path.basename(str(msg.get("filename", "upload.bin")))
            dest_dir = Path(target_dir) if target_dir != "__ROOT__" else (Path.home() / "Downloads")
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest_path = dest_dir / filename
            try:
                fh = dest_path.open("wb")
                self.upload_streams[transfer_id] = {"fh": fh, "path": str(dest_path), "written": 0}
                await self.send_json({"type": "file_upload_ack", "transferId": transfer_id, "ok": True, "path": str(dest_path)})
            except Exception as exc:
                await self.send_json({"type": "file_upload_ack", "transferId": transfer_id, "ok": False, "error": str(exc)})
        elif t == "file_upload_chunk":
            transfer_id = str(msg.get("transferId", ""))
            entry = self.upload_streams.get(transfer_id)
            if entry:
                try:
                    data = base64.b64decode(msg.get("data", ""))
                    entry["fh"].write(data)
                    entry["written"] += len(data)
                except Exception as exc:
                    entry["fh"].close()
                    del self.upload_streams[transfer_id]
                    await self.send_json({"type": "file_upload_done", "transferId": transfer_id, "ok": False, "error": str(exc)})
        elif t == "file_upload_end":
            transfer_id = str(msg.get("transferId", ""))
            entry = self.upload_streams.pop(transfer_id, None)
            if entry:
                entry["fh"].close()
                await self.send_json({
                    "type": "file_upload_done",
                    "transferId": transfer_id,
                    "ok": True,
                    "path": entry["path"],
                    "size": entry["written"],
                })
        elif t == "file_download_request":
            transfer_id = str(msg.get("transferId", ""))
            file_path = Path(str(msg.get("path", "")))
            asyncio.create_task(self._send_file_to_viewer(transfer_id, file_path))

    async def _send_file_to_viewer(self, transfer_id: str, file_path: Path):
        if not file_path.exists() or not file_path.is_file():
            await self.send_json({"type": "file_download_error", "transferId": transfer_id, "error": "File tidak ditemukan."})
            return
        size = file_path.stat().st_size
        if size > 100 * 1024 * 1024:
            await self.send_json({"type": "file_download_error", "transferId": transfer_id, "error": "Maksimal ukuran download 100 MB."})
            return
        await self.send_json({
            "type": "file_download_start",
            "transferId": transfer_id,
            "filename": file_path.name,
            "size": size,
        })
        chunk_size = 128 * 1024
        try:
            with file_path.open("rb") as fh:
                seq = 0
                while True:
                    chunk = fh.read(chunk_size)
                    if not chunk:
                        break
                    await self.send_json({
                        "type": "file_download_chunk",
                        "transferId": transfer_id,
                        "seq": seq,
                        "data": base64.b64encode(chunk).decode("ascii"),
                    })
                    seq += 1
                    await asyncio.sleep(0.005)
            await self.send_json({"type": "file_download_end", "transferId": transfer_id, "ok": True})
        except Exception as exc:
            await self.send_json({"type": "file_download_error", "transferId": transfer_id, "error": str(exc)})

    async def run(self):
        self.loop = asyncio.get_running_loop()
        ws_url = get_ws_url(self.cfg["serverUrl"])
        print("==================================================")
        print("  AntyRemote PC Agent — Siap Menghubungkan PC")
        print(f"  Device ID : {self.cfg['deviceId']}")
        print(f"  Server    : {ws_url}")
        print(f"  Audio     : {AUDIO_BACKEND or 'Tidak tersedia (install pyaudiowpatch)'}")
        print("  Tekan Ctrl+C kapan saja untuk memutus koneksi.")
        print("==================================================")

        screen_task = asyncio.create_task(self.screen_stream_loop())
        clip_task = asyncio.create_task(self.clipboard_watch_loop())

        backoff = 2
        try:
            while True:
                try:
                    async with websockets.connect(ws_url, max_size=16 * 1024 * 1024, ping_interval=20, ping_timeout=20) as ws:
                        self.ws = ws
                        backoff = 2
                        self._refresh_monitors()
                        await ws.send(json.dumps({
                            "type": "auth_agent",
                            "deviceId": self.cfg["deviceId"],
                            "agentSecret": self.cfg["agentSecret"],
                            "hostname": socket.gethostname(),
                            "os": f"{platform.system()} {platform.release()}",
                            "screenWidth": self.active_monitor_rect["width"],
                            "screenHeight": self.active_monitor_rect["height"],
                        }))
                        auth_reply = json.loads(await ws.recv())
                        if not auth_reply.get("ok"):
                            print(f"[AUTH GAGAL] {auth_reply.get('error', 'Token tidak valid')}")
                            await asyncio.sleep(10)
                            continue

                        print(f"[ONLINE] Terhubung ke Dashboard sebagai '{auth_reply.get('deviceName', self.cfg['deviceId'])}'!")

                        async for message in ws:
                            if isinstance(message, str):
                                await self.handle_message(message)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    print(f"[RECONNECT] Koneksi terputus ({exc}). Mencoba lagi dalam {backoff} detik...")
                finally:
                    self.ws = None
                    self.viewer_connected = False
                    self._stop_audio_capture()
                    for entry in self.upload_streams.values():
                        try:
                            entry["fh"].close()
                        except Exception:
                            pass
                    self.upload_streams.clear()

                await asyncio.sleep(backoff)
                backoff = min(20, backoff * 2)
        finally:
            screen_task.cancel()
            clip_task.cancel()


if __name__ == "__main__":
    config = load_config()
    agent = RemoteAgent(config)
    try:
        asyncio.run(agent.run())
    except KeyboardInterrupt:
        print("\n[STOP] AntyRemote PC Agent dihentikan oleh pengguna.")
