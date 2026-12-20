#!/usr/bin/env python3
"""
Build static JSON API files (api/v1/*) from songs_java.bin.gz.

Outputs:
  <out>/api/v1/manifest.json
  <out>/api/v1/index.json
  <out>/api/v1/categories.json
  <out>/api/v1/artists.json
  <out>/api/v1/songs/<id>.json

With --with-site, also copies sdk/, songs_java.bin.gz, and writes an
interactive static API status/explorer landing page at <out>/index.html.
"""

from __future__ import annotations

import argparse
import datetime as dt_mod
import gzip
import hashlib
import json
import os
import re
import shutil
import struct
from pathlib import Path

API_VERSION = "1.0.0"
TICK_MS = 50
TPS = 20

def _load_artist_rules_from_sdk(sdk_path: Path) -> tuple[set[str], dict[str, str], str]:
    """Load genre/artist classification rules from sdk/music-api.js as single source of truth."""
    source = sdk_path.read_text(encoding="utf-8")

    label_match = re.search(r'export\s+const\s+OTHER_ARTIST_LABEL\s*=\s*"([^"]+)"', source)
    if not label_match:
        raise RuntimeError(f"Could not find OTHER_ARTIST_LABEL in {sdk_path}")
    other_label = label_match.group(1)

    genre_match = re.search(r"const\s+GENRE_CATEGORIES\s*=\s*new\s+Set\(\[(.*?)\]\);", source, re.S)
    if not genre_match:
        raise RuntimeError(f"Could not find GENRE_CATEGORIES in {sdk_path}")
    genres = set(re.findall(r'"((?:\\.|[^"\\])*)"', genre_match.group(1)))
    if not genres:
        raise RuntimeError(f"Parsed empty GENRE_CATEGORIES from {sdk_path}")

    suffix_match = re.search(r"const\s+SUFFIX_ARTIST_TITLES\s*=\s*new\s+Map\(\[(.*?)\]\);", source, re.S)
    if not suffix_match:
        raise RuntimeError(f"Could not find SUFFIX_ARTIST_TITLES in {sdk_path}")
    suffix_pairs = re.findall(r'\[\s*"((?:\\.|[^"\\])*)"\s*,\s*"((?:\\.|[^"\\])*)"\s*\]', suffix_match.group(1))
    suffix_map = {k: v for k, v in suffix_pairs}

    return genres, suffix_map, other_label


GENRE_CATEGORIES, SUFFIX_ARTIST_TITLES, OTHER_ARTIST_LABEL = _load_artist_rules_from_sdk(
    Path(__file__).resolve().parent.parent / "sdk" / "music-api.js"
)


def read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    result = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if not (b & 0x80):
            return result, pos
        shift += 7
        if shift > 35:
            raise ValueError(f"Invalid VarInt at offset {pos}")


def make_song_id(title: str) -> str:
    digest = hashlib.sha1(title.encode("utf-8")).hexdigest()[:8]
    ascii_part = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    if ascii_part:
        ascii_part = ascii_part[:40].strip("-")
        return f"{ascii_part}-{digest}"
    return f"song-{digest}"


def make_artist_id(name: str) -> str:
    if name == OTHER_ARTIST_LABEL:
        return "other"
    digest = hashlib.sha1(name.encode("utf-8")).hexdigest()[:8]
    ascii_part = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    if ascii_part:
        ascii_part = ascii_part[:40].strip("-")
        return f"{ascii_part}-{digest}"
    return f"artist-{digest}"


def extract_song_artists(song: dict) -> list[str]:
    artists = [cat for cat in song.get("categories", []) if cat not in GENRE_CATEGORIES]
    if artists:
        return artists

    title = song.get("title", "")
    if title in SUFFIX_ARTIST_TITLES:
        return [SUFFIX_ARTIST_TITLES[title]]

    under = title.split("_")
    if len(under) == 2:
        candidate = under[0].strip()
        if 2 <= len(candidate) <= 28 and not re.search(r"theme song", candidate, re.I):
            return [candidate]

    dash = title.split(" - ")
    if len(dash) == 2:
        candidate = dash[0].strip()
        if 2 <= len(candidate) <= 28:
            return [candidate]

    return []


def parse_bin_gz(input_path: Path) -> tuple[str, list[str], list[dict]]:
    compressed = input_path.read_bytes()
    source_sha256 = hashlib.sha256(compressed).hexdigest()
    data = gzip.decompress(compressed)

    pos = 0

    def read_u8() -> int:
        nonlocal pos
        v = data[pos]
        pos += 1
        return v

    def read_u16() -> int:
        nonlocal pos
        v = struct.unpack_from(">H", data, pos)[0]
        pos += 2
        return v

    def read_u32() -> int:
        nonlocal pos
        v = struct.unpack_from(">I", data, pos)[0]
        pos += 4
        return v

    def read_str8() -> str:
        nonlocal pos
        n = read_u8()
        s = data[pos : pos + n].decode("utf-8")
        pos += n
        return s

    cat_count = read_u8()
    categories = [read_str8() for _ in range(cat_count)]

    song_count = read_u16()
    songs: list[dict] = []
    seen_ids: set[str] = set()

    for idx in range(song_count):
        title = read_str8()
        song_id = make_song_id(title)
        if song_id in seen_ids:
            song_id = f"{song_id}-{idx}"
        seen_ids.add(song_id)

        sc_count = read_u8()
        song_categories = [categories[read_u8()] for _ in range(sc_count)]

        ver_count = read_u8()
        versions: list[dict] = []
        for _ in range(ver_count):
            ver_name = read_str8()
            format_flag = read_u8()
            data_len = read_u32()
            payload = data[pos : pos + data_len]
            pos += data_len

            notes: list[list[int]] = []
            p = 0
            tick = 0
            max_end = 0
            while p < data_len:
                delta_ticks, p = read_varint(payload, p)
                pitch = payload[p]
                velocity = payload[p + 1]
                p += 2
                duration_ticks, p = read_varint(payload, p)
                tick += delta_ticks
                max_end = max(max_end, tick + duration_ticks)
                notes.append([tick, pitch, velocity, duration_ticks])

            versions.append(
                {
                    "name": ver_name,
                    "formatFlag": format_flag,
                    "noteCount": len(notes),
                    "durationTicks": max_end,
                    "durationMs": max_end * TICK_MS,
                    "notes": notes,
                }
            )

        songs.append(
            {
                "id": song_id,
                "index": idx,
                "title": title,
                "categories": song_categories,
                "versions": versions,
            }
        )

    if pos != len(data):
        raise ValueError(f"Trailing unread bytes: parsed {pos} of {len(data)}")

    return source_sha256, categories, songs


def write_json(path: Path, obj: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    path.write_text(text, encoding="utf-8")


SITE_HTML = """<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Java Music Static JSON API</title>
  <style>
    :root { color-scheme: dark light; font-family: system-ui, -apple-system, sans-serif; }
    body { max-width: 900px; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; }
    code, pre { background: rgba(127,127,127,0.14); border-radius: 6px; padding: 0.15rem 0.4rem; }
    pre { padding: 1rem; overflow-x: auto; }
    .row { display: flex; gap: 0.5rem; flex-wrap: wrap; margin: 1rem 0; }
    input, select, button { padding: 0.5rem 0.75rem; font-size: 1rem; }
    ul { padding-left: 1.25rem; }
    .meta { opacity: 0.8; font-size: 0.9rem; }
  </style>
</head>
<body>
  <h1>Java Music Static JSON API</h1>
  <p id="status" class="meta">正在載入 API Manifest...</p>
  <h2>端點列表</h2>
  <ul>
    <li><a href="./api/v1/manifest.json"><code>./api/v1/manifest.json</code></a> — 版本與統計資訊</li>
    <li><a href="./api/v1/index.json"><code>./api/v1/index.json</code></a> — 全部曲目與分類目錄（無音符資料）</li>
    <li><a href="./api/v1/categories.json"><code>./api/v1/categories.json</code></a> — 依分類整理之曲目列表</li>
    <li><a href="./api/v1/artists.json"><code>./api/v1/artists.json</code></a> — 依歌手整理之曲目列表</li>
    <li><code>./api/v1/songs/{id}.json</code> — 單首曲目完整版本與音符序列</li>
  </ul>
  <h2>快速查詢測試（使用 <code>./sdk/music-api.js</code>）</h2>
  <div class="row">
    <input id="q" type="search" placeholder="輸入歌名關鍵字（例如：晴天、Faded）" />
    <select id="cat"><option value="">全部分類</option></select>
    <button id="btnSearch">查詢</button>
  </div>
  <div id="results"></div>
  <script type="module">
    import { createMusicClient } from "./sdk/music-api.js";

    const client = createMusicClient({ baseUrls: ["."], mode: "json" });
    const statusEl = document.getElementById("status");
    const catEl = document.getElementById("cat");
    const qEl = document.getElementById("q");
    const resultsEl = document.getElementById("results");

    try {
      const manifest = await client.getManifest();
      statusEl.textContent =
        `API v${manifest.apiVersion} · ${manifest.counts.categories} 分類 · ` +
        `${manifest.counts.songs} 曲目 · ${manifest.counts.versions} 版本 · ` +
        `${manifest.counts.notes.toLocaleString()} 音符`;

      const cats = await client.getCategories();
      for (const c of cats) {
        const opt = document.createElement("option");
        opt.value = c.name;
        opt.textContent = `${c.name} (${c.songCount})`;
        catEl.appendChild(opt);
      }

      async function render() {
        const list = await client.searchSongs(qEl.value, {
          category: catEl.value || undefined,
          limit: 20,
        });
        resultsEl.innerHTML = "";
        const ul = document.createElement("ul");
        for (const s of list) {
          const li = document.createElement("li");
          const a = document.createElement("a");
          a.href = `./${s.path}`;
          a.textContent = s.title;
          li.appendChild(a);
          li.append(` — [${s.categories.join(", ")}] (${s.versions.length} 版本)`);
          ul.appendChild(li);
        }
        resultsEl.appendChild(ul);
      }

      document.getElementById("btnSearch").addEventListener("click", render);
      qEl.addEventListener("keydown", (e) => { if (e.key === "Enter") render(); });
      catEl.addEventListener("change", render);
      await render();
    } catch (err) {
      statusEl.textContent = `載入失敗: ${err.message}`;
    }
  </script>
</body>
</html>
"""


def build(input_path: Path, out_dir: Path, with_site: bool = False) -> dict:
    source_sha256, categories, songs = parse_bin_gz(input_path)

    api_dir = out_dir / "api" / "v1"
    songs_dir = api_dir / "songs"
    if api_dir.exists():
        shutil.rmtree(api_dir)
    songs_dir.mkdir(parents=True, exist_ok=True)

    total_versions = sum(len(s["versions"]) for s in songs)
    total_notes = sum(v["noteCount"] for s in songs for v in s["versions"])

    index_songs = []
    cat_map: dict[str, list[dict]] = {c: [] for c in categories}
    artist_map: dict[str, list[dict]] = {}
    other_artist_songs: list[dict] = []

    for song in songs:
        song_path = f"api/v1/songs/{song['id']}.json"

        write_json(
            songs_dir / f"{song['id']}.json",
            {
                "apiVersion": API_VERSION,
                "id": song["id"],
                "index": song["index"],
                "title": song["title"],
                "categories": song["categories"],
                "tickMs": TICK_MS,
                "noteSchema": ["tick", "pitch", "velocity", "durationTicks"],
                "versions": song["versions"],
            },
        )

        ver_meta = [
            {
                "name": v["name"],
                "formatFlag": v["formatFlag"],
                "noteCount": v["noteCount"],
                "durationTicks": v["durationTicks"],
                "durationMs": v["durationMs"],
            }
            for v in song["versions"]
        ]

        index_songs.append(
            {
                "id": song["id"],
                "index": song["index"],
                "title": song["title"],
                "categories": song["categories"],
                "path": song_path,
                "versions": ver_meta,
            }
        )

        song_summary = {
            "id": song["id"],
            "index": song["index"],
            "title": song["title"],
            "path": song_path,
            "versionCount": len(song["versions"]),
        }

        for cat_name in song["categories"]:
            cat_map.setdefault(cat_name, []).append(song_summary)

        song_artists = extract_song_artists(song)
        artist_song_entry = {
            "id": song["id"],
            "index": song["index"],
            "title": song["title"],
            "categories": song["categories"],
            "path": song_path,
            "versionCount": len(song["versions"]),
        }
        if not song_artists:
            other_artist_songs.append(artist_song_entry)
        else:
            for artist_name in song_artists:
                artist_map.setdefault(artist_name, []).append(artist_song_entry)

    sorted_artists = sorted(artist_map.items(), key=lambda kv: (-len(kv[1]), kv[0].casefold(), kv[0]))
    named_artist_count = len(sorted_artists)
    artists_list = [
        {
            "index": i,
            "id": make_artist_id(name),
            "name": name,
            "isOther": False,
            "songCount": len(song_items),
            "songs": song_items,
        }
        for i, (name, song_items) in enumerate(sorted_artists)
    ]
    if other_artist_songs:
        artists_list.append(
            {
                "index": len(artists_list),
                "id": "other",
                "name": OTHER_ARTIST_LABEL,
                "isOther": True,
                "songCount": len(other_artist_songs),
                "songs": other_artist_songs,
            }
        )

    manifest = {
        "apiVersion": API_VERSION,
        "generatedAt": dt_mod.datetime.now(dt_mod.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sourceFile": input_path.name,
        "sourceSha256": source_sha256,
        "tickMs": TICK_MS,
        "tps": TPS,
        "counts": {
            "categories": len(categories),
            "songs": len(songs),
            "versions": total_versions,
            "notes": total_notes,
            "artists": named_artist_count,
        },
        "endpoints": {
            "manifest": "api/v1/manifest.json",
            "index": "api/v1/index.json",
            "categories": "api/v1/categories.json",
            "artists": "api/v1/artists.json",
            "songTemplate": "api/v1/songs/{id}.json",
        },
    }

    write_json(api_dir / "manifest.json", manifest)
    write_json(
        api_dir / "index.json",
        {
            "apiVersion": API_VERSION,
            "sourceSha256": source_sha256,
            "tickMs": TICK_MS,
            "noteSchema": ["tick", "pitch", "velocity", "durationTicks"],
            "categories": categories,
            "songs": index_songs,
        },
    )
    write_json(
        api_dir / "categories.json",
        {
            "apiVersion": API_VERSION,
            "sourceSha256": source_sha256,
            "categories": [
                {
                    "index": i,
                    "name": name,
                    "songCount": len(cat_map.get(name, [])),
                    "songs": cat_map.get(name, []),
                }
                for i, name in enumerate(categories)
            ],
        },
    )
    write_json(
        api_dir / "artists.json",
        {
            "apiVersion": API_VERSION,
            "sourceSha256": source_sha256,
            "artistCount": named_artist_count,
            "artists": artists_list,
        },
    )

    if with_site:
        repo_root = input_path.resolve().parent
        sdk_src = repo_root / "sdk"
        sdk_dst = out_dir / "sdk"
        if sdk_src.exists():
            if sdk_dst.exists():
                shutil.rmtree(sdk_dst)
            shutil.copytree(sdk_src, sdk_dst)
        shutil.copy2(input_path, out_dir / input_path.name)
        (out_dir / ".nojekyll").write_text("", encoding="utf-8")

        demo_dir = repo_root / "demo"
        demo_html = demo_dir / "index.html"
        if demo_html.exists():
            html = demo_html.read_text(encoding="utf-8").replace("../sdk/", "./sdk/")
            (out_dir / "index.html").write_text(html, encoding="utf-8")
        else:
            (out_dir / "index.html").write_text(SITE_HTML, encoding="utf-8")

        demo_css = demo_dir / "styles.css"
        if demo_css.exists():
            shutil.copy2(demo_css, out_dir / "styles.css")

        demo_js = demo_dir / "app.js"
        if demo_js.exists():
            js = demo_js.read_text(encoding="utf-8").replace("../sdk/", "./sdk/")
            (out_dir / "app.js").write_text(js, encoding="utf-8")

        for pwa_file in ("manifest.webmanifest", "keepalive.mp3"):
            src_file = demo_dir / pwa_file
            if src_file.exists():
                shutil.copy2(src_file, out_dir / pwa_file)

        icons_src = demo_dir / "icons"
        icons_dst = out_dir / "icons"
        if icons_src.exists():
            if icons_dst.exists():
                shutil.rmtree(icons_dst)
            shutil.copytree(icons_src, icons_dst)

        sw_src = demo_dir / "sw.js"
        if sw_src.exists():
            hasher = hashlib.sha256()
            shell_files = [
                out_dir / "index.html",
                out_dir / "styles.css",
                out_dir / "app.js",
                out_dir / "manifest.webmanifest",
                out_dir / "keepalive.mp3",
            ]
            if sdk_dst.exists():
                shell_files.extend(sorted(p for p in sdk_dst.rglob("*.js") if p.is_file()))
            if icons_dst.exists():
                shell_files.extend(sorted(p for p in icons_dst.rglob("*") if p.is_file()))
            for shell_file in shell_files:
                if shell_file.exists():
                    hasher.update(shell_file.relative_to(out_dir).as_posix().encode("utf-8"))
                    hasher.update(b"\0")
                    hasher.update(shell_file.read_bytes())
                    hasher.update(b"\0")
            cache_version = hasher.hexdigest()[:12]
            sw_text = sw_src.read_text(encoding="utf-8")
            sw_text = re.sub(
                r'const\s+APP_CACHE\s*=\s*"[^"]+";',
                f'const APP_CACHE = "java-music-app-{cache_version}";',
                sw_text,
                count=1,
            )
            (out_dir / "sw.js").write_text(sw_text, encoding="utf-8")

    return manifest


def update_docs(input_path: Path, out_dir: Path, manifest: dict) -> list[str]:
    repo_root = input_path.resolve().parent
    gz_size_mb = input_path.stat().st_size / (1024 * 1024)
    raw_size_mb = len(gzip.decompress(input_path.read_bytes())) / (1024 * 1024)
    index_path = out_dir / "api" / "v1" / "index.json"
    index_kb = max(1, round(index_path.stat().st_size / 1024)) if index_path.exists() else 0

    counts = manifest["counts"]
    c_cats = counts["categories"]
    c_songs = counts["songs"]
    c_vers = counts["versions"]
    c_notes = counts["notes"]
    sha = manifest["sourceSha256"]
    gen_at = manifest["generatedAt"]

    updated_files: list[str] = []

    readme_path = repo_root / "README.md"
    if readme_path.exists():
        text = readme_path.read_text(encoding="utf-8")
        new_text = text
        new_text = re.sub(r"(- \*\*分類數\*\*：)\d+( 個)", rf"\g<1>{c_cats}\g<2>", new_text)
        new_text = re.sub(r"(- \*\*曲目數\*\*：)\d+( 首)", rf"\g<1>{c_songs}\g<2>", new_text)
        new_text = re.sub(r"(- \*\*編曲版本數\*\*：)\d+( 個)", rf"\g<1>{c_vers}\g<2>", new_text)
        new_text = re.sub(r"(- \*\*總音符數\*\*：)[\d,]+( 個)", rf"\g<1>{c_notes:,}\g<2>", new_text)
        new_text = re.sub(
            r"(- \*\*原始二進位大小\*\*：壓縮後約 )[\d.]+( MB（GZIP 解壓後約 )[\d.]+( MB）)",
            rf"\g<1>{gz_size_mb:.2f}\g<2>{raw_size_mb:.2f}\g<3>",
            new_text,
        )
        if index_kb > 0:
            new_text = re.sub(
                r"(全部分類與 )\d+( 首歌之中繼資料（約 )\d+( KB，不含音符）)",
                rf"\g<1>{c_songs}\g<2>{index_kb}\g<3>",
                new_text,
            )
        new_text = re.sub(
            r"(避免重複下載 )[\d.]+( MB 檔案。)",
            rf"\g<1>{gz_size_mb:.2f}\g<2>",
            new_text,
        )
        if new_text != text:
            readme_path.write_text(new_text, encoding="utf-8")
            updated_files.append("README.md")

    api_md_path = repo_root / "api.md"
    if api_md_path.exists():
        text = api_md_path.read_text(encoding="utf-8")
        new_text = text
        new_text = re.sub(r'("?generatedAt"?:\s*")[^"]+(")', rf"\g<1>{gen_at}\g<2>", new_text)
        new_text = re.sub(
            r'("?(?:sourceSha256|previousSha|latestSha)"?:\s*")[0-9a-f]{64}(")',
            rf"\g<1>{sha}\g<2>",
            new_text,
        )
        new_text = re.sub(
            r'("categories":\s*)\d+(,\s*\n\s*"songs":\s*)\d+(,\s*\n\s*"versions":\s*)\d+(,\s*\n\s*"notes":\s*)\d+',
            rf"\g<1>{c_cats}\g<2>{c_songs}\g<3>{c_vers}\g<4>{c_notes}",
            new_text,
        )
        new_text = re.sub(
            r"(categories:\s*)\d+(,\s*\n\s*songs:\s*)\d+(,\s*\n\s*versions:\s*)\d+(,\s*\n\s*notes:\s*)\d+",
            rf"\g<1>{c_cats}\g<2>{c_songs}\g<3>{c_vers}\g<4>{c_notes}",
            new_text,
        )
        new_text = re.sub(
            r"(counts:\s*\{\s*categories:\s*)\d+(,\s*songs:\s*)\d+(,\s*versions:\s*)\d+(,\s*notes:\s*)\d+(\s*\})",
            rf"\g<1>{c_cats}\g<2>{c_songs}\g<3>{c_vers}\g<4>{c_notes}\g<5>",
            new_text,
        )
        if index_kb > 0:
            new_text = re.sub(
                r"(一次取得所有分類與 )\d+( 首曲目的中繼資料（含 `id`、分類、編曲版本與時長，\*\*不含音符陣列\*\*，約 )\d+( KB）。)",
                rf"\g<1>{c_songs}\g<2>{index_kb}\g<3>",
                new_text,
            )
        new_text = re.sub(
            r"(取得全部分類名稱與 )\d+( 首曲目中繼資料（不含音符）。)",
            rf"\g<1>{c_songs}\g<2>",
            new_text,
        )
        new_text = re.sub(
            r"(一次下載完整壓縮二進位檔（約 )[\d.]+( MB）)",
            rf"\g<1>{gz_size_mb:.2f}\g<2>",
            new_text,
        )
        if new_text != text:
            api_md_path.write_text(new_text, encoding="utf-8")
            updated_files.append("api.md")

    return updated_files


def main() -> None:
    parser = argparse.ArgumentParser(description="Build static JSON API from songs_java.bin.gz")
    parser.add_argument("--input", default="songs_java.bin.gz", help="Path to songs_java.bin.gz")
    parser.add_argument("--out", default="dist", help="Output directory")
    parser.add_argument("--with-site", action="store_true", help="Include SDK, .nojekyll, and index.html")
    parser.add_argument("--update-docs", action="store_true", help="Sync stats in README.md and api.md")
    args = parser.parse_args()

    input_path = Path(args.input)
    out_dir = Path(args.out)
    manifest = build(input_path, out_dir, with_site=args.with_site)
    if args.update_docs:
        update_docs(input_path, out_dir, manifest)
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

