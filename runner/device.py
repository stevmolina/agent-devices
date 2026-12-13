"""One explicitly selected test display. No listening HTTP port or shell commands."""

import io
import os
import re
import subprocess
import sys

from PIL import Image


class Device:
    def __init__(self, target):
        self.mac = target == "macos.physical"
        if self.mac:
            if sys.platform != "darwin":
                raise ValueError()
            import pyautogui

            self.ui = pyautogui
        else:
            self.serial = os.environ["ANDROID_SERIAL"]
            if not re.fullmatch(r"[a-zA-Z0-9._-]+", self.serial):
                raise ValueError()
            if self.adb("get-state").strip() != b"device":
                raise ValueError()
            virtual = self.adb("shell", "getprop", "ro.kernel.qemu").strip() == b"1"
            if target != ("android.emulator" if virtual else "android.physical"):
                raise ValueError()

    def adb(self, *args):
        return subprocess.check_output(
            ["adb", "-s", self.serial, *map(str, args)],
            timeout=3,
            stderr=subprocess.DEVNULL,
        )

    def capture(self):
        if self.mac:
            return self.ui.screenshot().convert("RGB")
        image = self.adb("exec-out", "screencap", "-p")
        return Image.open(io.BytesIO(image)).convert("RGB")

    def apply(self, a):
        op = a["type"]
        if op == "screen":
            import base64

            buf = io.BytesIO()
            self.capture().save(buf, "PNG")
            return base64.b64encode(buf.getvalue()).decode()
        if op == "type":
            text = a["text"]
            if len(text) > 120 or not re.fullmatch(r"[ -~]+", text):
                raise ValueError()
            if self.mac:
                self.ui.write(text)
            elif re.fullmatch(r"[a-zA-Z0-9 ._@+-]+", text):
                self.adb("shell", "input", "text", text.replace(" ", "%s"))
            else:
                raise ValueError()
        elif op == "press-key":
            key = a["key"]
            if self.mac and key in self.ui.KEYBOARD_KEYS:
                self.ui.hotkey(*([a["modifier"]] if "modifier" in a else []), key)
            elif not self.mac and "modifier" not in a:
                code = {
                    "enter": 66,
                    "backspace": 67,
                    "tab": 61,
                    "escape": 111,
                    "left": 21,
                    "up": 19,
                    "down": 20,
                    "right": 22,
                    "space": 62,
                }[key]
                self.adb("shell", "input", "keyevent", code)
            else:
                raise ValueError()
        else:
            x, y = int(a["x"]), int(a["y"])
            if self.mac:
                w, h = self.ui.size()
                pw, ph = self.capture().size

                def point(x, y):
                    if not (0 <= x < pw and 0 <= y < ph):
                        raise ValueError()
                    return int(x * w / pw), int(y * h / ph)

                start = point(x, y)
                if op == "tap":
                    self.ui.click(*start)
                elif op == "drag":
                    self.ui.moveTo(*start)
                    self.ui.dragTo(
                        *point(a["endX"], a["endY"]), duration=a["duration"] / 1000
                    )
                elif op == "scroll":
                    d = a["direction"]
                    scroll = self.ui.scroll if d in ("up", "down") else self.ui.hscroll
                    scroll(
                        (1 if d in ("up", "right") else -1) * max(1, a["amount"] // 60),
                        *start,
                    )
                else:
                    raise ValueError()
            elif op == "tap":
                self.adb("shell", "input", "tap", x, y)
            elif op == "drag":
                self.adb(
                    "shell", "input", "swipe", x, y, a["endX"], a["endY"], a["duration"]
                )
            elif op == "scroll":
                dx, dy = {
                    "up": (0, 1),
                    "down": (0, -1),
                    "left": (1, 0),
                    "right": (-1, 0),
                }[a["direction"]]
                self.adb(
                    "shell",
                    "input",
                    "swipe",
                    x,
                    y,
                    max(0, x + dx * a["amount"]),
                    max(0, y + dy * a["amount"]),
                    200,
                )
            else:
                raise ValueError()
        return ""
