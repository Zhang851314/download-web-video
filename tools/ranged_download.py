"""Resume-safe parallel HTTP range downloader used to fetch the official yt-dlp.exe release."""
import concurrent.futures
import os
import sys
import threading
import time
import urllib.error
import urllib.request

URL = sys.argv[1]
OUT = sys.argv[2]
THREADS = int(sys.argv[3]) if len(sys.argv) > 3 else 16
CHUNK = 1024 * 1024
PARTS_DIR = OUT + ".parts"
os.makedirs(PARTS_DIR, exist_ok=True)

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122 Safari/537.36"

req = urllib.request.Request(URL, method="HEAD", headers={"User-Agent": UA})
with urllib.request.urlopen(req, timeout=30) as r:
    final_url = r.geturl()
    total = int(r.headers.get("Content-Length", "0"))
if total <= 0:
    raise SystemExit("HEAD did not return Content-Length")

# Probe range support with a tiny request.
probe = urllib.request.Request(final_url, headers={"User-Agent": UA, "Range": "bytes=0-0"})
with urllib.request.urlopen(probe, timeout=30) as r:
    status = r.status
    cr = r.headers.get("Content-Range", "")
    one = r.read()
if status != 206 or len(one) != 1:
    raise SystemExit(f"Server does not support byte ranges as expected: status={status}, len={len(one)}, content-range={cr}")

print(f"total={total} parts={(total + CHUNK - 1)//CHUNK} threads={THREADS}", flush=True)
lock = threading.Lock()
done_bytes = 0
t0 = time.time()


def fetch_part(idx):
    global done_bytes
    start = idx * CHUNK
    end = min(total - 1, start + CHUNK - 1)
    expected = end - start + 1
    part = os.path.join(PARTS_DIR, f"part_{idx:03d}")
    if os.path.exists(part) and os.path.getsize(part) == expected:
        with lock:
            done_bytes += expected
        return idx
    last_err = None
    for attempt in range(1, 7):
        try:
            req = urllib.request.Request(final_url, headers={"User-Agent": UA, "Range": f"bytes={start}-{end}"})
            with urllib.request.urlopen(req, timeout=180) as r:
                if r.status != 206:
                    raise RuntimeError(f"unexpected status {r.status}")
                with open(part, "wb") as f:
                    while True:
                        buf = r.read(64 * 1024)
                        if not buf:
                            break
                        f.write(buf)
            if os.path.getsize(part) != expected:
                raise RuntimeError(f"short part {os.path.getsize(part)} != {expected}")
            with lock:
                done_bytes += expected
            return idx
        except Exception as exc:  # retry with a fresh connection
            last_err = exc
            time.sleep(min(10, attempt * 2))
    raise RuntimeError(f"part {idx} failed: {last_err}")


def progress():
    last = -1
    while True:
        time.sleep(8)
        with lock:
            d = done_bytes
        if d == total:
            return
        if d != last:
            el = time.time() - t0
            print(f"progress {d}/{total} ({d*100/total:.1f}%) avg={d/max(el,1)/1024:.0f} KiB/s", flush=True)
            last = d


nt = (total + CHUNK - 1) // CHUNK
threading.Thread(target=progress, daemon=True).start()
with concurrent.futures.ThreadPoolExecutor(max_workers=THREADS) as pool:
    futures = [pool.submit(fetch_part, i) for i in range(nt)]
    for fut in concurrent.futures.as_completed(futures):
        fut.result()

# Assemble parts in order.
with open(OUT, "wb") as out:
    for i in range(nt):
        with open(os.path.join(PARTS_DIR, f"part_{i:03d}"), "rb") as f:
            while True:
                b = f.read(1024 * 1024)
                if not b:
                    break
                out.write(b)

actual = os.path.getsize(OUT)
print(f"DONE size={actual} expected={total} elapsed={time.time()-t0:.1f}s", flush=True)
if actual != total:
    raise SystemExit(1)
