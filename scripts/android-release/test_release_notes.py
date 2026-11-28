#!/usr/bin/env python3
"""Unit tests for the release-notes resolver (scripts/android-release/release_notes.py)."""
from __future__ import annotations

import os
import subprocess
import sys
import unittest
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))

from release_notes import (  # noqa: E402
    MAX_CHARS,
    ReleaseNotesError,
    extract_release_notes,
)

SCRIPT = SCRIPT_DIR / "release_notes.py"


class ExtractReleaseNotesTest(unittest.TestCase):
    def test_extracts_section_until_next_heading(self):
        markdown = """# Android 9.9.9

- versionName：9.9.9

## 更新内容

- 修复回放导入

## 其他

- 内部记录
"""
        self.assertEqual(extract_release_notes(markdown), "• 修复回放导入")

    def test_strips_inline_markup_but_keeps_identifiers(self):
        markdown = """## 更新内容

- 对比 `11.21.0_1` 与 **新版本**，见 [说明](https://example.com/a)
- 图片 ![封面](https://example.com/a.png) 与 <b>粗体</b>
"""
        self.assertEqual(
            extract_release_notes(markdown),
            "• 对比 11.21.0_1 与 新版本，见 说明\n• 图片 封面 与 粗体",
        )

    def test_numbered_items_are_kept_and_blank_lines_collapsed(self):
        markdown = """## 更新内容

1. 第一项


2. 第二项

"""
        self.assertEqual(
            extract_release_notes(markdown), "1. 第一项\n\n2. 第二项"
        )

    def test_missing_section_fails(self):
        with self.assertRaises(ReleaseNotesError) as caught:
            extract_release_notes("# Android 9.9.9\n\n- versionName：9.9.9\n")
        self.assertIn("更新内容", str(caught.exception))

    def test_third_level_heading_is_not_the_section(self):
        with self.assertRaises(ReleaseNotesError):
            extract_release_notes("### 更新内容\n\n- 不算\n")

    def test_empty_section_fails(self):
        with self.assertRaises(ReleaseNotesError) as caught:
            extract_release_notes("## 更新内容\n\n## 下一节\n\n- x\n")
        self.assertIn("为空", str(caught.exception))

    def test_oversized_section_fails(self):
        markdown = "## 更新内容\n\n- " + ("很长的更新内容" * 200) + "\n"
        with self.assertRaises(ReleaseNotesError) as caught:
            extract_release_notes(markdown)
        self.assertIn(str(MAX_CHARS), str(caught.exception))

    def test_crlf_and_trailing_spaces(self):
        markdown = "## 更新内容  \r\n\r\n- 第一条   \r\n- 第二条\r\n"
        self.assertEqual(extract_release_notes(markdown), "• 第一条\n• 第二条")

    def test_comment_only_template_fails(self):
        markdown = """# Android 9.9.9

## 更新内容

- <!-- TODO: 补充用户可见更新 -->

## 发布记录

- 内部记录
"""
        with self.assertRaises(ReleaseNotesError) as caught:
            extract_release_notes(markdown)
        self.assertIn("为空", str(caught.exception))

    def test_emphasized_comment_only_bullet_fails(self):
        markdown = "## 更新内容\n\n- **<!-- TODO -->**\n"
        with self.assertRaises(ReleaseNotesError) as caught:
            extract_release_notes(markdown)
        self.assertIn("为空", str(caught.exception))

    def test_multiline_comment_is_not_published(self):
        markdown = """## 更新内容

- 修复回放 <!--
内部备注：不要发布
-->
- 第二条
"""
        self.assertEqual(
            extract_release_notes(markdown), "• 修复回放\n• 第二条"
        )

    def test_strips_blockquotes_emphasis_and_strikethrough(self):
        markdown = """## 更新内容

> - 修复 *回放* 与 _导入_
> - 去掉 ~~旧界面~~ 与 ***粗斜体***
> - 保留 snake_case_name
"""
        self.assertEqual(
            extract_release_notes(markdown),
            "• 修复 回放 与 导入\n• 去掉 旧界面 与 粗斜体\n• 保留 snake_case_name",
        )

    def test_inline_code_is_literal(self):
        markdown = """## 更新内容

- 修改 `a*b*c` 与 `**x**`，保留 11.21.0_1
"""
        self.assertEqual(
            extract_release_notes(markdown),
            "• 修改 a*b*c 与 **x**，保留 11.21.0_1",
        )

    def test_blockquoted_comment_only_fails(self):
        markdown = """## 更新内容

> <!-- TODO -->
"""
        with self.assertRaises(ReleaseNotesError) as caught:
            extract_release_notes(markdown)
        self.assertIn("为空", str(caught.exception))

    def test_heading_inside_fenced_code_is_not_the_section(self):
        markdown = """# Android 9.9.9

```
## 更新内容

- 代码示例
```

## 更新内容

- 真正内容
"""
        self.assertEqual(extract_release_notes(markdown), "• 真正内容")

    def test_only_fenced_heading_fails(self):
        markdown = """```
## 更新内容

- 代码示例
```
"""
        with self.assertRaises(ReleaseNotesError):
            extract_release_notes(markdown)

    def test_heading_inside_fence_does_not_truncate_body(self):
        markdown = """## 更新内容

- 第一条

```
## 内部标题
```

- 第二条
"""
        self.assertEqual(
            extract_release_notes(markdown), "• 第一条\n\n• 第二条"
        )


class CliTest(unittest.TestCase):
    def run_cli(self, *args, stdin=None):
        env = dict(os.environ, PYTHONIOENCODING="utf-8")
        return subprocess.run(
            [sys.executable, str(SCRIPT), *args],
            input=stdin,
            capture_output=True,
            env=env,
            check=False,
        )

    def test_cli_prints_plain_text(self):
        result = self.run_cli("-", stdin="## 更新内容\n\n- 站点更新\n".encode("utf-8"))
        self.assertEqual(result.returncode, 0, result.stderr.decode("utf-8", "replace"))
        self.assertEqual(result.stdout.decode("utf-8").strip(), "• 站点更新")

    def test_cli_fails_closed_and_reports_error(self):
        result = self.run_cli("-", stdin="# 无小节\n".encode("utf-8"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("更新内容", result.stderr.decode("utf-8", "replace"))


if __name__ == "__main__":
    unittest.main(verbosity=2)
