#!/usr/bin/env python3
"""US-side entry for the shared Antigravity CLI."""
import fcntl
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path.home() / ".local/share/remotelab-agy-us"
MODEL = "gemini-4-hydrogen-xhigh"
MODELS = {f"gemini-4-{family}-{effort}" for family, efforts in
          (("hydrogen", "low medium high xhigh"), ("neon", "low medium high xhigh"), ("carbon", "low medium high"))
          for effort in efforts.split()}


def invocation(profile, text, model, conversation, uploads=None):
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

    deny = ["command(*)", "unsandboxed(*)", "write_file(*)", "read_url(*)",
            "execute_url(*)", "download_url(*)", "mcp(*)"]
    allow = []

    def grant(path, rights):
        args.extend(["--landlock-rule", f"path-beneath:{rights}:{path}"])
        # The binary needs libraries, profile and login; its model must not read them.
        if uploads and "read-file" in rights:
            deny.append(f"read_file({path})")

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
    if uploads:
        args.extend(["--landlock-rule", f"path-beneath:read-file,read-dir:{uploads}"])
        allow.append(f"read_file({uploads})")
    else:
        deny.append("read_file(*)")
    settings = {"permissions": {"deny": deny, "allow": allow, "ask": []},
                "toolPermission": "request-review" if uploads else "strict",
                "allowNonWorkspaceAccess": False, "useG1Credits": False}
    args.extend([str(binary), "--disable-slash-commands", "--mode", "plan", "--settings", json.dumps(settings),
                 "--model", model, "--output-format", "stream-json", "--print-timeout", "180s"])
    if uploads:
        args.extend(["--add-dir", str(uploads)])
    if conversation:
        args.extend(["--conversation", conversation])
    args.append("--print=" + text)
    return args, work, {"HOME": str(profile), "TMPDIR": str(tmp), "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}


def receive_attachments(headers, stream, staging):
    files = []
    for i, header in enumerate(headers):
        name, size = header["name"], header["size"]
        if not isinstance(name, str) or type(size) is not int or size < 0:
            raise ValueError("invalid attachment metadata")
        extension = Path(name).suffix.lower()
        if not re.fullmatch(r"\.[a-z0-9]{1,10}", extension):
            extension = mimetypes.guess_extension(header.get("mimeType") or "") or ".bin"
        path = staging / str(i)
        remaining = size
        digest = hashlib.sha256()
        with path.open("xb") as out:
            while remaining:
                chunk = stream.read(min(remaining, 256 * 1024))
                if not chunk:
                    raise ValueError("incomplete attachment")
                remaining -= len(chunk)
                out.write(chunk)
                digest.update(chunk)
        files.append((path, digest.hexdigest() + extension, name))
    if stream.read(1):
        raise ValueError("unexpected data after attachments")
    return files


def run(item, stream):
    for key in ("scope", "request"):
        if not re.fullmatch(r"[0-9a-f]{64}", item.get(key, "")):
            raise ValueError("invalid US conversation scope")
    text = item["text"]
    model = item.get("model") or MODEL
    if model not in MODELS or not isinstance(text, str) or (not text.strip() and not item.get("attachments")) or "\0" in text:
        raise ValueError("unsupported US Antigravity input")
    directory = ROOT / "threads" / item["scope"]
    directory.mkdir(parents=True, exist_ok=True)
    profile = directory / "profile"
    receipt = directory / (item["request"] + ".ndjson")
    pending = receipt.with_suffix(".pending")
    pointer = directory / "conversation"
    digest = hashlib.sha256(text.encode()).hexdigest()
    uploads = directory / "attachments"
    with (directory / "lock").open("a") as lock, tempfile.TemporaryDirectory(dir=directory) as staging:
        fcntl.flock(lock, fcntl.LOCK_EX)
        files = receive_attachments(item.get("attachments", []), stream, Path(staging))
        if files:
            identities = [[filename, name] for _, filename, name in files]
            digest = hashlib.sha256(json.dumps([text, identities], ensure_ascii=False).encode()).hexdigest()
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
        if files:
            uploads.mkdir(exist_ok=True)
            references = []
            for path, filename, name in files:
                target = uploads / filename
                path.replace(target)
                references.append({"name": name, "path": str(target)})
            text += "\n\n[User attachments]\n" + json.dumps(references, ensure_ascii=False)
        args, work, env = invocation(profile, text, model, conversation, uploads if uploads.is_dir() else None)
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
        stream = sys.stdin.buffer
        run(json.loads(stream.readline()), stream)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
