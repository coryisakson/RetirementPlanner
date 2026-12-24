"""Server-sent events: how an open browser hears that the draft changed without polling.

`EventBus` is in-process and thread-safe (route handlers run in a thread pool, the stream in the
event loop). The stream is one-way, same-origin and carries no plan data beyond a summary, the
changed paths and the headline deltas. A browser that falls behind gets a `resync` event and
refetches; nothing is queued for a browser that is not connected.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import threading
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse

router = APIRouter(tags=["events"])

QUEUE_SIZE = 100
KEEPALIVE_SECONDS = 15.0


class Subscription:
    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop
        self.queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(QUEUE_SIZE)

    def _put(self, event: dict[str, Any]) -> None:
        try:
            self.queue.put_nowait(event)
        except asyncio.QueueFull:
            while not self.queue.empty():
                self.queue.get_nowait()
            self.queue.put_nowait({"id": event["id"], "type": "resync", "data": {}})

    async def get(self, timeout: float) -> dict[str, Any]:
        return await asyncio.wait_for(self.queue.get(), timeout)


class EventBus:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subs: list[Subscription] = []
        self._next_id = 1

    @property
    def subscriber_count(self) -> int:
        with self._lock:
            return len(self._subs)

    def subscribe(self) -> Subscription:
        """Call from the event loop that will read the stream."""
        sub = Subscription(asyncio.get_running_loop())
        with self._lock:
            self._subs.append(sub)
        return sub

    def unsubscribe(self, sub: Subscription) -> None:
        with self._lock:
            if sub in self._subs:
                self._subs.remove(sub)

    def publish(self, type_: str, data: dict[str, Any]) -> dict[str, Any]:
        """Hand an event to every connected stream. Safe from any thread."""
        with self._lock:
            event = {"id": self._next_id, "type": type_, "data": data}
            self._next_id += 1
            subs = list(self._subs)
        for sub in subs:
            # A closed loop raises RuntimeError; that stream's cleanup removes it.
            with contextlib.suppress(RuntimeError):
                sub.loop.call_soon_threadsafe(sub._put, event)
        return event


def format_event(event: dict[str, Any]) -> str:
    """One SSE frame: `id`, `event` (the type) and a single-line JSON `data`."""
    body = json.dumps(event["data"], separators=(",", ":"))
    return f"id: {event['id']}\nevent: {event['type']}\ndata: {body}\n\n"


async def stream(
    bus: EventBus, request: Request, limit: int | None, keepalive: float
) -> AsyncIterator[str]:
    sub = bus.subscribe()
    try:
        yield "retry: 3000\nevent: hello\ndata: {}\n\n"
        sent = 0
        while limit is None or sent < limit:
            try:
                event = await sub.get(keepalive)
            except TimeoutError:
                if await request.is_disconnected():
                    return
                yield ": keepalive\n\n"
                continue
            yield format_event(event)
            sent += 1
    finally:
        bus.unsubscribe(sub)


@router.get("/api/events")
async def events(
    request: Request,
    limit: int | None = Query(None, ge=1, description="Close after this many events (testing)."),
) -> StreamingResponse:
    return StreamingResponse(
        stream(request.app.state.events, request, limit, KEEPALIVE_SECONDS),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
