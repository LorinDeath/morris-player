#!/usr/bin/env python3
"""Poll @Morris_player_bot and publish owner uploads to the GitHub Pages player.

Safe to run every few minutes. Token comes from MUSIC_BOT_TOKEN (never printed).
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

ROOT = Path("/workspace/tg-player-v1")
STATE = ROOT / "state"
INBOX = STATE / "inbox"
PROCESSED_PATH = STATE / "processed.json"
OFFSET_PATH = STATE / "offset.json"
LAST_PATH = STATE / "last.json"
COVER_IDX_PATH = STATE / "cover_index.json"
CATALOG_JSON = ROOT / "data" / "catalog.json"
CATALOG_JS = ROOT / "js" / "catalog.js"
VERSION_PATH = ROOT / "VERSION"
OWNER_ID = 726328854
MAX_BYTES = 20 * 1024 * 1024
API_BASE = "https://api.telegram.org"
APP_PAGE = "https://lorindeath.github.io/morris-player/"
REPO = ROOT
ARTIST_ID = "lorin-death"
ARTIST_NAME = "Lorin Death"

BG_DIRS = [
    Path("/workspace/art/clip-somnitelno-v1/bg2/up"),
    Path("/workspace/art/clip-somnitelno-v1/bg/up"),
    Path("/workspace/art/dark-sirom-frames-v2/landscapes"),
]
CUT_DIR = Path("/workspace/art/clip-somnitelno-v1/lorin2/cut")

FONT_TITLE = "/usr/share/fonts/truetype/sand-box/google/Cormorant Garamond/CormorantGaramond-VariableFont_wght.ttf"
FONT_MARK = "/usr/share/fonts/truetype/sand-box/google/Cinzel Decorative/CinzelDecorative-Bold.ttf"
FONT_FALLBACK = "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf"

WELCOME = (
    "<b>МоррисГрад</b> — плеер Lorin Death.\n\n"
    "Нажми кнопку ниже, чтобы слушать песни, читать тексты, "
    "скачивать треки для офлайна и собирать плейлисты.\n\n"
    "Делись только ссылкой на бота — сами песни отсюда не пересылаются."
)
HELP = (
    "<b>Как слушать</b>\n"
    "• Кнопка «Открыть плеер» или пункт «Плеер» в меню\n"
    "• Нажми на песню — она зазвучит сразу\n"
    "• Стрелка на треке сохраняет его в «Скачанные» (скрытый кэш)\n"
    "• Перемешивание и повтор — в самом проигрывателе\n\n"
    "Поделиться можно только ссылкой на этого бота."
)

DESC = (
    "Плеер Lorin Death и МоррисГрада. Нажми кнопку «Плеер» в меню или "
    "отправь /player — слушай песни, читай тексты, скачивай для офлайна и "
    "собирай плейлисты. Делись только ссылкой на бота."
)
SHORT_DESC = "Плеер Lorin Death: слушай МоррисГрад, скачивай офлайн, делись ссылкой на бота."


def token() -> str:
    t = os.environ.get("MUSIC_BOT_TOKEN") or ""
    if not t:
        raise SystemExit("MUSIC_BOT_TOKEN is missing")
    return t


def redacted(s: str) -> str:
    return s.replace(token(), "[redacted]")


def log(*parts) -> None:
    print(*parts, flush=True)


def api(method: str, params: dict | None = None, files: dict | None = None, timeout: int = 60) -> dict:
    url = f"{API_BASE}/bot{token()}/{method}"
    try:
        if files:
            raise RuntimeError("use api_file")
        data = None
        if params is not None:
            data = urllib.parse.urlencode(
                {k: (v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)) if not isinstance(v, (int, float)) and k != "text" and k != "caption" and k != "short_description" and k != "description" and k != "parse_mode" and k != "language_code"
                 else v
                 for k, v in params.items()}
            ).encode()
            # The above is messy. Do it properly below.
        # redo form encoding cleanly
        form = {}
        if params:
            for k, v in params.items():
                if v is None:
                    continue
                if isinstance(v, (dict, list)):
                    form[k] = json.dumps(v, ensure_ascii=False)
                else:
                    form[k] = str(v)
            data = urllib.parse.urlencode(form).encode()
        req = urllib.request.Request(url, data=data, method="POST" if data else "GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode()
        return json.loads(raw)
    except urllib.error.HTTPError as e:
        body = e.read().decode()
        try:
            return json.loads(body)
        except Exception:
            return {"ok": False, "error_code": e.code, "description": redacted(body)}


def api_file(method: str, fields: dict, file_field: str, file_path: Path, mime: str = "image/jpeg") -> dict:
    boundary = "----mg" + str(int(time.time() * 1000))
    chunks: list[bytes] = []
    for k, v in fields.items():
        chunks.append(f"--{boundary}\r\n".encode())
        chunks.append(f'Content-Disposition: form-data; name="{k}"\r\n\r\n'.encode())
        chunks.append(str(v).encode() + b"\r\n")
    data = file_path.read_bytes()
    chunks.append(f"--{boundary}\r\n".encode())
    chunks.append(
        f'Content-Disposition: form-data; name="{file_field}"; filename="{file_path.name}"\r\n'.encode()
    )
    chunks.append(f"Content-Type: {mime}\r\n\r\n".encode())
    chunks.append(data)
    chunks.append(b"\r\n")
    chunks.append(f"--{boundary}--\r\n".encode())
    body = b"".join(chunks)
    url = f"{API_BASE}/bot{token()}/{method}"
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        body = e.read().decode()
        try:
            return json.loads(body)
        except Exception:
            return {"ok": False, "description": redacted(body)}


def load_json(path: Path, default):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text())
    except Exception:
        return default


def save_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


def load_catalog() -> dict:
    return json.loads(CATALOG_JSON.read_text())


def write_catalog(cat: dict) -> None:
    CATALOG_JSON.write_text(json.dumps(cat, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    CATALOG_JS.write_text(
        "/* bundled catalog so the UI can render without a fetch */\nvar MG_CATALOG = "
        + json.dumps(cat, ensure_ascii=False)
        + ";\n",
        encoding="utf-8",
    )


def current_version() -> str:
    if VERSION_PATH.exists():
        return VERSION_PATH.read_text().strip() or "1"
    return "1"


def bump_version() -> str:
    ver = time.strftime("%Y%m%d%H%M")
    # avoid collision with an existing same-minute version
    old = current_version()
    if ver <= old:
        ver = str(int(old) + 1) if old.isdigit() else ver + "a"
    VERSION_PATH.write_text(ver)
    # rewrite cache-bust tokens
    for rel in ["index.html", "sw.js", "js/app.js"]:
        p = ROOT / rel
        if not p.exists():
            continue
        t = p.read_text()
        t = re.sub(r"(\?v=)[0-9A-Za-z]+", r"\g<1>" + ver, t)
        t = re.sub(r'(CACHE_VER\s*=\s*")[^"]+(")', r"\g<1>" + ver + r"\2", t)
        t = re.sub(r'(var VERSION\s*=\s*")[^"]+(")', r"\g<1>" + ver + r"\2", t)
        p.write_text(t)
    return ver


def app_url(ver: str | None = None) -> str:
    return APP_PAGE + "?v=" + (ver or current_version())


def player_keyboard() -> dict:
    return {"inline_keyboard": [[{"text": "🎧 Открыть плеер", "web_app": {"url": app_url()}}]]}


def send_message(chat_id: int, text: str, reply_markup=None, reply_to=None, parse_mode="HTML") -> dict:
    params = {"chat_id": chat_id, "text": text, "disable_web_page_preview": True}
    if parse_mode:
        params["parse_mode"] = parse_mode
    if reply_markup is not None:
        params["reply_markup"] = reply_markup
    if reply_to:
        params["reply_to_message_id"] = reply_to
    return api("sendMessage", params)


def is_cmd(text: str, name: str) -> bool:
    if not text:
        return False
    t = text.strip().split()[0].split("@")[0].lower()
    return t == "/" + name


def clean_title(raw: str) -> str:
    s = (raw or "").strip()
    s = re.sub(r"\.(mp3|wav|m4a|ogg|flac|aac|wma)$", "", s, flags=re.I)
    s = re.sub(r"^[\s\-_]*lorin\s*death\s*[-–—:_]*\s*", "", s, flags=re.I)
    s = re.sub(r"^[\s\-_]*(\d{1,3})(\s*[-.)]\s*|\s+)", "", s)
    s = re.sub(r"[_]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" -–—_.")
    return s or "Без названия"


def slugify(title: str, unique: str) -> str:
    table = str.maketrans(
        "абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
        "abvgdeezzijklmnoprstufhccss_y_eua",
    )
    s = title.lower().translate(table)
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")[:42] or "track"
    dest = ROOT / "audio" / f"{s}.mp3"
    if dest.exists():
        s = f"{s}-{unique[-6:]}"
    return s


def collect_art() -> tuple[list[Path], list[Path]]:
    bgs: list[Path] = []
    for d in BG_DIRS:
        if d.is_dir():
            bgs.extend(sorted(d.glob("*.png")))
            bgs.extend(sorted(d.glob("*.jpg")))
    cuts = sorted(CUT_DIR.glob("*.png")) if CUT_DIR.is_dir() else []
    return bgs, cuts


def font(path: str, size: int) -> ImageFont.FreeTypeFont:
    try:
        return ImageFont.truetype(path, size=size)
    except Exception:
        return ImageFont.truetype(FONT_FALLBACK, size=size)


def fit_square(im: Image.Image, size: int, bias: float = 0.5) -> Image.Image:
    im = im.convert("RGB")
    w, h = im.size
    side = min(w, h)
    x = int((w - side) * bias)
    y = int((h - side) * 0.35)
    y = max(0, min(h - side, y))
    x = max(0, min(w - side, x))
    return im.crop((x, y, x + side, y + side)).resize((size, size), Image.Resampling.LANCZOS)


def make_cover(title: str, index: int, out: Path) -> None:
    bgs, cuts = collect_art()
    if not bgs:
        bgs = list((ROOT / "covers").glob("*-wide.jpg")) or list((ROOT / "covers").glob("*.jpg"))
    bg = Image.open(bgs[index % len(bgs)])
    bias = (0.15, 0.5, 0.85, 0.3, 0.7)[index % 5]
    im = fit_square(bg, 600, bias)
    im = ImageEnhance.Brightness(im).enhance(0.45 + (index % 3) * 0.05)
    im = ImageEnhance.Contrast(im).enhance(1.2)
    im = ImageEnhance.Color(im).enhance(0.9)

    if cuts and index % 3 != 2:
        cut = Image.open(cuts[index % len(cuts)]).convert("RGBA")
        # scale cut so height covers ~90% of the canvas
        target_h = 560
        ratio = target_h / cut.size[1]
        cw, ch = int(cut.size[0] * ratio), int(cut.size[1] * ratio)
        cut = cut.resize((cw, ch), Image.Resampling.LANCZOS)
        # pin near the bottom, slightly off-center alternating
        ox = (600 - cw) // 2 + ((index % 2) * 2 - 1) * 30
        oy = 600 - ch + 20
        layer = Image.new("RGBA", (600, 600), (0, 0, 0, 0))
        layer.paste(cut, (ox, oy), cut)
        im = Image.alpha_composite(im.convert("RGBA"), layer).convert("RGB")

    # bottom gradient for title
    grad = Image.new("L", (600, 600), 0)
    gd = ImageDraw.Draw(grad)
    for y in range(280, 600):
        gd.line([(0, y), (600, y)], fill=int(220 * ((y - 280) / 320)))
    im = Image.composite(Image.new("RGB", (600, 600), (8, 2, 4)), im, grad)

    d = ImageDraw.Draw(im)
    # gold frame
    for i, col in enumerate([(212, 176, 86), (90, 60, 20), (232, 213, 163)]):
        d.rectangle((6 + i, 6 + i, 593 - i, 593 - i), outline=col, width=2 if i == 0 else 1)
    d.rectangle((18, 18, 581, 581), outline=(212, 176, 86))

    mark = font(FONT_MARK, 16)
    d.text((300, 40), "LORIN DEATH", font=mark, fill=(232, 213, 163), anchor="mt")

    # wrap title
    title_font_size = 42 if len(title) < 22 else 34 if len(title) < 36 else 28
    tf = font(FONT_TITLE, title_font_size)
    words = title.split()
    lines: list[str] = []
    cur = ""
    for w in words:
        trial = (cur + " " + w).strip()
        if tf.getlength(trial) <= 500 or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    lines = lines[:3]
    if len(lines) == 3 and len(words) > 6:
        lines[2] = lines[2].rstrip(".,;:") + "…" if len(" ".join(lines)) < len(title) else lines[2]
    total_h = len(lines) * (title_font_size + 6)
    y = 600 - 70 - total_h
    for line in lines:
        d.text((300, y), line, font=tf, fill=(243, 230, 216), anchor="mt")
        y += title_font_size + 6

    out.parent.mkdir(parents=True, exist_ok=True)
    im.save(out, "JPEG", quality=86, optimize=True)


def ffprobe_duration(path: Path) -> int:
    try:
        out = subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nk=1:nw=1", str(path)],
            text=True,
        ).strip()
        return int(round(float(out)))
    except Exception:
        return 0


def transcode(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    subprocess.check_call(
        [
            "ffmpeg", "-y", "-i", str(src),
            "-codec:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", "-ac", "2",
            str(dest),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def download_telegram_file(file_id: str, dest: Path) -> None:
    info = api("getFile", {"file_id": file_id})
    if not info.get("ok"):
        raise RuntimeError("getFile failed: " + info.get("description", "?"))
    path = info["result"].get("file_path")
    if not path:
        raise RuntimeError("getFile: no path")
    url = f"{API_BASE}/file/bot{token()}/{path}"
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url)
    with urllib.request.urlopen(req, timeout=120) as resp, open(dest, "wb") as f:
        while True:
            chunk = resp.read(1024 * 64)
            if not chunk:
                break
            f.write(chunk)


def extract_audio(msg: dict) -> dict | None:
    if msg.get("audio"):
        a = msg["audio"]
        return {
            "file_id": a["file_id"],
            "unique": a.get("file_unique_id") or a["file_id"],
            "size": a.get("file_size") or 0,
            "duration": a.get("duration") or 0,
            "title": a.get("title") or "",
            "performer": a.get("performer") or "",
            "filename": a.get("file_name") or "",
            "mime": a.get("mime_type") or "audio/mpeg",
        }
    doc = msg.get("document")
    if not doc:
        return None
    name = (doc.get("file_name") or "").lower()
    mime = (doc.get("mime_type") or "").lower()
    if not (mime.startswith("audio/") or re.search(r"\.(mp3|wav|m4a|ogg|flac|aac)$", name)):
        return None
    return {
        "file_id": doc["file_id"],
        "unique": doc.get("file_unique_id") or doc["file_id"],
        "size": doc.get("file_size") or 0,
        "duration": 0,
        "title": "",
        "performer": "",
        "filename": doc.get("file_name") or "",
        "mime": mime or "application/octet-stream",
    }


def lyrics_from_text(text: str) -> str:
    t = (text or "").strip()
    t = re.sub(r"^(текст|lyrics)\s*[:\-–—]\s*", "", t, flags=re.I)
    return t.strip()


def apply_bot_shell() -> dict:
    report = {}
    r = api("setMyDescription", {"description": DESC, "language_code": "ru"})
    report["setMyDescription_ru"] = r.get("ok")
    r = api("setMyDescription", {"description": DESC})
    report["setMyDescription"] = r.get("ok")
    r = api("setMyShortDescription", {"short_description": SHORT_DESC, "language_code": "ru"})
    report["setMyShortDescription_ru"] = r.get("ok")
    r = api("setMyShortDescription", {"short_description": SHORT_DESC})
    report["setMyShortDescription"] = r.get("ok")
    cmds = [
        {"command": "start", "description": "Открыть МоррисГрад"},
        {"command": "player", "description": "Открыть плеер"},
        {"command": "help", "description": "Как слушать и скачивать"},
    ]
    r = api("setMyCommands", {"commands": cmds})
    report["setMyCommands"] = r.get("ok")

    avatar = ROOT / "bot_avatar.jpg"
    photo_ok = False
    photo_err = ""
    if avatar.exists():
        for method, field in (
            ("setMyProfilePhoto", "photo"),
            ("setMyProfilePhoto", "file"),
        ):
            r = api_file(method, {}, field, avatar, "image/jpeg")
            if r.get("ok"):
                photo_ok = True
                photo_err = ""
                break
            photo_err = r.get("description") or r.get("error_code") or "failed"
            # also try input object style? already failed
        report["setMyProfilePhoto"] = photo_ok
        report["setMyProfilePhoto_error"] = photo_err
        report["bot_avatar"] = str(avatar)
    return report


def set_menu_button(ver: str) -> dict:
    menu = {"type": "web_app", "text": "Плеер", "web_app": {"url": app_url(ver)}}
    r1 = api("setChatMenuButton", {"menu_button": menu})
    r2 = api("setChatMenuButton", {"chat_id": OWNER_ID, "menu_button": menu})
    return {"default": r1.get("ok"), "user": r2.get("ok")}


def wait_pages(ver: str, timeout: int = 90) -> bool:
    url = app_url(ver)
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            req = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                body = resp.read().decode("utf-8", "ignore")
            if ver in body:
                return True
        except Exception:
            pass
        time.sleep(6)
    return False


def git_commit_and_push(message: str) -> str:
    subprocess.check_call(["git", "add", "audio", "covers", "data/catalog.json", "js/catalog.js", "js/app.js", "index.html", "sw.js", "VERSION", "css", "bot_avatar.jpg"], cwd=REPO)
    st = subprocess.check_output(["git", "status", "--porcelain"], cwd=REPO, text=True)
    if not st.strip():
        return ""
    env = os.environ.copy()
    subprocess.check_call(["git", "commit", "-m", message], cwd=REPO, env=env)
    sha = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=REPO, text=True).strip()
    subprocess.check_call(["git", "push", "origin", "main"], cwd=REPO)
    return sha


def fetch_all_updates(start_offset: int) -> tuple[list, int]:
    offset = start_offset
    all_u: list = []
    while True:
        r = api("getUpdates", {"offset": offset, "timeout": 0, "limit": 100, "allowed_updates": ["message"]}, timeout=30)
        if not r.get("ok"):
            log("getUpdates failed:", r.get("description"))
            break
        batch = r.get("result") or []
        if not batch:
            break
        all_u.extend(batch)
        offset = batch[-1]["update_id"] + 1
        if len(batch) < 100:
            break
    return all_u, offset


def process_audio(meta: dict, cat: dict, cover_index: int) -> dict:
    title_src = meta["title"] or meta["filename"] or ""
    if meta["performer"] and not meta["title"] and meta["filename"]:
        title_src = meta["filename"]
    title = clean_title(title_src)
    # if title still looks like performer-title
    if meta["title"] and meta["performer"] and not re.search(r"lorin\s*death", meta["title"], re.I):
        title = clean_title(meta["title"])

    unique = meta["unique"]
    slug = slugify(title, unique)
    raw_path = INBOX / f"{unique}.bin"
    mp3_path = ROOT / "audio" / f"{slug}.mp3"
    cover_path = ROOT / "covers" / f"{slug}.jpg"
    cover_wide = ROOT / "covers" / f"{slug}-wide.jpg"

    log("download", unique, "->", title)
    download_telegram_file(meta["file_id"], raw_path)
    transcode(raw_path, mp3_path)
    try:
        raw_path.unlink()
    except Exception:
        pass
    dur = ffprobe_duration(mp3_path) or int(meta.get("duration") or 0)
    make_cover(title, cover_index, cover_path)
    # wide: reuse square resized to 16:9 letterbox/crop
    sq = Image.open(cover_path).convert("RGB")
    wide = Image.new("RGB", (1200, 675), (8, 2, 4))
    up = sq.resize((675, 675), Image.Resampling.LANCZOS)
    wide.paste(up, ((1200 - 675) // 2, 0))
    # better: crop a 16:9 from a darkened bg-only? Fine for now — actually stretch a center band
    wide = sq.resize((1200, 1200), Image.Resampling.LANCZOS).crop((0, 262, 1200, 262 + 675))
    wide.save(cover_wide, "JPEG", quality=84, optimize=True)

    rec = {
        "id": slug,
        "title": title,
        "artistId": ARTIST_ID,
        "artistName": ARTIST_NAME,
        "featured": None,
        "cover": f"covers/{slug}.jpg",
        "coverWide": f"covers/{slug}-wide.jpg",
        "audio": f"audio/{slug}.mp3",
        "duration": dur,
        "lyrics": "",
    }
    # keep only Lorin as artist
    cat["artists"] = [a for a in cat.get("artists", []) if a.get("id") == ARTIST_ID]
    if not cat["artists"]:
        cat["artists"] = [{
            "id": ARTIST_ID,
            "name": ARTIST_NAME,
            "bio": "Голос МоррисГрада. Песни о тьме, нежности и тех, кого этот мир не отпускает.",
            "avatar": "covers/artist-lorin.jpg",
            "banner": "covers/somnitelno-i-pust-wide.jpg",
        }]
    cat["tracks"].append(rec)
    return rec


def main() -> int:
    STATE.mkdir(parents=True, exist_ok=True)
    INBOX.mkdir(parents=True, exist_ok=True)

    shell = apply_bot_shell()
    log("bot shell:", json.dumps(shell, ensure_ascii=False))

    processed = set(load_json(PROCESSED_PATH, []))
    last = load_json(LAST_PATH, {})
    cover_index = int(load_json(COVER_IDX_PATH, 0) or 0)
    offset = int(load_json(OFFSET_PATH, {}).get("offset", 0) or 0)

    updates, next_offset = fetch_all_updates(offset)
    log("updates:", len(updates), "offset", offset, "->", next_offset)

    cat = load_catalog()
    added: list[dict] = []
    too_large: list[str] = []
    lyric_updates: list[str] = []
    welcomes: list[tuple[int, int, str]] = []  # chat, reply_to, kind
    errors: list[str] = []

    for u in updates:
        msg = u.get("message") or u.get("edited_message") or {}
        from_user = (msg.get("from") or {})
        uid = from_user.get("id")
        chat_id = (msg.get("chat") or {}).get("id")
        text = (msg.get("text") or msg.get("caption") or "").strip()
        mid = msg.get("message_id")

        # commands from anyone
        if text and (is_cmd(text, "start") or is_cmd(text, "player") or is_cmd(text, "help")):
            kind = "help" if is_cmd(text, "help") else "welcome"
            welcomes.append((chat_id, mid, kind))
            # still may have audio? unlikely with a command-only message
            continue

        if uid != OWNER_ID:
            continue

        # lyrics follow-up
        reply = msg.get("reply_to_message") or {}
        is_lyric = False
        if text and not extract_audio(msg):
            if re.match(r"^(текст|lyrics)\b", text, re.I):
                is_lyric = True
            elif reply and last and reply.get("message_id") == last.get("confirm_message_id"):
                is_lyric = True
            elif reply and last and last.get("track_id") and reply.get("from", {}).get("is_bot"):
                # reply to our confirmation
                is_lyric = True
        if is_lyric and last.get("track_id"):
            body = lyrics_from_text(text)
            if body:
                for t in cat["tracks"]:
                    if t["id"] == last["track_id"]:
                        t["lyrics"] = body
                        lyric_updates.append(t["title"])
                        log("lyrics for", t["title"])
                        break
            continue

        meta = extract_audio(msg)
        if not meta:
            continue
        if meta["unique"] in processed:
            log("skip already processed", meta["unique"])
            continue
        if meta["size"] and meta["size"] > MAX_BYTES:
            too_large.append(clean_title(meta["title"] or meta["filename"] or "трек"))
            send_message(
                chat_id,
                "Этот файл больше 20 МБ — Telegram не отдаёт такие боту. Пришли, пожалуйста, mp3 поменьше.",
                reply_to=mid,
                parse_mode=None,
            )
            processed.add(meta["unique"])
            continue
        try:
            rec = process_audio(meta, cat, cover_index)
            cover_index += 1
            added.append(rec)
            processed.add(meta["unique"])
            last = {
                "track_id": rec["id"],
                "title": rec["title"],
                "chat_id": chat_id,
                "source_message_id": mid,
            }
        except Exception as e:
            errors.append(f"{clean_title(meta.get('title') or meta.get('filename') or meta['unique'])}: {e}")
            log("error processing audio:", type(e).__name__, e)
            # do not mark processed so a later run can retry

    # persist offset even if we continue later
    if next_offset:
        save_json(OFFSET_PATH, {"offset": next_offset})
    save_json(PROCESSED_PATH, sorted(processed))
    save_json(COVER_IDX_PATH, cover_index)
    save_json(LAST_PATH, last)

    ver = current_version()
    pushed = ""
    if added or lyric_updates:
        write_catalog(cat)
        ver = bump_version()
        names = ", ".join(t["title"] for t in added[:8])
        msg = "Add tracks from Telegram" if added else "Add lyrics from Telegram"
        if added:
            msg = f"Add {len(added)} tracks from Telegram"
            if len(added) <= 3:
                msg += ": " + ", ".join(t["title"] for t in added)
        try:
            pushed = git_commit_and_push(msg)
            log("pushed", pushed, "ver", ver)
        except Exception as e:
            log("git push failed:", e)
            errors.append("git: " + str(e))
        pages_ok = wait_pages(ver, 90)
        log("pages ready:" if pages_ok else "pages not confirmed yet:", app_url(ver))
        set_menu_button(ver)

    # welcome replies (after menu url bump so the button is fresh)
    for chat_id, mid, kind in welcomes:
        body = HELP if kind == "help" else WELCOME
        send_message(chat_id, body, reply_markup=player_keyboard(), reply_to=mid)

    if added or too_large or errors or lyric_updates:
        # one summary to the owner, not per-track confirmations
        lines = []
        if added:
            lines.append(f"✅ В плеер добавлено песен: <b>{len(added)}</b>.")
            shown = added[:20]
            for t in shown:
                lines.append("• " + t["title"])
            if len(added) > 20:
                lines.append(f"…и ещё {len(added) - 20}")
        if lyric_updates:
            lines.append("Тексты сохранены для: " + ", ".join(lyric_updates))
        if too_large:
            lines.append("Слишком большие (нужен mp3 до 20 МБ): " + ", ".join(too_large))
        if errors:
            lines.append("Не удалось обработать: " + "; ".join(errors[:8]))
        if added:
            lines.append("\nОткрой плеер кнопкой ниже — это новая версия.")
        text = "\n".join(lines)
        r = send_message(OWNER_ID, text, reply_markup=player_keyboard() if added else None)
        if r.get("ok") and added:
            last["confirm_message_id"] = r["result"]["message_id"]
            save_json(LAST_PATH, last)
            log("summary sent, message_id", r["result"]["message_id"])
        elif not r.get("ok"):
            log("summary failed:", r.get("description"))
    else:
        log("nothing new to add")

    log("done added=", len(added), "welcomes=", len(welcomes), "lyrics=", len(lyric_updates))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        log("fatal:", type(e).__name__, e)
        sys.exit(1)
