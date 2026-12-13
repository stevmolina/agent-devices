"""Outbound signaling. The ordered WebRTC channel carries one-use input tickets only."""

import asyncio
import ipaddress
import os
import time
import uuid

import httpx
from aiortc import (
    RTCConfiguration,
    RTCPeerConnection,
    RTCSessionDescription,
    VideoStreamTrack,
)
from av import VideoFrame
from device import Device


def now():
    return time.time() * 1000


class Display(VideoStreamTrack):
    def __init__(self, device):
        super().__init__()
        self.device = device

    async def recv(self):
        await asyncio.sleep(0.1)
        image = await asyncio.to_thread(self.device.capture)
        frame = VideoFrame.from_image(image)
        frame.pts, frame.time_base = await self.next_timestamp()
        return frame


async def run(device, target, url, token, network):
    peers = {}
    tickets = {}
    expires = 0

    async def close(session):
        pc = peers.pop(session, None)
        if pc:
            await pc.close()

    async def watch():
        while True:
            await asyncio.sleep(0.2)
            if now() >= expires:
                for session in list(peers):
                    await close(session)

    async def execute(cmd):
        session = cmd.get("session")
        if cmd.get("stop"):
            for key in list(peers):
                await close(key)
            tickets.clear()
            return ""
        if min(expires, cmd["deadline"]) <= now() + 100:
            raise ValueError()
        if "sdp" in cmd:
            if session in peers or len(peers) >= 4:
                raise ValueError()
            sdp = cmd["sdp"]
            # Accept only configured VPN/LAN candidates, never a public relay.
            lines = []
            for line in sdp.splitlines():
                if line.startswith("a=candidate:"):
                    parts = line.split()
                    try:
                        if (
                            parts[7] != "host"
                            or ipaddress.ip_address(parts[4]) not in network
                        ):
                            continue
                    except ValueError:
                        continue
                lines.append(line)
            pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
            peers[session] = pc

            @pc.on("datachannel")
            def channel(dc):
                @dc.on("message")
                def receive(value):
                    if (
                        isinstance(value, str)
                        and len(value) == 36
                        and len(tickets) < 32
                    ):
                        try:
                            tickets[(session, str(uuid.UUID(value)))] = now() + 5000
                        except ValueError:
                            pass

            try:
                await pc.setRemoteDescription(
                    RTCSessionDescription("\r\n".join(lines) + "\r\n", "offer")
                )
                pc.addTrack(Display(device))
                await pc.setLocalDescription(await pc.createAnswer())
                return (
                    "\r\n".join(
                        line
                        for line in pc.localDescription.sdp.splitlines()
                        if not line.startswith("a=candidate:")
                        or ipaddress.ip_address(line.split()[4]) in network
                    )
                    + "\r\n"
                )
            except Exception:
                await close(session)
                raise
        if session:
            if (
                session not in peers
                or peers[session].connectionState != "connected"
                or tickets.pop((session, cmd["ticket"]), 0) <= now()
            ):
                raise ValueError()
        return await asyncio.to_thread(device.apply, cmd["action"])

    guard = asyncio.create_task(watch())
    reply = None
    async with httpx.AsyncClient(
        headers={"Authorization": "Bearer " + token}, timeout=3, trust_env=False
    ) as client:
        try:
            while True:
                tickets = {k: v for k, v in tickets.items() if v > now()}
                try:
                    body = {"device": target, "tickets": list(tickets)}
                    if reply:
                        body["reply"] = reply
                    r = await client.post(url + "/runner", json=body)
                    if r.status_code == 413 and reply:
                        reply = {"id": reply["id"], "ok": False}
                    r.raise_for_status()
                    state = r.json()
                    reply = None
                    expires = min(state["until"], now() + 5000)
                    for key in list(peers):
                        if key not in state["peers"]:
                            await close(key)
                    cmd = state.get("command")
                    if cmd:
                        reply = {"id": cmd["id"], "ok": False}
                        try:
                            value = await execute(cmd)
                            if len(value) <= 11 * 1024 * 1024:
                                reply.update(ok=True, value=value)
                        except Exception:
                            print("Device request failed", flush=True)
                    else:
                        await asyncio.sleep(0.08 if state["until"] else 1)
                except httpx.HTTPError:
                    expires = 0
                    await asyncio.sleep(1)
        finally:
            guard.cancel()
            for session in list(peers):
                await close(session)


if __name__ == "__main__":
    url = os.environ["DEVICES_URL"].rstrip("/")
    target = os.environ["DEVICE"]
    network = ipaddress.ip_network(os.environ["VIEWER_NETWORK"])
    if (
        not url.startswith("https://")
        or not network.is_private
        or network.is_unspecified
        or network.prefixlen < 8
    ):
        raise ValueError("Use HTTPS and an explicit private network")
    if os.environ.get("TEST_DISPLAY") != "isolated":
        raise ValueError("Dedicated test displays only")
    asyncio.run(run(Device(target), target, url, os.environ["RUNNER_TOKEN"], network))
