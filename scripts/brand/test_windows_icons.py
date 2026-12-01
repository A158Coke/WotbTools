import unittest

from PIL import Image

from generate_brand_assets import ASSETS


class WindowsIconsTest(unittest.TestCase):
    def test_small_icons_preserve_the_complete_brand_mark(self):
        with Image.open(ASSETS / "wotbtoolslogo.png") as master:
            reference = master.convert("RGBA").resize((256, 256), Image.Resampling.LANCZOS)
        with Image.open(ASSETS / "icon.png") as png:
            self.assertEqual(png.convert("RGBA").tobytes(), reference.tobytes())
        with Image.open(ASSETS / "icon.ico") as ico:
            for size in (16, 20, 24, 32, 40, 48, 64, 96, 128, 256):
                with self.subTest(size=size):
                    frame = ico.ico.getimage((size, size)).convert("RGBA")
                    self.assertEqual(frame.getchannel("A").getbbox(), (0, 0, size, size))
                    # 左侧炮管和右侧金色增长柱在任务栏的小尺寸里都应可见。
                    left = frame.crop((0, 0, size // 2, size))
                    right = frame.crop((size // 2, 0, size, size))
                    self.assertTrue(any(min(r, g, b) > 150 and a > 200 for r, g, b, a in left.getdata()))
                    self.assertTrue(any(r > 140 and r > b + 50 and a > 200 for r, g, b, a in right.getdata()))


if __name__ == "__main__":
    unittest.main()
