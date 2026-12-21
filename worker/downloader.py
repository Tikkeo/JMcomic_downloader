#!/usr/bin/env python3
"""JMComic 顺序下载 worker。

由 Electron 主进程以子进程方式启动：
    python worker/downloader.py --request <request.json>

stdout 每行输出一个 JSON 事件（UTF-8），供主进程转发给界面；
stderr 保留原始报错堆栈，便于排查问题。
运行过程中向 stdin 写入一行 "cancel" 可以优雅地停止当前任务。
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import re
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
VENDOR_DIR = Path(os.environ.get("JMC_VENDOR_DIR") or (ROOT_DIR / "vendor")).resolve()


class Emitter:
    """线程安全的 JSON 行事件输出器。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace", newline="\n")
            except Exception:
                pass

    def emit(self, event_type: str, **payload: Any) -> None:
        record: dict[str, Any] = {"type": event_type, "ts": round(time.time(), 3)}
        record.update(payload)
        line = json.dumps(record, ensure_ascii=False, default=str)
        with self._lock:
            try:
                sys.stdout.write(line + "\n")
                sys.stdout.flush()
            except (BrokenPipeError, OSError):
                # 主进程已经退出时不再关心事件是否送达。
                pass


OUT = Emitter()


def log(level: str, message: str) -> None:
    OUT.emit("log", level=level, message=str(message))


def collapse_text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


FRIENDLY_ERRORS = {
    "MissingAlbumPhotoException": "番号不存在或已失效",
    "RequestRetryAllFailException": "网络请求失败，请检查网络连接、代理设置或稍后重试",
    "PartialDownloadFailedException": "部分章节或图片下载失败，再次下载时会自动续传补全",
    "AuthExpiredException": "登录状态已失效，请重新登录",
    "ResponseUnexpectedException": "站点返回了异常响应，可能需要更换网络或更新 jmcomic",
    "JsonResolveFailException": "站点返回的数据无法解析，可能需要更换网络或更新 jmcomic",
    "RegularNotMatchException": "页面结构与预期不符，可能需要更换网络或更新 jmcomic",
    "DownloadCancelledException": "下载已取消",
}


def humanize_error(exc: BaseException) -> str:
    friendly = FRIENDLY_ERRORS.get(type(exc).__name__)
    raw = collapse_text(exc)
    if friendly:
        # 这些异常的原始文本往往带很长的细节，界面只展示友好提示。
        return friendly
    if raw:
        return raw if len(raw) <= 600 else raw[:597] + "..."
    return type(exc).__name__


def normalize_author(author: Any) -> str:
    if author is None:
        return ""
    if isinstance(author, (list, tuple, set)):
        values = [str(item).strip() for item in author if item is not None]
        values = [item for item in values if item and item.upper() not in ("N/A", "NONE", "NULL")]
        return ", ".join(values)
    text = str(author).strip()
    return "" if text.upper() in ("N/A", "NONE", "NULL") else text


def positive_int(value: Any, default: int, minimum: int, maximum: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(minimum, min(maximum, number))


def load_jmcomic():
    # 固定工作目录为项目/资源根目录，后续相对路径（包括 CA 证书路径）都以这里为基准。
    try:
        os.chdir(ROOT_DIR)
    except OSError:
        pass

    if str(VENDOR_DIR) not in sys.path:
        sys.path.insert(0, str(VENDOR_DIR))

    # curl_cffi -> libcurl -> OpenSSL 在 Windows 上打不开含中文/非 ASCII 字符的 CA 证书路径。
    # 若 certifi 证书落在非 ASCII 目录，改用相对工作目录的纯 ASCII 路径（vendor 位置不变）。
    if not (os.environ.get("CURL_CA_BUNDLE") or os.environ.get("SSL_CERT_FILE")):
        try:
            import certifi

            ca_path = certifi.where()
            if ca_path and not ca_path.isascii():
                relative = os.path.relpath(ca_path, os.getcwd())
                # curl / OpenSSL 在 Windows 上对反斜杠相对路径支持不佳，统一成正斜杠。
                relative = relative.replace(os.sep, "/")
                if relative.isascii() and os.path.exists(relative):
                    os.environ["CURL_CA_BUNDLE"] = relative
                    os.environ["SSL_CERT_FILE"] = relative
        except Exception:
            # 证书定位失败时保持 curl_cffi 的默认行为，由后续请求给出明确报错。
            pass

    import jmcomic  # noqa: F401  (导入成功即说明依赖可用)
    return jmcomic


def build_option(jmcomic, output_dir: Path, options: dict[str, Any]):
    suffix_map = {
        "original": None,
        "jpg": ".jpg",
        "jpeg": ".jpg",
        "png": ".png",
        "webp": ".webp",
    }
    image_format = str(options.get("format") or "original").strip().lower()
    if image_format not in suffix_map:
        raise ValueError(f"不支持的图片格式：{image_format}")

    image_threads = positive_int(options.get("imageThreads"), 12, 1, 32)
    photo_threads = positive_int(options.get("photoThreads"), 1, 1, 8)
    retries = positive_int(options.get("retries"), 5, 0, 20)
    proxy = str(options.get("proxy") or "").strip()

    client_conf: dict[str, Any] = {
        "retry_times": retries,
        "postman": {
            "type": "curl_cffi",
            "meta_data": {
                "impersonate": "chrome",
            },
        },
    }
    if proxy:
        if not re.match(r"^https?://[^\s/]+", proxy, re.IGNORECASE):
            raise ValueError("代理地址需要以 http:// 或 https:// 开头，例如 http://127.0.0.1:7890")
        # 与 jmcomic 的 ProxyBuilder 保持一致：http / https 请求都走同一个代理。
        client_conf["postman"]["meta_data"]["proxies"] = {"http": proxy, "https": proxy}

    option_dict: dict[str, Any] = {
        "log": False,
        "dir_rule": {
            "rule": "Bd / Pname",
            "base_dir": str(output_dir),
        },
        "download": {
            "cache": True,
            "image": {
                "decode": True,
                "suffix": suffix_map[image_format],
            },
            "threading": {
                "image": image_threads,
                "photo": photo_threads,
            },
        },
        "client": client_conf,
    }
    return jmcomic.JmOption.construct(option_dict)


class DownloadContext:
    """一次番号下载的进度状态；回调可能来自多个下载线程，全部加锁更新。"""

    def __init__(self, index: int, item: dict[str, str], emitter: Emitter) -> None:
        self.index = index
        self.key = item["key"]
        self.id = item["id"]
        self.item_type = item["itemType"]
        self.emitter = emitter
        self.lock = threading.Lock()
        self.title = ""
        self.author = ""
        self.chapter_name = ""
        self.chapter_index = 0
        self.total_chapters = 0
        self.chapters_done = 0
        self.total_pages = 0
        self.pages_done = 0
        self.failed_images = 0
        self.save_dir = ""
        self.meta_emitted = False
        self._last_progress_at = 0.0
        self._closed = False

    # ---------- 内部工具 ----------

    def _percent(self) -> float:
        if self.total_pages <= 0:
            return 0.0
        return round(min(100.0, self.pages_done * 100.0 / self.total_pages), 1)

    def _emit_meta_locked(self) -> None:
        if self.meta_emitted or self._closed:
            return
        self.meta_emitted = True
        self.emitter.emit(
            "item_meta",
            index=self.index,
            key=self.key,
            title=self.title,
            author=self.author,
            chapters=self.total_chapters,
            pages=self.total_pages,
            outputDir=self.save_dir,
        )

    def _emit_progress_locked(self, force: bool = False) -> None:
        if self._closed:
            return
        now = time.monotonic()
        if not force and now - self._last_progress_at < 0.08:
            return
        self._last_progress_at = now
        self.emitter.emit(
            "progress",
            index=self.index,
            key=self.key,
            pagesDone=self.pages_done,
            pagesTotal=self.total_pages,
            chaptersDone=self.chapters_done,
            chaptersTotal=self.total_chapters,
            chapterIndex=self.chapter_index,
            chapterName=self.chapter_name,
            percent=self._percent(),
        )

    # ---------- 下载器回调 ----------

    def on_album(self, album: Any) -> None:
        with self.lock:
            self.title = collapse_text(getattr(album, "name", "")) or self.title
            self.author = normalize_author(getattr(album, "author", ""))
            self.total_chapters = len(album)
            pages = getattr(album, "page_count", 0) or 0
            if not pages:
                try:
                    pages = sum(len(photo) for photo in album)
                except Exception:
                    pages = 0
            self.total_pages = int(pages)
            self.save_dir = str(getattr(album, "save_path", "") or "")
            self._emit_meta_locked()
            self._emit_progress_locked(force=True)

    def on_photo(self, photo: Any) -> None:
        album = getattr(photo, "from_album", None)
        with self.lock:
            if not self.meta_emitted:
                # 单章下载不会触发 before_album，这里补齐元信息。
                name = collapse_text(getattr(album, "name", "") if album is not None else "")
                photo_name = collapse_text(getattr(photo, "name", ""))
                self.title = name or photo_name or self.title
                self.author = normalize_author(getattr(album, "author", "") if album is not None else "")
                self.total_chapters = 1
                self.total_pages = len(photo)
                self.save_dir = str(getattr(photo, "save_path", "") or "")
                self._emit_meta_locked()
            self.chapter_name = collapse_text(getattr(photo, "name", ""))
            # 单章下载时 total_chapters 为 1，章节序号统一显示为 1（photo.index 是它在原本子里的位置）。
            self.chapter_index = 1 if self.total_chapters <= 1 else int(getattr(photo, "index", 0) or 0)
            total_chapters = self.total_chapters
            self._emit_progress_locked(force=True)
            self.emitter.emit(
                "chapter_start",
                index=self.index,
                key=self.key,
                chapterIndex=self.chapter_index,
                chapters=total_chapters,
                name=self.chapter_name,
                pages=len(photo),
            )

    def on_photo_done(self, photo: Any) -> None:
        with self.lock:
            self.chapters_done = min(self.total_chapters, self.chapters_done + 1) if self.total_chapters else self.chapters_done
            self._emit_progress_locked(force=True)

    def on_image(self, image: Any) -> None:
        with self.lock:
            self.pages_done += 1
            hit_total = self.total_pages > 0 and self.pages_done >= self.total_pages
            self._emit_progress_locked(force=hit_total)

    def on_image_failed(self, image: Any, error: BaseException) -> None:
        with self.lock:
            self.failed_images += 1
            page = getattr(image, "index", "?")
            chapter = collapse_text(getattr(getattr(image, "from_photo", None), "name", ""))
            self.emitter.emit(
                "log",
                level="warn",
                message=f"[{self.key}] 第 {page} 页下载失败{f'（{chapter}）' if chapter else ''}：{humanize_error(error)}",
            )

    def emit_progress_now(self) -> None:
        with self.lock:
            self._emit_progress_locked(force=True)

    def close(self) -> None:
        with self.lock:
            self._closed = True


def make_downloader_class(jmcomic):
    """把界面进度回调挂到 jmcomic 的下载器上（回调在线程池中执行）。"""

    class ProgressDownloader(jmcomic.JmDownloader):
        ctx: DownloadContext | None = None

        def before_album(self, album):
            super().before_album(album)
            if self.ctx is not None:
                self.ctx.on_album(album)

        def before_photo(self, photo):
            super().before_photo(photo)
            if self.ctx is not None:
                self.ctx.on_photo(photo)

        def after_photo(self, photo):
            super().after_photo(photo)
            if self.ctx is not None:
                self.ctx.on_photo_done(photo)

        def after_image(self, image, img_save_path):
            super().after_image(image, img_save_path)
            if self.ctx is not None:
                self.ctx.on_image(image)

        def on_image_failed(self, image, error):
            super().on_image_failed(image, error)
            if self.ctx is not None:
                self.ctx.on_image_failed(image, error)

    return ProgressDownloader


def normalize_items(raw_items: Any) -> list[dict[str, str]]:
    if not isinstance(raw_items, list) or not raw_items:
        raise ValueError("番号列表为空")
    if len(raw_items) > 1000:
        raise ValueError("单次最多提交 1000 个番号，请分批下载")

    items: list[dict[str, str]] = []
    seen: set[str] = set()
    for raw in raw_items:
        if not isinstance(raw, dict):
            raise ValueError("番号列表格式不正确")
        id_value = str(raw.get("id", "")).strip()
        item_type = str(raw.get("type", "album")).strip().lower()
        if not re.fullmatch(r"\d{1,20}", id_value):
            raise ValueError(f"无效番号：{id_value or '(空)'}")
        if item_type not in ("album", "photo"):
            raise ValueError(f"无效类型：{item_type}")
        normalized_id = id_value.lstrip("0") or "0"
        key = f"{item_type}:{normalized_id}"
        if key in seen:
            continue
        seen.add(key)
        items.append({"key": key, "id": normalized_id, "itemType": item_type})
    if not items:
        raise ValueError("番号列表为空")
    return items


def run_batch(request: dict[str, Any]) -> None:
    job_started = time.monotonic()

    jmcomic = load_jmcomic()
    items = normalize_items(request.get("items"))

    output_value = str(request.get("outputDir") or "").strip()
    if not output_value:
        raise ValueError("未设置保存目录")
    output_dir = Path(output_value).expanduser().resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    options = request.get("options") if isinstance(request.get("options"), dict) else {}
    option = build_option(jmcomic, output_dir, options)
    downloader_class = make_downloader_class(jmcomic)

    OUT.emit(
        "batch_start",
        total=len(items),
        outputDir=str(output_dir),
        pythonVersion=platform.python_version(),
        jmcomicVersion=str(getattr(jmcomic, "__version__", "")),
    )

    control_holder: dict[str, Any] = {"control": None}
    cancel_event = threading.Event()

    def stdin_reader() -> None:
        try:
            for raw in sys.stdin:
                command = raw.strip().lower()
                if command.startswith("cancel") or command.startswith("stop"):
                    cancel_event.set()
                    control = control_holder.get("control")
                    if control is not None:
                        control.cancel("用户已取消")
        except Exception:
            pass

    threading.Thread(target=stdin_reader, name="jm-cancel-listener", daemon=True).start()

    completed = 0
    failed = 0
    cancelled = False
    total = len(items)

    for index, item in enumerate(items, start=1):
        if cancel_event.is_set():
            cancelled = True
            break

        control = jmcomic.DownloadControl()
        control_holder["control"] = control
        ctx = DownloadContext(index, item, OUT)
        downloader_class.ctx = ctx
        started = time.monotonic()

        OUT.emit(
            "item_start",
            index=index,
            key=item["key"],
            id=item["id"],
            itemType=item["itemType"],
            title="",
        )

        try:
            if item["itemType"] == "photo":
                jmcomic.download_photo(item["id"], option, downloader=downloader_class, control=control)
            else:
                jmcomic.download_album(item["id"], option, downloader=downloader_class, control=control)
        except jmcomic.DownloadCancelledException:
            ctx.close()
            OUT.emit(
                "item_cancelled",
                index=index,
                key=item["key"],
                id=item["id"],
                title=ctx.title,
                pagesDone=ctx.pages_done,
                pagesTotal=ctx.total_pages,
                outputDir=ctx.save_dir,
                duration=round(time.monotonic() - started, 2),
            )
            cancelled = True
            break
        except BaseException as exc:  # noqa: BLE001 - 单个番号失败不应终止整批任务
            if control.is_cancelled or cancel_event.is_set():
                ctx.close()
                OUT.emit(
                    "item_cancelled",
                    index=index,
                    key=item["key"],
                    id=item["id"],
                    title=ctx.title,
                    pagesDone=ctx.pages_done,
                    pagesTotal=ctx.total_pages,
                    outputDir=ctx.save_dir,
                    duration=round(time.monotonic() - started, 2),
                )
                cancelled = True
                break

            friendly = humanize_error(exc)
            traceback.print_exc(file=sys.stderr)
            ctx.close()
            failed += 1
            OUT.emit(
                "item_error",
                index=index,
                key=item["key"],
                id=item["id"],
                title=ctx.title,
                error=friendly,
                errorType=type(exc).__name__,
                pagesDone=ctx.pages_done,
                pagesTotal=ctx.total_pages,
                chaptersDone=ctx.chapters_done,
                chaptersTotal=ctx.total_chapters,
                outputDir=ctx.save_dir,
                duration=round(time.monotonic() - started, 2),
            )
            log("error", f"[{item['key']}] 下载失败：{friendly}")
        else:
            ctx.close()
            completed += 1
            OUT.emit(
                "item_done",
                index=index,
                key=item["key"],
                id=item["id"],
                itemType=item["itemType"],
                title=ctx.title,
                author=ctx.author,
                pagesDone=ctx.pages_done,
                pagesTotal=ctx.total_pages,
                chaptersDone=ctx.chapters_done,
                chaptersTotal=ctx.total_chapters,
                outputDir=ctx.save_dir,
                duration=round(time.monotonic() - started, 2),
                failedImages=ctx.failed_images,
            )

        if cancel_event.is_set() or control.is_cancelled:
            cancelled = True
            break

    OUT.emit(
        "batch_done",
        total=total,
        completed=completed,
        failed=failed,
        cancelled=cancelled,
        pending=max(0, total - completed - failed),
        duration=round(time.monotonic() - job_started, 2),
    )


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="JMComic sequential download worker")
    parser.add_argument("--request", required=True, help="path to the JSON request file")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    try:
        args = parse_args(argv)
        request_path = Path(args.request)
        with request_path.open("r", encoding="utf-8-sig") as handle:
            request = json.load(handle)
        if not isinstance(request, dict):
            raise ValueError("请求文件格式不正确")
        run_batch(request)
        return 0
    except SystemExit as exc:
        return int(exc.code or 0)
    except BaseException as exc:  # noqa: BLE001
        traceback.print_exc(file=sys.stderr)
        message = humanize_error(exc)
        if isinstance(exc, ImportError) and "jmcomic" in str(exc).lower():
            message = "无法加载 jmcomic，请确认项目 vendor 目录完整，或重新执行 Python 依赖安装"
        OUT.emit("fatal", message=message, errorType=type(exc).__name__)
        return 2


if __name__ == "__main__":
    sys.exit(main())
