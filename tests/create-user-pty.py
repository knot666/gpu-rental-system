"""在真实伪终端中驱动无回显建号命令，密码只经 stdin 传入。"""

import errno
import os
import select
import subprocess
import sys
import time


node, email, role = sys.argv[1:4]
password = sys.stdin.buffer.read()
master, slave = os.openpty()
process = subprocess.Popen(
    [node, "--env-file-if-exists=.env", "scripts/create-user.mjs", email, role],
    stdin=slave,
    stdout=slave,
    stderr=slave,
    env=os.environ.copy(),
)
os.close(slave)
output = bytearray()
sent = False
deadline = time.monotonic() + 30

try:
    while time.monotonic() < deadline:
        readable, _, _ = select.select([master], [], [], 0.1)
        if readable:
            try:
                chunk = os.read(master, 4096)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                chunk = b""
            if not chunk:
                break
            output.extend(chunk)
            if not sent and output.endswith(b": "):
                os.write(master, password + b"\r")
                sent = True
        if process.poll() is not None and not readable:
            break
    else:
        process.kill()
        raise TimeoutError("建号命令超时")
finally:
    os.close(master)

result = process.wait(timeout=5)
sys.stdout.buffer.write(output)
sys.exit(result)
