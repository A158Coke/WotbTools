"""Exercise the actual candidate NSIS dialog on the disposable Windows CI desktop."""
import ctypes as ct
from ctypes import wintypes as wt
import os
from pathlib import Path
import subprocess
import sys
import time


def run(setup, custom):
    if (os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
            or not setup.name.startswith("WoTBTools-candidate-")
            or not setup.name.endswith("-x64-Setup.exe")):
        raise RuntimeError("Only the disposable candidate runner may run this test")

    # The runner has no foreground desktop. Use the native NSIS controls on
    # this installer process only, without a mouse, focus or screen coordinates.
    ui = ct.WinDLL("user32", use_last_error=True)
    visit = ct.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    ui.EnumWindows.argtypes = (visit, wt.LPARAM)
    ui.EnumChildWindows.argtypes = (wt.HWND, visit, wt.LPARAM)
    ui.GetWindowThreadProcessId.argtypes = (wt.HWND, ct.POINTER(wt.DWORD))
    ui.IsWindowVisible.argtypes = (wt.HWND,)
    ui.IsWindowEnabled.argtypes = (wt.HWND,)
    ui.GetDlgItem.restype = wt.HWND
    ui.GetDlgItem.argtypes = (wt.HWND, ct.c_int)
    ui.SendMessageTimeoutW.argtypes = (wt.HWND, wt.UINT, wt.WPARAM, ct.c_void_p,
                                       wt.UINT, wt.UINT, ct.POINTER(ct.c_size_t))
    ui.PostMessageW.argtypes = (wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM)
    wm_gettext, wm_settext, bm_click = 0x000D, 0x000C, 0x00F5
    next_id, directory_id, browse_id = 1, 1019, 1001

    def message(control, command, buffer):
        result = ct.c_size_t()
        size = len(buffer) if command == wm_gettext else 0
        if not ui.SendMessageTimeoutW(control, command, size, buffer, 2, 5000, ct.byref(result)):
            raise ct.WinError(ct.get_last_error())

    def read(control):
        buffer = ct.create_unicode_buffer(1024)
        message(control, wm_gettext, buffer)
        return buffer.value

    def click(button):
        if not ui.PostMessageW(button, bm_click, 0, 0):
            raise ct.WinError(ct.get_last_error())

    programs = Path(os.environ["LOCALAPPDATA"]) / "Programs"
    expected = programs / ("WoTBTools Candidate" if custom else "wotbtools-desktop-candidate")
    process = subprocess.Popen([str(setup)])

    @visit
    def find_dialog(hwnd, _):
        pid = wt.DWORD()
        ui.GetWindowThreadProcessId(hwnd, ct.byref(pid))
        if pid.value == process.pid and ui.IsWindowVisible(hwnd):
            dialogs.append(hwnd)
        return True

    @visit
    def find_page(hwnd, _):
        if ui.IsWindowVisible(hwnd) and ui.GetDlgItem(hwnd, directory_id) and ui.GetDlgItem(hwnd, browse_id):
            pages.append(hwnd)
        return True

    clicked_install = False
    captions = set()
    deadline = time.monotonic() + 180
    try:
        while process.poll() is None and time.monotonic() < deadline:
            time.sleep(0.25)
            dialogs = []
            ui.EnumWindows(find_dialog, 0)
            for dialog in dialogs:
                button = ui.GetDlgItem(dialog, next_id)
                if not button or not ui.IsWindowEnabled(button):
                    continue
                caption = read(button).replace("&", "").strip()
                captions.add(caption)
                if not clicked_install and caption in ("Install", "安装(I)"):
                    pages = []
                    ui.EnumChildWindows(dialog, find_page, 0)
                    if not pages:
                        continue
                    if len(pages) != 1:
                        raise RuntimeError(f"Expected one visible directory page, got {len(pages)}")
                    edit = ui.GetDlgItem(pages[0], directory_id)
                    if Path(read(edit)) != expected:
                        raise RuntimeError(f"Unexpected initial folder {read(edit)!r}, expected {expected}")
                    if custom:
                        message(edit, wm_settext, ct.create_unicode_buffer(custom))
                    if Path(read(edit)) != Path(custom or expected):
                        raise RuntimeError("Directory edit did not retain the selected path")
                    print(f"Wizard: {expected} -> {read(edit)}", flush=True)
                    click(button)
                    clicked_install = True
                elif clicked_install and caption in ("Finish", "完成(F)"):
                    click(button)
                    process.wait(timeout=30)
                    break
        if not clicked_install or process.poll() != 0:
            raise RuntimeError(f"Wizard failed (exit={process.poll()}, buttons={captions})")
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=15)


if __name__ == "__main__":
    run(Path(sys.argv[1]), sys.argv[2] if len(sys.argv) > 2 else None)
