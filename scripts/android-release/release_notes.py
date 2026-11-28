#!/usr/bin/env python3
"""Resolve the user-visible "更新内容" section of an Android release record.

The per-version record in docs/android/releases/<version>.md is the single authoring
entry point for the release notes that end up in version.json:releaseNotes. This module
is the only parser: stage preflight and publish both call it, so a missing/empty/oversized
section fails closed there; the release identity test rejects an existing record whose
section is missing or empty.

HTML comments and fenced code blocks are not release content: they cannot provide the
section, cannot end it, and are removed before the body is normalized. Blockquote
markers and inline emphasis/strikethrough delimiters are stripped from the published
plain text; inline code is kept literal.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

MAX_CHARS = 1200
SECTION_TITLE = "更新内容"


class ReleaseNotesError(Exception):
    """The release record does not provide a publishable user-visible section."""


def _section_heading_pattern():
    return re.compile(r"^##\s+" + SECTION_TITLE + r"\s*$")


def _next_heading_pattern():
    return re.compile(r"^#{1,6}\s+\S")


def _strip_html_comments(markdown: str) -> str:
    """Remove HTML comments so their content never reaches the notes."""
    return re.sub(r"<!--.*?(?:-->|$)", "", markdown, flags=re.DOTALL)


def _drop_fenced_blocks(lines: list[str]) -> list[str]:
    """Drop fenced code blocks, including headings that only exist inside them."""
    out: list[str] = []
    fence = None
    for line in lines:
        match = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if fence is None:
            if not match:
                out.append(line)
                continue
            marker, info = match.groups()
            if marker[0] == "`" and "`" in info:
                out.append(line)
                continue
            fence = (marker[0], len(marker))
            continue
        if match:
            marker, info = match.groups()
            if marker[0] == fence[0] and len(marker) >= fence[1] and not info.strip():
                fence = None
    return out


def _is_empty_list_item(line: str) -> bool:
    return re.match(r"^\s*(?:[-*+]|\d+[.)])\s*$", line) is not None


def _strip_blockquote_markers(line: str) -> str:
    """Drop one or more leading blockquote markers, keeping the quoted text."""
    return re.sub(r"^\s*(?:>\s*)+", "", line)


def _strip_inline_markup(line: str) -> str:
    """Return plain text: keep code/link text, drop syntax and emphasis markers."""
    inline_code: list[str] = []

    def stash_code(match: re.Match[str]) -> str:
        inline_code.append(match.group(1))
        return f"\x00{len(inline_code) - 1}\x00"

    # Inline code is literal: protect it from the emphasis/link/HTML rewrites.
    line = re.sub(r"`([^`]*)`", stash_code, line)
    line = re.sub(r"<[^>]+>", "", line)
    line = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", line)
    line = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", line)
    line = re.sub(r"\*\*(.*?)\*\*", r"\1", line)
    line = re.sub(r"__(.*?)__", r"\1", line)
    line = re.sub(r"~~(.+?)~~", r"\1", line)
    line = re.sub(r"(?<!\*)\*(?!\*)(?=\S)(.+?)(?<=\S)\*(?!\*)", r"\1", line)
    line = re.sub(r"(?<![\w])_(?=\S)(.+?)(?<=\S)_(?![\w])", r"\1", line)
    line = re.sub(r"\x00(\d+)\x00", lambda match: inline_code[int(match.group(1))], line)
    return line.rstrip()


def _normalise_body(lines: list[str]) -> str:
    out: list[str] = []
    for raw in lines:
        line = _strip_blockquote_markers(raw.replace("\t", "    ").rstrip())
        if _is_empty_list_item(line):
            continue
        bullet = re.match(r"^\s*[-*+]\s+(.*)$", line)
        if bullet:
            line = "• " + bullet.group(1)
        line = _strip_inline_markup(line).strip()
        if line == "•":
            continue
        out.append(line)
    text = "\n".join(out)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text


def extract_release_notes(markdown: str, source: str = "release record") -> str:
    """Return the plain-text notes from the '## 更新内容' section."""
    normalised = markdown.replace("\r\n", "\n").replace("\r", "\n")
    lines = _drop_fenced_blocks(_strip_html_comments(normalised).split("\n"))
    heading = _section_heading_pattern()
    next_heading = _next_heading_pattern()

    start = None
    for index, line in enumerate(lines):
        if heading.match(line.strip()):
            start = index + 1
            break
    if start is None:
        raise ReleaseNotesError(
            f"{source} 缺少二级标题「## {SECTION_TITLE}」小节；每个发布版本都必须写明用户可见更新内容"
        )

    body: list[str] = []
    for line in lines[start:]:
        if next_heading.match(line.strip()):
            break
        body.append(line)

    text = _normalise_body(body)
    if not text:
        raise ReleaseNotesError(
            f"{source} 的「## {SECTION_TITLE}」小节为空；发布说明不能为空"
        )
    if len(text) > MAX_CHARS:
        raise ReleaseNotesError(
            f"{source} 的「## {SECTION_TITLE}」小节为 {len(text)} 字符，超过上限 {MAX_CHARS}；请只保留用户可见的要点"
        )
    return text


def _read(path: str) -> tuple[str, str]:
    if path == "-":
        return sys.stdin.read(), "stdin"
    return Path(path).read_text(encoding="utf-8"), path


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: release_notes.py <release-record.md | ->", file=sys.stderr)
        return 2
    try:
        markdown, source = _read(argv[1])
        notes = extract_release_notes(markdown, source)
    except (OSError, ReleaseNotesError) as error:
        print(f"::error::{error}", file=sys.stderr)
        return 1
    print(notes)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
