#!/usr/bin/env python3
"""US-side entry for the shared, text-only Antigravity CLI."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path.home() / ".local/share/remotelab-agy-us"
MODEL = "gemini-4-hydrogen-high"


def invocation(profile, text, model, conversation):
    binary = Path.home() / ".local/bin/agy"
    login = Path.home() / ".gemini/antigravity-cli/antigravity-oauth-token"
    config = profile / ".gemini/antigravity-cli"
    config.mkdir(parents=True, exist_ok=True)
    linked_login = config / login.name
    if not linked_login.is_symlink():
        linked_login.symlink_to(login)
    work = profile / "work"
    tmp = profile / "tmp"
    work.mkdir(exist_ok=True)
    tmp.mkdir(exist_ok=True)
    # The CLI may persist its own transcript. Its tools cannot execute shell
    # commands, access the station, or open another conversation's files.
    args = ["/usr/bin/setpriv", "--no-new-privs", "--landlock-access", "fs"]

    def grant(path, rights):
        args.extend(["--landlock-rule", f"path-beneath:{rights}:{path}"])

    grant(profile, "read-file,read-dir,write-file,make-dir,make-reg,remove-dir,remove-file,truncate,refer,make-sock")
    for path in ("/usr/lib", "/usr/share/zoneinfo", "/etc/ssl/certs", "/etc/pki"):
        if Path(path).exists():
            grant(path, "read-file,read-dir")
    for path in ("/etc/resolv.conf", "/etc/nsswitch.conf", "/etc/hosts", "/etc/passwd",
                 "/etc/localtime", "/etc/ld.so.cache", "/dev/urandom", login):
        grant(path, "read-file")
    grant("/dev/null", "read-file,write-file")
    grant(binary, "read-file,execute")
    grant("/lib64/ld-linux-x86-64.so.2", "read-file,execute")
    deny = ["command(*)", "unsandboxed(*)", "read_file(*)", "write_file(*)",
            "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"]
    settings = {"permissions": {"deny": deny, "allow": [], "ask": []}, "toolPermission": "strict",
                "allowNonWorkspaceAccess": False, "useG1Credits": False}
    args.extend([str(binary), "--disable-slash-commands", "--mode", "plan", "--settings", json.dumps(settings),
                 "--model", model, "--output-format", "stream-json", "--print-timeout", "180s"])
    if conversation:
        args.extend(["--conversation", conversation])
    args.append("--print=" + text)
    return args, work, {"HOME": str(profile), "TMPDIR": str(tmp), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}


def run(item):
    for key in ("scope", "request"):
        if not re.fullmatch(r"[0-9a-f]{64}", item.get(key, "")):
            raise ValueError("invalid US conversation scope")
    text = item["text"]
    model = item.get("model") or MODEL
    if model != MODEL or not isinstance(text, str) or not text.strip() or "\0" in text:
        raise ValueError("unsupported US Antigravity input")
    directory = ROOT / "threads" / item["scope"]
    directory.mkdir(parents=True, exist_ok=True)
    profile = directory / "profile"
    receipt = directory / (item["request"] + ".ndjson")
    pending = receipt.with_suffix(".pending")
    pointer = directory / "conversation"
    digest = hashlib.sha256(text.encode()).hexdigest()
    with (directory / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if receipt.exists():
            with receipt.open() as saved:
                header = json.loads(saved.readline())
                if header.get("sha256") != digest:
                    raise ValueError("US request already has different input")
                for line in saved:
                    print(line, end="", flush=True)
            return
        if pending.exists():
            raise ValueError("US 已接收此请求，未取得完整回执，未重复提交。")
        conversation = pointer.read_text().strip() if item["resume"] and pointer.exists() else None
        args, work, env = invocation(profile, text, model, conversation)
        with pending.open("x") as log:
            def emit(event):
                line = json.dumps(event, ensure_ascii=False)
                print(line, file=log, flush=True)
                print(line, flush=True)

            print(json.dumps({"sha256": digest}), file=log, flush=True)
            emit({"type": "remotelab.activity", "presentation": "reasoning",
                  "content": f"US Antigravity · {model} · 输入 SHA-256 {digest}"})
            result = None
            with subprocess.Popen(args, cwd=work, env=env, stdout=subprocess.PIPE,
                                  stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True) as cli:
                try:
                    for line in cli.stdout:
                        event = json.loads(line)
                        if event.get("event") == "result":
                            result = event
                        else:
                            emit(event)
                finally:
                    if sys.exc_info()[0] and cli.poll() is None:
                        cli.terminate()
            details = (result or {}).get("result", {})
            if cli.returncode or details.get("status") != "SUCCESS" or not details.get("conversation_id"):
                if result:
                    emit(result)
                raise ValueError("US agy 未返回成功回执，请检查共享登录、额度和网络。")
            new_pointer = pointer.with_suffix(".tmp")
            new_pointer.write_text(details["conversation_id"])
            new_pointer.replace(pointer)
            # Commit the successful result before emitting it to the transport.
            line = json.dumps(result, ensure_ascii=False)
            print(line, file=log, flush=True)
            pending.replace(receipt)
            print(line, flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        run(json.load(sys.stdin))
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
