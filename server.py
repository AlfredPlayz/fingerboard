"""Local server: serves the page and turns an uploaded sheet (photo/PDF/.mxl) into MusicXML via Audiveris.

Run: python3 server.py   then open http://localhost:8123
POST /omr  body = raw file bytes, header X-Filename = original name  ->  MusicXML text
GET /library -> [{id, title, updated, notes}]   GET|PUT|DELETE /library/<id>  (piece JSON, stored in library/)
"""
import glob, hashlib, http.server, json, os, re, subprocess, sys, tempfile, threading, zipfile
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.abspath(__file__))
AUDIVERIS = os.environ.get('AUDIVERIS', os.path.expanduser('~/Applications/Audiveris.app/Contents/MacOS/Audiveris'))
IMAGE_EXT = {'.png', '.jpg', '.jpeg', '.pdf', '.tif', '.tiff', '.bmp'}
MAX_BYTES = 40 * 1024 * 1024
LIBRARY = os.path.join(ROOT, 'library')
CACHE = os.path.join(ROOT, 'cache')   # finished recognitions by file hash: re-uploads and retries are instant
LOCKS = {}                            # one Audiveris run per file at a time, even if it is uploaded twice
LOCKS_GUARD = threading.Lock()
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8123


def read_mxl(path):
    """Compressed MusicXML is a zip; the root file is named in META-INF/container.xml."""
    with zipfile.ZipFile(path) as z:
        try:
            root = ET.fromstring(z.read('META-INF/container.xml')).find('.//{*}rootfile').get('full-path')
        except KeyError:
            root = next(n for n in z.namelist() if n.endswith(('.xml', '.musicxml')) and not n.startswith('META-INF'))
        return z.read(root)


def recognize(path, workdir):
    out = os.path.join(workdir, 'out')
    proc = subprocess.run([AUDIVERIS, '-batch', '-export', '-output', out, '--', path],
                          capture_output=True, text=True, timeout=600)
    # Audiveris writes <name>.mxl, or <name>.mvt1.mxl ... when it splits movements; take the first.
    files = sorted(glob.glob(os.path.join(out, '**', '*.mxl'), recursive=True))
    if not files:
        tail = '\n'.join((proc.stdout + proc.stderr).strip().splitlines()[-8:])
        raise ValueError('No music found in the image. Try a straighter, sharper photo or a PDF.\n' + tail)
    return read_mxl(files[0]), len(files)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def lib_path(self):
        m = re.fullmatch(r'/library/([a-z0-9]{1,40})', self.path)  # strict id: no path tricks
        return m and os.path.join(LIBRARY, m.group(1) + '.json')

    def do_GET(self):
        if self.path == '/library':
            items = []
            for f in glob.glob(os.path.join(LIBRARY, '*.json')):
                try:
                    with open(f) as fh:
                        p = json.load(fh)
                    items.append({k: p.get(k) for k in ('id', 'title', 'updated', 'notes')})
                except (OSError, ValueError):
                    pass  # skip a damaged file rather than hide the whole library
            return self.reply(200, json.dumps(items).encode(), 'application/json')
        if self.path.startswith('/library'):
            path = self.lib_path()
            if not path or not os.path.exists(path):
                return self.send_error(404)
            with open(path, 'rb') as fh:
                return self.reply(200, fh.read(), 'application/json')
        super().do_GET()

    def do_PUT(self):
        path = self.lib_path()
        size = int(self.headers.get('Content-Length', 0))
        if not path:
            return self.send_error(404)
        if not 0 < size <= MAX_BYTES:
            return self.reply(413, b'Piece missing or too large')
        body = self.rfile.read(size)
        try:
            p = json.loads(body)
        except ValueError:
            p = None
        if not (isinstance(p, dict) and isinstance(p.get('xml'), str)):
            return self.reply(400, b'Not a piece')
        os.makedirs(LIBRARY, exist_ok=True)
        tmp = path + '.tmp'
        with open(tmp, 'wb') as fh:
            fh.write(body)
        os.replace(tmp, path)  # atomic: a crash mid-write never leaves a half-saved piece
        self.reply(200, b'ok')

    def do_DELETE(self):
        path = self.lib_path()
        if not path or not os.path.exists(path):
            return self.send_error(404)
        os.remove(path)
        self.reply(200, b'ok')

    def do_POST(self):
        if self.path != '/omr':
            return self.send_error(404)
        size = int(self.headers.get('Content-Length', 0))
        ext = os.path.splitext(self.headers.get('X-Filename', ''))[1].lower()
        if not 0 < size <= MAX_BYTES:
            return self.reply(413, b'File missing or larger than 40 MB')
        if ext not in IMAGE_EXT | {'.mxl'}:
            return self.reply(415, f'Unsupported file type "{ext}". Use PNG, JPG, PDF, TIFF or .mxl.'.encode())
        data = self.rfile.read(size)
        key = hashlib.sha256(data).hexdigest()
        cached = os.path.join(CACHE, key + '.xml')
        with LOCKS_GUARD:
            lock = LOCKS.setdefault(key, threading.Lock())
        with lock:
            if not os.path.exists(cached):
                with tempfile.TemporaryDirectory() as work:
                    path = os.path.join(work, 'sheet' + ext)  # our own name: never trust the uploaded one on disk
                    with open(path, 'wb') as f:
                        f.write(data)
                    try:
                        xml, movements = (read_mxl(path), 1) if ext == '.mxl' else recognize(path, work)
                    except subprocess.TimeoutExpired:
                        return self.reply(504, b'Recognition took too long (over 10 minutes)')
                    except (ValueError, zipfile.BadZipFile, StopIteration, OSError) as e:
                        return self.reply(422, str(e).encode() or b'Could not read that file')
                # Saved before replying, so a dropped connection (page reloaded, server restarted) loses nothing.
                os.makedirs(CACHE, exist_ok=True)
                with open(cached + '.tmp', 'wb') as f:
                    f.write(xml)
                os.replace(cached + '.tmp', cached)
                with open(cached + '.movements', 'w') as f:
                    f.write(str(movements))
        with open(cached, 'rb') as f:
            xml = f.read()
        try:
            with open(cached + '.movements') as f:
                movements = f.read().strip()
        except OSError:
            movements = '1'
        self.reply(200, xml, 'application/xml', {'X-Movements': movements})

    def reply(self, code, body, ctype='text/plain; charset=utf-8', headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == '__main__':
    if not os.path.exists(AUDIVERIS):
        print('Audiveris not found at', AUDIVERIS, '- photo/PDF reading will fail (set AUDIVERIS=...)')
    print(f'Serving on http://localhost:{PORT}')
    http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
