"""测试用的假 jmcomic 包，只实现 worker 用到的接口，不访问网络。

行为约定：
- 番号以 404 结尾：抛出 MissingAlbumPhotoException
- 番号以 500 结尾：抛出 RuntimeError
- 番号以 999 结尾：3 页中第 2 页失败，抛出 PartialDownloadFailedException
- 其余：本子 2 章 × 3 页；单章 3 页
"""
from __future__ import annotations

import os
import time

__version__ = "0.0.0-fake"


class JmcomicException(Exception):
    pass


class DownloadCancelledException(JmcomicException):
    pass


class MissingAlbumPhotoException(JmcomicException):
    pass


class PartialDownloadFailedException(JmcomicException):
    pass


class DownloadControl:
    def __init__(self):
        self.is_cancelled = False
        self.reason = None

    def cancel(self, reason="download cancelled"):
        if self.is_cancelled:
            return False
        self.is_cancelled = True
        self.reason = reason
        return True


_current_control = None
_current_downloader = None
_current_option = None


def _check_cancelled():
    if _current_control is not None and _current_control.is_cancelled:
        raise DownloadCancelledException(_current_control.reason or "download cancelled")


class JmOption:
    last_option = None

    @classmethod
    def construct(cls, data, cover_default=True):
        obj = cls()
        obj.data = data
        JmOption.last_option = data
        return obj


class Photo:
    def __init__(self, photo_id, name, index, album, pages):
        self.id = str(photo_id)
        self.name = name
        self.index = index
        self.from_album = album
        self.save_path = f"{album.save_path}/{name}"
        self._pages = pages

    def __len__(self):
        return self._pages


class Album:
    def __init__(self, album_id, name, author, chapters, save_path):
        self.id = str(album_id)
        self.name = name
        self.author = author
        self._chapters = chapters
        self.save_path = save_path
        self.page_count = sum(len(chapter) for chapter in chapters)

    def __len__(self):
        return len(self._chapters)

    def __iter__(self):
        return iter(self._chapters)


class Image:
    def __init__(self, index, photo):
        self.index = index
        self.from_photo = photo


class JmDownloader:
    def __init__(self, option):
        self.option = option

    def before_album(self, album):
        _check_cancelled()

    def after_album(self, album):
        _check_cancelled()

    def before_photo(self, photo):
        _check_cancelled()

    def after_photo(self, photo):
        _check_cancelled()

    def after_image(self, image, img_save_path):
        _check_cancelled()

    def on_image_failed(self, image, error):
        pass


def _delay():
    try:
        return max(0.0, float(os.environ.get("JMC_FAKE_DELAY", "0.01")))
    except ValueError:
        return 0.01


def _download_pages(photo, fail_page=None):
    for page in range(1, len(photo) + 1):
        _check_cancelled()
        time.sleep(_delay())
        image = Image(page, photo)
        if fail_page is not None and page == fail_page:
            error = RuntimeError(f"模拟第 {page} 页失败")
            _current_downloader.on_image_failed(image, error)
            continue
        _current_downloader.after_image(image, f"{photo.save_path}/{page:05d}.jpg")


def _run(func, jm_id, option, downloader=None, control=None):
    global _current_control, _current_downloader, _current_option
    previous = (_current_control, _current_downloader, _current_option)
    _current_control = control
    _current_downloader = downloader(option) if isinstance(downloader, type) else (downloader or JmDownloader(option))
    _current_option = option
    try:
        return func(str(jm_id), option)
    finally:
        _current_control, _current_downloader, _current_option = previous


def _album(album_id, option):
    if album_id.endswith("404"):
        raise MissingAlbumPhotoException(f"本子 {album_id} 不存在")
    if album_id.endswith("500"):
        raise RuntimeError(f"模拟网络异常 {album_id}")

    base = os.path.join(option.data["dir_rule"]["base_dir"], f"本子{album_id}")
    album = Album(album_id, f"测试本子 {album_id}", ["测试作者A", "测试作者B"], [], base)

    if album_id.endswith("999"):
        chapter = Photo(f"{album_id}1", f"第1话 ({album_id})", 1, album, 3)
        album._chapters = [chapter]
        album.page_count = 3
        _current_downloader.before_album(album)
        _current_downloader.before_photo(chapter)
        _download_pages(chapter, fail_page=2)
        _check_cancelled()
        raise PartialDownloadFailedException("部分下载失败：1 张图片下载失败")

    chapters = [
        Photo(f"{album_id}1", f"第1话 上 ({album_id})", 1, album, 3),
        Photo(f"{album_id}2", f"第2话 下 ({album_id})", 2, album, 3),
    ]
    album._chapters = chapters
    album.page_count = sum(len(chapter) for chapter in chapters)

    _current_downloader.before_album(album)
    for chapter in chapters:
        _check_cancelled()
        _current_downloader.before_photo(chapter)
        _download_pages(chapter)
        _check_cancelled()
        _current_downloader.after_photo(chapter)
    _current_downloader.after_album(album)
    return album


def _photo(photo_id, option):
    if photo_id.endswith("404"):
        raise MissingAlbumPhotoException(f"章节 {photo_id} 不存在")
    if photo_id.endswith("500"):
        raise RuntimeError(f"模拟网络异常 {photo_id}")

    base = os.path.join(option.data["dir_rule"]["base_dir"], f"本子{photo_id}")
    album = Album(photo_id, f"测试本子 {photo_id}", ["测试作者A"], [], base)
    chapter = Photo(photo_id, f"第1话 ({photo_id})", 1, album, 3)
    album._chapters = [chapter]
    album.page_count = 3

    _current_downloader.before_photo(chapter)
    _download_pages(chapter)
    _check_cancelled()
    _current_downloader.after_photo(chapter)
    return chapter


def download_album(jm_album_id, option=None, downloader=None, *, check_exception=True, extra=None, control=None, login=True):
    return _run(_album, jm_album_id, option, downloader, control)


def download_photo(jm_photo_id, option=None, downloader=None, *, check_exception=True, extra=None, control=None, login=True):
    return _run(_photo, jm_photo_id, option, downloader, control)
