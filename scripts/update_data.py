#!/usr/bin/env python3
"""Fetch public ParaDB charts and publish uploader U9EAF8A's YouTube previews.

ParaDB is the primary chart source. ParaCommsDB's public API fills gaps for charts
that ParaDB does not provide and supplies charting-time data for estimates.
Both sources are deduplicated by normalized artist/title and by YouTube video ID.
"""
import gzip
import hashlib
import html
import io
import json
import math
import os
import re
import time
import unicodedata
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urljoin
from urllib.request import Request, urlopen

API = "https://paradb.net/api/maps"
UPLOADER = "U9EAF8A"
LIMIT = 100
DATA_DIR = Path(__file__).resolve().parents[1] / "data"
OUT = DATA_DIR / "charts.json"
MODS_OUT = DATA_DIR / "mods.json"
KITS_OUT = DATA_DIR / "kits.json"
COVERS_DIR = DATA_DIR / "covers"
THUNDERSTORE_API = "https://thunderstore.io/c/paradiddle/api/v1/package/"
URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)

COMMS_BASE = "https://paracommsdb.fencil.xyz"
COMMS_API = f"{COMMS_BASE}/api/charts/"
COMMS_USER = "AlexFDR"
COMMS_CACHE = Path(os.environ.get("PARACOMMS_CACHE_DIR") or (DATA_DIR / ".cache" / "paracommsdb"))
CACHE_TTL = 30 * 24 * 60 * 60
REFRESH_REMOTE = os.environ.get("REFRESH_REMOTE", "").strip().lower() in {"1", "true", "yes"}
DIFFICULTY_RANK = {"expert": 5, "insane": 5, "expert+": 5, "hard": 4, "medium": 3, "normal": 3, "easy": 2}

COMMS_KIT_LINK_RE = re.compile(r'<a class="poster-link" href="(/kit/(\d+)/)">', re.I)
COMMS_KIT_HEADING_RE = re.compile(r'<h2 class="flush">\s*(?:🥁\s*)?(.*?)</h2>', re.I | re.S)
COMMS_KIT_IMAGE_RE = re.compile(r'src="(/kit/\d+/(?:image|pic/\d+)/[^"]*)"', re.I)
COMMS_CARD_RE = re.compile(r'<div class="card">(.*?)</div>', re.I | re.S)


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []

    def handle_starttag(self, tag, attrs):
        if tag.lower() == "a":
            href = dict(attrs).get("href")
            if href:
                self.urls.append(html.unescape(href))


def youtube_id(value):
    value = html.unescape(str(value or "")).strip()
    if not value:
        return None
    match = re.match(r"^https?://(?:www\.)?youtu\.be/([\w-]+)", value, re.I)
    if match:
        return match.group(1)
    match = re.match(r"^https?://(?:(?:www|m)\.)?youtube(?:-nocookie)?\.com/(?:watch\?.*?v=|embed/|shorts/|live/)([\w-]+)", value, re.I)
    return match.group(1) if match else None


def normalize(value):
    value = unicodedata.normalize("NFKD", str(value or ""))
    value = "".join(char for char in value if not unicodedata.combining(char))
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def strip_html(value):
    text = re.sub(r"<br\s*/?>", " ", value or "", flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def parse_date(value):
    value = (value or "").strip()
    if not value:
        return None
    try:
        return datetime.strptime(value, "%d %b %Y").date().isoformat()
    except ValueError:
        pass
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).date().isoformat()
    except ValueError:
        return value


def is_alexfdr_chart(item):
    owner = normalize(item.get("uploader") or item.get("owner") or item.get("creator"))
    return owner == normalize(COMMS_USER) or normalize(COMMS_USER) in owner


def price_entry_from_comms(chart):
    """Build estimate input from ParaCommsDB API chartingTime/difficulties.

    The API guarantees chartingTime[i] corresponds to difficulties[i].
    """
    difficulties = chart.get("difficulties") or []
    times = chart.get("chartingTime") or []
    pairs = []
    for index, difficulty in enumerate(difficulties):
        seconds = times[index] if index < len(times) else None
        if seconds is None or seconds == "":
            continue
        try:
            seconds = float(seconds)
        except (TypeError, ValueError):
            continue
        if seconds < 0:
            continue
        pairs.append((str(difficulty), seconds))
    if not pairs:
        return None

    def rank(item):
        name, _seconds = item
        return (DIFFICULTY_RANK.get(name.strip().casefold(), 0), name.strip().casefold() == "expert")

    expert = None
    for name, seconds in pairs:
        if name.strip().casefold() == "expert":
            expert = (name, seconds)
            break
    if expert is None:
        expert = max(pairs, key=rank)

    other = [name for name, _seconds in pairs if name != expert[0] or _seconds != expert[1] or pairs.count(expert) > 1]
    # Keep "other difficulties" as the non-selected difficulty labels.
    other = []
    selected_used = False
    for name, seconds in pairs:
        if not selected_used and name == expert[0] and seconds == expert[1]:
            selected_used = True
            continue
        other.append(name)

    return {
        "title": chart.get("title", ""),
        "artist": chart.get("artist", ""),
        "album": chart.get("album", "") or "",
        "expertMappingTimeSeconds": expert[1],
        "selectedDifficulty": expert[0],
        "otherDifficulties": sorted(other),
    }


def estimate_price(entry, album_song_count):
    seconds = entry.get("expertMappingTimeSeconds")
    if seconds is None:
        return None
    raw_minutes = max(0.0, float(seconds)) / 60.0
    rounded_minutes = math.floor(raw_minutes / 10.0 + 0.5) * 10
    expert_cost = max(2, int(rounded_minutes / 10))
    other_difficulties = sorted(entry.get("otherDifficulties", []))
    other_cost = len(other_difficulties) * 2
    if album_song_count >= 6:
        base = 10
        base_reason = "album rate: 6+ matched songs"
    elif raw_minutes < 45:
        base = 15
        base_reason = "Expert time under 45 minutes"
    else:
        base = 20
        base_reason = "standard base"
    return {
        "base": base,
        "baseReason": base_reason,
        "serviceFee": 2,
        "albumSongCount": album_song_count,
        "albumDiscountApplied": album_song_count >= 6,
        "expertMinutesRaw": round(raw_minutes, 1),
        "expertMinutesRounded": rounded_minutes,
        "expertCost": expert_cost,
        "otherDifficultyCount": len(other_difficulties),
        "otherDifficultyCost": other_cost,
        "total": base + 2 + expert_cost + other_cost,
    }


def cover_url(chart):
    art = chart.get("albumArt")
    if not art:
        return None
    value = str(art)
    if value.startswith("https://"):
        return value
    filename = value.rsplit("/", 1)[-1]
    return f"https://paradb.net/covers/{quote(str(chart.get('id', '')), safe='')}/{quote(filename, safe='')}"


COVER_EXTENSIONS = (".webp", ".jpg", ".png", ".gif", ".img")
COVER_EXT_BY_TYPE = {
    "image/webp": ".webp",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
}


def cover_extension(content_type, body):
    ext = COVER_EXT_BY_TYPE.get(content_type)
    if ext:
        return ext
    if body.startswith(b"RIFF") and body[8:12] == b"WEBP":
        return ".webp"
    if body.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if body.startswith(b"\x89PNG"):
        return ".png"
    if body.startswith(b"GIF8"):
        return ".gif"
    return ".img"


def optimize_cover(body, ext):
    """Resize covers to a web-friendly thumbnail, keeping the original if Pillow is missing."""
    try:
        from PIL import Image
    except ImportError:
        return body, ext
    try:
        with Image.open(io.BytesIO(body)) as image:
            image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
            image.thumbnail((960, 960), getattr(getattr(Image, "Resampling", Image), "LANCZOS"))
            output = io.BytesIO()
            image.save(output, format="WEBP", quality=82, method=6)
            return output.getvalue(), ".webp"
    except Exception as error:
        print(f"Warning: could not optimize cover: {error}")
        return body, ext


def cache_cover(url):
    """Store a cover/image locally once and return its site-relative URL.

    Cache-first by default to avoid remote load. Existing cached file is always reused.
    Set REFRESH_REMOTE=1 only when a forced refresh is explicitly desired.
    """
    if not url or not str(url).startswith("https://"):
        return None
    url = str(url)
    digest = hashlib.sha256(f"thumb-v2|{url}".encode("utf-8")).hexdigest()[:16]
    for ext in COVER_EXTENSIONS:
        cached = COVERS_DIR / f"{digest}{ext}"
        if cached.is_file() and cached.stat().st_size:
            return f"data/covers/{cached.name}"
    # Avoid repeated failed remote image requests.
    stale = cache_read("images-miss", digest, allow_stale=not REFRESH_REMOTE)
    if stale and not REFRESH_REMOTE:
        return None
    try:
        request = Request(
            url,
            headers={
                "User-Agent": "AlexFDRParaDBGallery/1.0",
                "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            },
        )
        with urlopen(request, timeout=45) as response:
            content_type = response.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
            body = response.read()
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        print(f"Warning: could not cache cover {url}: {error}")
        cache_write("images-miss", digest, {"url": url, "error": str(error)})
        return None
    if not body:
        return None
    body, ext = optimize_cover(body, cover_extension(content_type, body))
    path = COVERS_DIR / f"{digest}{ext}"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    time.sleep(0.05)
    return f"data/covers/{path.name}"


def fetch_json(url, timeout=45):
    request = Request(url, headers={"User-Agent": "AlexFDRParaDBGallery/1.0", "Accept": "application/json"})
    with urlopen(request, timeout=timeout) as response:
        body = response.read()
        if response.headers.get("Content-Encoding", "").lower() == "gzip":
            body = gzip.decompress(body)
        return json.loads(body.decode("utf-8"))


def get_page(offset):
    query = urlencode({"query": "", "limit": LIMIT, "offset": offset})
    url = f"{API}?{query}"
    key = f"maps-{offset}-{LIMIT}"
    if not REFRESH_REMOTE:
        cached = cache_read("paradb", key)
        if cached is not None:
            return cached
    try:
        payload = fetch_json(url)
    except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError) as error:
        cached = cache_read("paradb", key)
        if cached is not None:
            print(f"Warning: using cached ParaDB page {offset}: {error}")
            return cached
        raise
    cache_write("paradb", key, payload)
    time.sleep(0.1)
    return payload


def fetch_html(url):
    request = Request(
        url,
        headers={
            "User-Agent": "AlexFDRParaDBGallery/1.0",
            "Accept": "text/html,application/xhtml+xml",
        },
    )
    with urlopen(request, timeout=45) as response:
        markup = response.read().decode("utf-8", "replace")
    time.sleep(0.15)
    return markup


def cache_path(kind, key):
    return COMMS_CACHE / kind / f"{key}.json"


def cache_read(kind, key, allow_stale=False):
    path = cache_path(kind, key)
    if not path.exists():
        return None
    try:
        envelope = json.loads(path.read_text(encoding="utf-8"))
        # Cache-first by default: reuse cached data to avoid remote load.
        # REFRESH_REMOTE=1 forces live fetches, but callers can still fall back to stale cache on errors.
        if REFRESH_REMOTE and not allow_stale:
            return None
        return envelope.get("data")
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return None


def cache_write(kind, key, data):
    path = cache_path(kind, key)
    path.parent.mkdir(parents=True, exist_ok=True)
    envelope = {"fetchedAt": time.time(), "data": data}
    path.write_text(json.dumps(envelope, ensure_ascii=False), encoding="utf-8")


def fetch_with_cache_fallback(url, kind, key):
    """Cache-first when REFRESH_REMOTE is not set; otherwise live with cache fallback."""
    if not REFRESH_REMOTE:
        cached = cache_read(kind, key)
        if cached is not None:
            return cached
    try:
        markup = fetch_html(url)
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        cached = cache_read(kind, key, allow_stale=True)
        if cached is not None:
            print(f"Warning: using cached {kind}/{key}: {error}")
            return cached
        raise
    cache_write(kind, key, markup)
    return markup


def split_comms_title(value):
    text = html.unescape(value or "").strip()
    if " - " in text:
        artist, title = text.split(" - ", 1)
        return artist.strip(), title.strip()
    return "", text


def comms_api_charts():
    """Fetch all AlexFDR chart records from the ParaCommsDB public API.

    Uses a local cache aggressively to avoid API load. Set REFRESH_REMOTE=1 to
    refresh the cache from the live API.
    """
    charts = []
    page = 1
    pages = 1
    while page <= pages:
        key = f"api-q-{normalize(COMMS_USER)}-p{page}"
        cached = None if REFRESH_REMOTE else cache_read("comms-api", key)
        if cached is None:
            query = urlencode({"q": COMMS_USER, "page": page})
            url = f"{COMMS_API}?{query}"
            try:
                payload = fetch_json(url)
            except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError) as error:
                cached = cache_read("comms-api", key, allow_stale=True)
                if cached is None:
                    raise
                print(f"Warning: using cached ParaCommsDB API page {page}: {error}")
                payload = cached
            else:
                cache_write("comms-api", key, payload)
                time.sleep(0.1)
        else:
            payload = cached
        results = payload.get("results") or []
        charts.extend(results)
        pages = int(payload.get("pages") or page)
        page += 1
        if not results:
            break
    return charts


def youtube_id_from_html(markup):
    """Find the first YouTube video ID linked in a chart description."""
    text = markup or ""
    parser = Links()
    parser.feed(text)
    for candidate in parser.urls + URL_RE.findall(text):
        video_id = youtube_id(candidate.rstrip(".,);]"))
        if video_id:
            return video_id
    return None


def comms_chart_detail(chart_id):
    """Fetch (and cache) a single ParaCommsDB chart record from the API."""
    key = str(chart_id)
    cached = cache_read("comms-detail", key)
    if cached is not None:
        return cached
    try:
        payload = fetch_json(f"{COMMS_API}{quote(key, safe='')}/")
    except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError):
        return None
    cache_write("comms-detail", key, payload)
    time.sleep(0.05)
    return payload


def comms_chart_list():
    """Return chart metadata from the ParaCommsDB API."""
    charts = []
    seen = set()
    try:
        items = comms_api_charts()
    except (HTTPError, URLError, TimeoutError, OSError, json.JSONDecodeError) as error:
        print(f"Warning: ParaCommsDB API unavailable: {error}")
        return []
    for item in items:
        if not is_alexfdr_chart(item):
            continue
        chart_id = str(item.get("id") or "")
        if not chart_id or chart_id in seen:
            continue
        seen.add(chart_id)
        video_url = str(item.get("video_url") or "").strip()
        video_id = youtube_id(video_url)
        if not video_id and not item.get("is_pack"):
            # Some chart records omit video_url in list responses; the detail
            # record (or its description) often still has the YouTube preview.
            detail = comms_chart_detail(chart_id)
            if detail:
                if not video_url:
                    video_url = str(detail.get("video_url") or "").strip()
                    video_id = youtube_id(video_url)
                if not video_id:
                    video_id = youtube_id_from_html(detail.get("description_html") or "")
                    if video_id and not video_url:
                        video_url = f"https://www.youtube.com/watch?v={video_id}"
        charts.append({
            "id": chart_id,
            "title": item.get("title") or "",
            "artist": item.get("artist") or "",
            "album": item.get("album") or "",
            "chartUrl": item.get("page_url") or f"{COMMS_BASE}/chart/{quote(chart_id, safe='')}/",
            "coverUrl": item.get("cover_url") or None,
            "videoUrl": video_url or (f"https://www.youtube.com/watch?v={video_id}" if video_id else None),
            "videoId": video_id,
            "submissionDate": parse_date(item.get("created") or item.get("updated")),
            "difficulties": item.get("difficulties") or [],
            "chartingTime": item.get("chartingTime") or [],
            "isPack": bool(item.get("is_pack")),
            "tag": item.get("tag") or "",
        })
    return charts


def comms_price_index(charts):
    """Map normalized song key -> best available ParaCommsDB price entry."""
    index = {}
    for chart in charts:
        if not is_alexfdr_chart(chart):
            # list already filtered, but keep safe
            pass
        entry = price_entry_from_comms(chart)
        if not entry:
            continue
        key = f"{normalize(chart.get('title'))}|{normalize(chart.get('artist'))}"
        # Prefer Expert entry, then one with most timing info.
        current = index.get(key)
        if current is None:
            index[key] = entry
            continue
        cur_is_expert = str(current.get("selectedDifficulty", "")).casefold() == "expert"
        new_is_expert = str(entry.get("selectedDifficulty", "")).casefold() == "expert"
        if new_is_expert and not cur_is_expert:
            index[key] = entry
    return index


def get_comms_charts(listings, charts_by_id, seen_songs, seen_videos):
    added = 0
    for chart in listings:
        if chart.get("isPack"):
            continue
        video_id = chart.get("videoId")
        song_key = f"{normalize(chart['title'])}|{normalize(chart['artist'])}"
        if song_key in seen_songs or (video_id and video_id in seen_videos):
            continue
        seen_songs.add(song_key)
        if video_id:
            seen_videos.add(video_id)

        charts_by_id[f"comms:{chart['id']}:{video_id or 'cover'}"] = {
            "id": chart["id"],
            "title": chart["title"],
            "artist": chart["artist"],
            "submissionDate": chart.get("submissionDate"),
            "video": {"id": video_id, "url": chart.get("videoUrl")} if video_id else None,
            "coverUrl": chart.get("coverUrl"),
            "chartUrl": chart["chartUrl"],
            "_priceEntry": price_entry_from_comms(chart),
            "_album": chart.get("album", ""),
        }
        added += 1
    return added


def comms_kit_list():
    try:
        markup = fetch_with_cache_fallback(f"{COMMS_BASE}/u/{COMMS_USER}/kits/", "lists", "kits")
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        print(f"Warning: ParaCommsDB kit list unavailable: {error}")
        return []
    kits = []
    seen = set()
    for href, kit_id in COMMS_KIT_LINK_RE.findall(markup):
        if kit_id in seen:
            continue
        seen.add(kit_id)
        kits.append({"id": kit_id, "kitUrl": urljoin(COMMS_BASE, href)})
    return kits


def comms_kit_detail(kit):
    kit_id = kit["id"]
    if not REFRESH_REMOTE:
        cached = cache_read("kits", kit_id)
        if cached is not None:
            return cached
    try:
        markup = fetch_html(kit["kitUrl"])
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        cached = cache_read("kits", kit_id, allow_stale=True)
        if cached is not None:
            print(f"Warning: using cached kit {kit_id}: {error}")
            return cached
        raise
    heading = COMMS_KIT_HEADING_RE.search(markup)
    pieces = re.search(r"(\d+)\s+pieces", markup, re.I)
    downloads = re.search(r"(\d+)\s+Downloads", markup, re.I)
    date_match = re.search(r"\b(\d{1,2}\s+[A-Za-z]{3}\s+\d{4})\b", markup)
    description = ""
    for candidate in COMMS_CARD_RE.findall(markup):
        if "detail-head" in candidate or "Rating:" in candidate:
            continue
        description = strip_html(candidate)
        if description:
            break
    images = [
        urljoin(COMMS_BASE, html.unescape(src))
        for src in COMMS_KIT_IMAGE_RE.findall(markup)
    ]
    data = {
        "name": strip_html(heading.group(1)) if heading else f"Kit {kit_id}",
        "pieces": int(pieces.group(1)) if pieces else None,
        "downloads": int(downloads.group(1)) if downloads else 0,
        "uploadedAt": parse_date(date_match.group(1)) if date_match else None,
        "description": description,
        "images": list(dict.fromkeys(images)),
        "downloadUrl": f"{COMMS_BASE}/kit/{kit_id}/download/",
    }
    cache_write("kits", kit_id, data)
    return data


def get_comms_kits():
    try:
        listings = comms_kit_list()
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        print(f"Warning: ParaCommsDB kit list unavailable: {error}")
        return []

    kits = []
    seen_ids = set()
    seen_names = set()
    for listing in listings:
        try:
            detail = comms_kit_detail(listing)
        except (HTTPError, URLError, TimeoutError, OSError) as error:
            print(f"Warning: skipping ParaCommsDB kit {listing['id']}: {error}")
            continue
        name_key = normalize(detail.get("name"))
        if listing["id"] in seen_ids or (name_key and name_key in seen_names):
            continue
        seen_ids.add(listing["id"])
        seen_names.add(name_key)
        kits.append({
            "id": listing["id"],
            "name": detail.get("name", ""),
            "owner": COMMS_USER,
            "pieces": detail.get("pieces"),
            "downloads": detail.get("downloads", 0),
            "uploadedAt": detail.get("uploadedAt"),
            "description": detail.get("description", ""),
            "images": detail.get("images", []),
            "kitUrl": listing["kitUrl"],
            "downloadUrl": detail.get("downloadUrl", ""),
        })
    kits.sort(key=lambda item: item.get("uploadedAt") or "", reverse=True)
    return kits


def get_thunderstore_mods():
    cache_key = "alexfdr-mods"
    if not REFRESH_REMOTE:
        cached = cache_read("thunderstore", cache_key)
        if cached is not None:
            return cached

    packages = []
    next_url = THUNDERSTORE_API
    try:
        while next_url:
            request = Request(
                next_url,
                headers={
                    "User-Agent": "AlexFDRParaDBGallery/1.0",
                    "Accept": "application/json",
                    "Accept-Encoding": "gzip",
                },
            )
            with urlopen(request, timeout=45) as response:
                body = response.read()
                if response.headers.get("Content-Encoding", "").lower() == "gzip":
                    body = gzip.decompress(body)
                payload = json.loads(body.decode("utf-8"))
            if isinstance(payload, list):
                packages.extend(payload)
                next_url = None
            elif isinstance(payload, dict) and isinstance(payload.get("results"), list):
                packages.extend(payload["results"])
                following = payload.get("next")
                next_url = urljoin(next_url, following) if following else None
            else:
                raise RuntimeError("Thunderstore returned an unexpected package list format")
    except (HTTPError, URLError, TimeoutError, OSError, RuntimeError, json.JSONDecodeError) as error:
        cached = cache_read("thunderstore", cache_key, allow_stale=True)
        if cached is not None:
            print(f"Warning: using cached Thunderstore mods: {error}")
            return cached
        raise

    mods = []
    for package in packages:
        if package.get("is_deprecated"):
            continue
        owner = str(package.get("owner") or "")
        if owner.casefold() != "alexfdr":
            continue
        versions = package.get("versions") or []
        active_versions = [version for version in versions if version.get("is_active", True)]
        version = active_versions[0] if active_versions else {}
        icon = version.get("icon")
        if isinstance(icon, str) and icon.startswith("/"):
            icon = f"https://thunderstore.io{icon}"
        icon_local = cache_cover(icon) if isinstance(icon, str) and icon.startswith("https://") else None
        download_url = version.get("download_url")
        if isinstance(download_url, str) and download_url.startswith("/"):
            download_url = f"https://thunderstore.io{download_url}"
        dependencies = [
            str(dep) for dep in (version.get("dependencies") or []) if isinstance(dep, str)
        ]
        mods.append({
            "name": package.get("name"),
            "fullName": package.get("full_name"),
            "owner": package.get("owner"),
            "packageUrl": package.get("package_url"),
            "dateCreated": package.get("date_created"),
            "dateUpdated": package.get("date_updated"),
            "ratingScore": package.get("rating_score", 0),
            "isPinned": package.get("is_pinned", False),
            "isDeprecated": package.get("is_deprecated", False),
            "totalDownloads": package.get("total_downloads", 0),
            "latestVersion": version.get("version_number"),
            "description": version.get("description") or "",
            "downloadUrl": download_url,
            "downloads": version.get("downloads", 0),
            "iconUrl": icon_local or icon,
            "websiteUrl": version.get("website_url") or "",
            "dependencies": dependencies,
        })

    mods.sort(key=lambda mod: ((mod.get("dateUpdated") or ""), (mod.get("name") or "")), reverse=True)
    cache_write("thunderstore", cache_key, mods)
    return mods


def main():
    matches = {}
    seen_videos = set()
    seen_songs = set()
    offset = 0
    total = None

    # ParaCommsDB API is the source of charting-time/album metadata.
    comms_charts = comms_chart_list()
    comms_by_song = {}
    comms_price_by_song = {}
    comms_by_video = {}
    comms_price_by_video = {}
    for chart in comms_charts:
        song_key = f"{normalize(chart.get('title'))}|{normalize(chart.get('artist'))}"
        if song_key and song_key not in comms_by_song:
            comms_by_song[song_key] = chart
        video_id = chart.get("videoId")
        if video_id and video_id not in comms_by_video:
            comms_by_video[video_id] = chart
        entry = price_entry_from_comms(chart)
        if not entry:
            continue
        existing = comms_price_by_song.get(song_key)
        if existing is None:
            comms_price_by_song[song_key] = entry
        else:
            existing_is_expert = str(existing.get("selectedDifficulty", "")).casefold() == "expert"
            new_is_expert = str(entry.get("selectedDifficulty", "")).casefold() == "expert"
            if new_is_expert and not existing_is_expert:
                comms_price_by_song[song_key] = entry
        if video_id:
            existing_video = comms_price_by_video.get(video_id)
            if existing_video is None:
                comms_price_by_video[video_id] = entry
            else:
                existing_is_expert = str(existing_video.get("selectedDifficulty", "")).casefold() == "expert"
                new_is_expert = str(entry.get("selectedDifficulty", "")).casefold() == "expert"
                if new_is_expert and not existing_is_expert:
                    comms_price_by_video[video_id] = entry

    while total is None or offset < total:
        page = get_page(offset)
        total = page.get("total")
        if total is None:
            total = page.get("totalCount") or page.get("count") or 0
        results = page.get("results")
        if results is None:
            results = page.get("maps") or page.get("data") or []
        for chart in results:
            if chart.get("uploader") != UPLOADER:
                continue
            song_key = f"{normalize(chart.get('title'))}|{normalize(chart.get('artist'))}"
            if song_key in seen_songs:
                continue
            parser = Links()
            parser.feed(chart.get("description") or "")
            candidates = []
            for candidate in parser.urls + URL_RE.findall(chart.get("description") or ""):
                candidate = candidate.rstrip(".,);]")
                video_id = youtube_id(candidate)
                if video_id and all(item[0] != video_id for item in candidates):
                    candidates.append((video_id, candidate))
            comms = comms_by_song.get(song_key)
            if comms is None:
                comms = next((comms_by_video.get(vid) for vid, _ in candidates if comms_by_video.get(vid)), None)
            if not candidates:
                # ParaDB has no preview link; reuse the ParaCommsDB video if known
                # so the song is not lost or blocked from appearing.
                comms_video = (comms or {}).get("videoId")
                comms_url = (comms or {}).get("videoUrl")
                if comms_video and comms_url and comms_video not in seen_videos:
                    candidates = [(comms_video, comms_url)]
            if not candidates:
                continue
            canonical_video = (comms or {}).get("videoId")
            canonical_url = (comms or {}).get("videoUrl")
            # ParaCommsDB's video_url is authoritative when the song matches;
            # ParaDB descriptions can carry a stale preview link from another chart.
            if canonical_video and canonical_url and canonical_video not in seen_videos:
                video_id, candidate = canonical_video, canonical_url
            elif candidates:
                video_id, candidate = next(
                    (item for item in candidates if item[0] == canonical_video),
                    candidates[0],
                )
            else:
                continue
            # Secondary YouTube links in a chart description are alternate clips of
            # the same song, not separate charts. Mark all of them as seen so no
            # duplicate cards or comms-only entries are created.
            for other_id, _ in candidates:
                seen_videos.add(other_id)
            seen_videos.add(video_id)
            seen_songs.add(song_key)
            key = f"{chart['id']}:{video_id}"
            if key in matches:
                continue
            price_entry = comms_price_by_song.get(song_key) or comms_price_by_video.get(video_id)
            matches[key] = {
                "id": chart["id"],
                "title": chart["title"],
                "artist": chart["artist"],
                "submissionDate": chart.get("submissionDate"),
                "video": {"id": video_id, "url": candidate},
                "coverUrl": (comms or {}).get("coverUrl") or cover_url(chart),
                "chartUrl": (comms or {}).get("chartUrl") or f"https://paradb.net/map/{chart['id']}",
                "_priceEntry": price_entry,
                "_album": (price_entry or {}).get("album") or (comms or {}).get("album") or "",
            }
        offset += LIMIT

    added_comms = get_comms_charts(comms_charts, matches, seen_songs, seen_videos)

    album_counts = {}
    for chart in matches.values():
        key = normalize(chart.get("_album"))
        if key:
            album_counts[key] = album_counts.get(key, 0) + 1

    charts = []
    for chart in matches.values():
        entry = chart.pop("_priceEntry", None)
        album = chart.pop("_album", "")
        chart["coverUrl"] = cache_cover(chart.get("coverUrl"))
        if entry:
            album_key = normalize(album)
            chart["priceEstimate"] = estimate_price(entry, album_counts.get(album_key, 0))
        charts.append(chart)

    charts.sort(key=lambda chart: (chart["submissionDate"] or "", chart["title"].lower()), reverse=True)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    output = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z'),
        "uploader": UPLOADER,
        "count": len(charts),
        "pricingNote": "Rough estimate from ParaCommsDB chartingTime (API): selected difficulty uses Expert when available, otherwise the highest available difficulty. $15 base when selected mapping time is under 45 minutes, otherwise $20 base, plus $2 per extra difficulty, plus $2 service fee, plus max($2, 10-minute-rounded selected time). Matched albums with 6+ songs use a $10 base instead of $15/$20. 6-song album discount applied when the gallery contains 6+ matched charts from the same album.",
        "charts": charts,
    }
    OUT.write_text(json.dumps(output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(charts)} charts ({added_comms} from ParaCommsDB) to {OUT}")

    mods = get_thunderstore_mods()
    mods_output = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z'),
        "owner": "alexfdr",
        "count": len(mods),
        "mods": mods,
    }
    MODS_OUT.write_text(json.dumps(mods_output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(mods)} Thunderstore mods to {MODS_OUT}")

    kits = []
    for kit in comms_kit_list():
        try:
            detail = comms_kit_detail(kit)
        except (HTTPError, URLError, TimeoutError, OSError) as error:
            print(f"Warning: skipping ParaCommsDB kit {kit['id']}: {error}")
            continue
        detail_images = []
        for image in detail.get("images", []):
            local = cache_cover(image)
            if local:
                detail_images.append(local)
        kits.append({
            "id": kit["id"],
            "name": detail.get("name") or f"Kit {kit['id']}",
            "kitUrl": kit["kitUrl"],
            "downloadUrl": detail.get("downloadUrl"),
            "uploadedAt": detail.get("uploadedAt"),
            "pieces": detail.get("pieces"),
            "downloads": detail.get("downloads", 0),
            "description": detail.get("description", ""),
            "images": detail_images,
        })
    kits.sort(key=lambda kit: (kit.get("uploadedAt") or "", kit.get("name", "").lower()), reverse=True)
    kits_output = {
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z'),
        "uploader": COMMS_USER,
        "count": len(kits),
        "kits": kits,
    }
    KITS_OUT.write_text(json.dumps(kits_output, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(kits)} ParaCommsDB kits to {KITS_OUT}")


if __name__ == "__main__":
    try:
        main()
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError, RuntimeError) as error:
        raise SystemExit(f"ParaDB data refresh failed: {error}")
