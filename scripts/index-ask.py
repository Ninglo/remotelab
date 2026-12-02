#!/usr/bin/env python3
"""Ask Index from a terminal using your personal Feishu login."""

import argparse
import fcntl
from http.client import HTTPException
import http.cookiejar
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPCookieProcessor, HTTPRedirectHandler, Request, build_opener
from uuid import uuid4


ORIGIN = "https://index.jiujianian.dev"
STATE_DIR = Path.home() / ".config" / "index-ask"
FEISHU_ORIGIN = "https://accounts.feishu.cn"
SESSION_NAME = "Index · Codex 私聊"
TOOL = "codex"
RETRYABLE = {408, 425, 429, 500, 502, 503, 504}
TRANSPORT_ERRORS = (HTTPException, URLError, TimeoutError, ConnectionError)


class ClientError(Exception):
    pass


class ApiError(ClientError):
    def __init__(self, status, payload, retry_after):
        message = payload.get("error") if isinstance(payload, dict) else None
        super().__init__(message or f"Index 返回 HTTP {status}。")
        self.status = status
        self.retry_after = int(retry_after) if retry_after.isdecimal() else 0


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class IndexClient:
    def __init__(self, session_token=""):
        self.cookies = http.cookiejar.CookieJar()
        self.opener = build_opener(NoRedirect(), HTTPCookieProcessor(self.cookies))
        self.session_token = session_token

    def request(self, path, method="GET", data=None, timeout=10):
        headers = {"Accept": "application/json"}
        if self.session_token:
            headers["Cookie"] = f"session_token={self.session_token}"
        if method == "POST":
            headers["Origin"] = ORIGIN
        body = None
        if data is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(data, ensure_ascii=False).encode()
        request = Request(ORIGIN + path, headers=headers, data=body, method=method)
        try:
            with self.opener.open(request, timeout=timeout) as response:
                return json.load(response)
        except HTTPError as error:
            with error:
                if path == "/logout" and error.code == 302:
                    return {}
                try:
                    payload = json.load(error)
                except ValueError:
                    payload = {}
                raise ApiError(error.code, payload, error.headers.get("Retry-After", "")) from None


def load_state():
    path = STATE_DIR / "state.json"
    try:
        with path.open(encoding="utf-8") as handle:
            info = os.fstat(handle.fileno())
            if info.st_uid != os.getuid() or info.st_mode & 0o077:
                raise ClientError(f"请将 {path} 的权限设为 600。")
            return json.load(handle)
    except FileNotFoundError:
        return {}


def save_state(state):
    fd, name = tempfile.mkstemp(dir=STATE_DIR)
    temporary = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(state, handle, ensure_ascii=False)
        temporary.replace(STATE_DIR / "state.json")
    finally:
        temporary.unlink(missing_ok=True)


def require_token(state):
    token = state.get("session_token", "")
    if not re.fullmatch(r"[0-9a-f]{64}", token):
        raise ClientError("请在自己的终端执行 login，用飞书确认身份。")
    return token


def login(state):
    if state.get("session_token"):
        try:
            person = IndexClient(require_token(state)).request("/api/auth/me")["person"]
            print(f"已登录 Index：{person['name']}")
            return
        except ApiError as error:
            if error.status != 401:
                raise

    client = IndexClient()
    start = client.request("/api/site-login/start", "POST")
    link = start.get("verification_url", "")
    verification = urlsplit(link)
    if (verification.scheme + "://" + verification.netloc != FEISHU_ORIGIN
            or not isinstance(start.get("expires_at"), (int, float))):
        raise ClientError("Index 未返回有效的飞书授权入口。")
    print("请用自己的飞书账号打开下方链接，确认后此命令会自动继续。", flush=True)
    print(link, flush=True)
    expires_at = start["expires_at"] / 1000
    while time.time() < expires_at:
        pending = client.request("/api/site-login/poll", timeout=min(10, max(0.1, expires_at - time.time())))
        if pending["state"] == "connected":
            break
        if pending["state"] != "pending":
            raise ClientError("飞书身份确认未通过，请用公司飞书账号重新登录。")
        delay = max(1, pending.get("interval", start.get("interval", 5)))
        time.sleep(min(delay, max(0, expires_at - time.time())))
    else:
        raise ClientError("飞书确认已过期，请重新执行 login。")

    client.request("/api/auth/feishu/complete", "POST", {"next": "/"})
    person = client.request("/api/auth/me")["person"]
    token = next((cookie.value for cookie in client.cookies if cookie.name == "session_token"), "")
    require_token({"session_token": token})
    saved = {"person_id": person["id"], "session_token": token}
    if state.get("person_id") == person["id"] and state.get("session_id"):
        saved["session_id"] = state["session_id"]
    save_state(saved)
    print(f"已登录 Index：{person['name']}")


def submit(client, session_id, request_id, question):
    path = f"/api/sessions/{session_id}/messages"
    data = {"requestId": request_id, "text": question}
    for attempt in range(3):
        try:
            receipt = client.request(path, "POST", data)
            if receipt.get("requestId") != request_id:
                raise ClientError("提交回执缺少请求编号，请用 result 核对。")
            return
        except (ApiError, *TRANSPORT_ERRORS) as error:
            if isinstance(error, ApiError) and error.status not in RETRYABLE:
                raise
            retry_after = getattr(error, "retry_after", 0)
            if attempt == 2 or retry_after > 10:
                raise ClientError("无法确认提交结果，请用 result 查询同一请求。") from None
            time.sleep(max(0.25 * 2 ** attempt, retry_after))


def wait_for_result(client, session_id, request_id, timeout):
    path = f"/api/sessions/{session_id}/responses/{quote(request_id, safe='')}"
    deadline = time.monotonic() + timeout
    delay = 0.25
    while (remaining := deadline - time.monotonic()) > 0:
        retry_after = 0
        try:
            reply = client.request(path, timeout=min(remaining, 10))["replyPublication"]
            if reply["state"] == "ready":
                answer = (reply.get("payload") or {}).get("text", "").strip()
                if not answer:
                    raise ClientError(f"Index 已完成，本次没有文字答复。{ORIGIN}/?session={session_id}")
                return answer
            if reply["state"] in {"failed", "cancelled"}:
                state = "执行失败" if reply["state"] == "failed" else "已取消"
                raise ClientError(f"Index 本次{state}。{ORIGIN}/?session={session_id}")
        except ApiError as error:
            if error.status != 404 and error.status not in RETRYABLE:
                raise
            retry_after = error.retry_after
        except TRANSPORT_ERRORS:
            pass
        time.sleep(min(max(delay, retry_after), max(0, deadline - time.monotonic())))
        delay = min(delay * 2, 2)
    raise ClientError("本地等待已到时。请用 result 继续取回这次答复。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("login", help="Connect your personal Feishu account")
    commands.add_parser("logout", help="End the terminal login")
    ask = commands.add_parser("ask", help="Ask a question and print Index's final reply")
    ask.add_argument("question", help="Question text, or - to read from stdin")
    ask.add_argument("--new", action="store_true", help="Start a new private conversation")
    result = commands.add_parser("result", help="Wait for a previously submitted question")
    result.add_argument("session_id")
    result.add_argument("request_id")
    for command in (ask, result):
        command.add_argument("--timeout", type=int, default=300, help="Local wait limit in seconds")
    args = parser.parse_args()
    if hasattr(args, "timeout") and args.timeout <= 0:
        parser.error("--timeout must be positive")
    if args.command == "ask":
        question = (sys.stdin.read() if args.question == "-" else args.question).strip()
        if not question:
            parser.error("question must not be empty")
    if args.command == "result" and not (
            re.fullmatch(r"[0-9a-f]{32}", args.session_id)
            and re.fullmatch(r"index-ask-[0-9a-f]{32}", args.request_id)):
        parser.error("use the session and request IDs printed by ask")

    STATE_DIR.mkdir(mode=0o700, exist_ok=True, parents=True)
    info = STATE_DIR.stat()
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ClientError(f"请将 {STATE_DIR} 的权限设为 700。")
    with (STATE_DIR / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = load_state()
        if args.command == "login":
            return login(state)
        client = IndexClient(require_token(state))
        if args.command == "logout":
            client.request("/logout")
            state.pop("session_token", None)
            save_state(state)
            print("已退出 Index 终端登录。")
            return
        if args.command == "ask":
            session_id = state.get("session_id", "")
            if args.new or not session_id:
                session = client.request("/api/sessions", "POST", {"tool": TOOL, "name": SESSION_NAME})["session"]
                session_id = state["session_id"] = session["id"]
                save_state(state)
            request_id = f"index-ask-{uuid4().hex}"
        else:
            session_id, request_id = args.session_id, args.request_id

    if args.command == "ask":
        print(f"Index 请求编号，供 result 取回： {session_id} {request_id}", file=sys.stderr, flush=True)
        submit(client, session_id, request_id, question)
    print(wait_for_result(client, session_id, request_id, args.timeout))


if __name__ == "__main__":
    try:
        main()
    except ApiError as error:
        message = "Index 登录已失效，请重新执行 login。" if error.status == 401 else str(error)
        sys.exit(message)
    except (ClientError, OSError, ValueError) as error:
        sys.exit(str(error))
    except (KeyError, TypeError):
        sys.exit("Index 返回了意外的数据格式。")
    except KeyboardInterrupt:
        sys.exit(130)
