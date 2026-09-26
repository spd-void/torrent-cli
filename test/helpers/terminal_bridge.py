"""POSIX PTY bridge for testing the actual CLI, including terminal mode restoration."""
import codecs
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time

master, slave = pty.openpty()
initial = termios.tcgetattr(slave)
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
env = dict(os.environ, TERM='xterm-256color')
env.pop('NO_COLOR', None)
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave,
                         start_new_session=True, env=env)

def send(value):
    print(json.dumps(value), flush=True)

decoder = codecs.getincrementaldecoder('utf-8')()
commands = ''
started = time.monotonic()
try:
    while True:
        if time.monotonic() - started > 40:
            raise TimeoutError('PTY child did not exit')
        readable, _, _ = select.select([master, sys.stdin], [], [], 0.1)
        if master in readable:
            data = os.read(master, 65536)
            send({'data': decoder.decode(data)})
        if sys.stdin in readable:
            incoming = os.read(sys.stdin.fileno(), 65536)
            if not incoming:
                break
            commands += incoming.decode('utf-8')
            while '\n' in commands:
                line, commands = commands.split('\n', 1)
                command = json.loads(line)
                if 'input' in command:
                    os.write(master, command['input'].encode())
                if 'resize' in command:
                    cols, rows = command['resize']
                    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
                    child.send_signal(signal.SIGWINCH)
        if child.poll() is not None and master not in readable:
            final = termios.tcgetattr(slave)
            send({'exit': child.returncode, 'restored': final == initial})
            break
finally:
    if child.poll() is None:
        child.kill()
    child.wait()
    os.close(master)
    os.close(slave)
