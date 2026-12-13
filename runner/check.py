"""Loopback integration test only. Uses the disposable emulator or a generated display."""
import asyncio
import ipaddress
import os

from PIL import Image, ImageDraw

from main import Device, run


class Synthetic:
    def __init__(self):
        self.count = 0

    def capture(self):
        image = Image.new("RGB", (480, 960), "#152337")
        draw = ImageDraw.Draw(image)
        draw.text((40, 200), "TEST DISPLAY", fill="white", font_size=40)
        draw.text((40, 300), str(self.count), fill="white", font_size=80)
        return image

    def apply(self, action):
        self.count += 1
        return ""


target = "android.emulator"
device = Device(target) if os.getenv("ANDROID_SERIAL") else Synthetic()
asyncio.run(run(device, target, "http://127.0.0.1:" + str(int(os.environ["PORT"])),
                os.environ["RUNNER_TOKEN"], ipaddress.ip_network(os.environ["VIEWER_NETWORK"])))
