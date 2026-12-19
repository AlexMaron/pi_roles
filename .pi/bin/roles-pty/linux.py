#!/usr/bin/env python3
"""Detached Linux host for the roles PTY v1 wire contract (Python stdlib only)."""
import ctypes
import errno
import fcntl
import json
import os
import select
import signal
import socket
import struct
import sys
import termios
import uuid


MAX_INPUT = 65536
MAX_QUEUE = 256 * 1024


def publish(folder, name, value):
    target = os.path.join(folder, name)
    with open(target + '.pty-next', 'x', encoding='utf-8') as file:
        json.dump(value, file)
    os.rename(target + '.pty-next', target)


def resize(master, cols, rows):
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))


def start_ticks(pid):
    with open('/proc/{}/stat'.format(pid), encoding='utf-8', errors='replace') as file:
        return file.read().rsplit(')', 1)[1].split()[19]


def child_exec(host_pid, gate_read, gate_write, master_err, command, libc):
    # forkpty has already installed the controlling terminal and stdio. If
    # the host dies even before prctl, getppid or the launch gate catches it.
    try:
        os.close(gate_write)
        if libc.prctl(1, signal.SIGKILL, 0, 0, 0) != 0:  # PR_SET_PDEATHSIG
            raise OSError(ctypes.get_errno(), 'prctl(PR_SET_PDEATHSIG)')
        if os.getppid() != host_pid or os.read(gate_read, 1) != b'1':
            os._exit(1)
        os.close(gate_read)
        for sig in (signal.SIGPIPE, signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.SIG_DFL)
        os.environ['TERM'] = 'xterm-256color'
        os.execv(command[0], command)
    except Exception as error:
        os.write(master_err, ('PTY worker exec: {}\n'.format(error)).encode('utf-8', errors='replace'))
        os._exit(1)


class Client:
    def __init__(self, conn):
        self.conn = conn
        self.incoming = bytearray()
        self.outgoing = bytearray(struct.pack('<I', os.getpid()))
        self.pending = bytearray()

    def read(self, master, folder, generation):
        data = self.conn.recv(MAX_INPUT)
        if not data:
            raise EOFError()
        self.incoming += data
        offset = 0
        while len(self.incoming) - offset >= 4:
            size, = struct.unpack_from('<i', self.incoming, offset)
            if not 0 <= size <= MAX_INPUT:
                raise ValueError('invalid frame')
            payload = size or 4
            end = offset + 4 + payload
            if end > len(self.incoming):
                break
            if size:
                self.pending += self.incoming[offset + 4:end]
                if len(self.pending) > MAX_QUEUE:
                    raise ValueError('stalled PTY input')
            else:
                cols, rows = struct.unpack_from('<hh', self.incoming, offset + 4)
                if not (5 <= cols <= 600 and 5 <= rows <= 300):
                    raise ValueError('invalid size')
                resize(master, cols, rows)
                generation += 1
                tmp = os.path.join(folder, 'pty-redraw.next')
                with open(tmp, 'w', encoding='ascii') as file:
                    file.write(str(generation))
                os.replace(tmp, os.path.join(folder, 'pty-redraw'))
            offset = end
        if offset:
            del self.incoming[:offset]
        return generation

    def close(self):
        self.conn.close()


def relay(server, master, child, folder):
    client = None
    generation = 0
    master_open = True
    try:
        while True:
            pid, status = os.waitpid(child, os.WNOHANG)
            if pid:
                return status
            reads, writes = [server], []
            if master_open:
                reads.append(master)
            if client is not None:
                reads.append(client.conn)
                if client.pending and master_open:
                    writes.append(master)
                if client.outgoing:
                    writes.append(client.conn)
            readable, writable, _ = select.select(reads, writes, [], 0.15)
            if server in readable:
                conn, _ = server.accept()
                if client is not None:
                    conn.close()
                else:
                    conn.setblocking(False)
                    client = Client(conn)
            if master in readable:
                try:
                    data = os.read(master, 8192)
                except OSError as error:
                    if error.errno == errno.EIO:
                        data = b''  # all slave descriptors have closed
                    elif error.errno == errno.EAGAIN:
                        data = None
                    else:
                        raise
                if data == b'':
                    master_open = False
                elif data and client is not None:
                    client.outgoing += data
                    if len(client.outgoing) > MAX_QUEUE:
                        client.close()
                        client = None
            if client is not None:
                try:
                    if client.conn in readable:
                        generation = client.read(master, folder, generation)
                    if client.conn in writable and client.outgoing:
                        del client.outgoing[:client.conn.send(client.outgoing)]
                    if master in writable and client.pending:
                        del client.pending[:os.write(master, client.pending)]
                except BlockingIOError:
                    pass
                except (OSError, EOFError, ValueError):
                    client.close()
                    client = None
    finally:
        if client is not None:
            client.close()


def run(folder, token, command):
    # A short per-job socket path works even for deeply nested Pi profiles.
    # mkdir must succeed exclusively; never delete a pre-existing endpoint.
    directory = '/tmp/pi-roles-' + token
    endpoint = directory + '/tty'
    libc = ctypes.CDLL(None, use_errno=True)
    os.mkdir(directory, 0o700)
    try:
        os.chmod(directory, 0o700)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
            server.bind(endpoint)
            os.chmod(endpoint, 0o600)
            server.listen(2)
            gate_read, gate_write = os.pipe()
            master_err = os.dup(sys.stderr.fileno())
            host_pid = os.getpid()
            child, master = os.forkpty()
            if child == 0:
                child_exec(host_pid, gate_read, gate_write, master_err, command, libc)
            os.close(gate_read)
            os.close(master_err)
            reaped = False
            try:
                os.set_blocking(master, False)
                resize(master, 120, 30)
                publish(folder, 'pty-child.json', {'hostPid': host_pid, 'pid': child, 'startTicks': start_ticks(child)})
                os.write(gate_write, b'1')
                status = relay(server, master, child, folder)
                reaped = True
                return status
            finally:
                os.close(gate_write)
                if not reaped:
                    try:
                        os.kill(child, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    os.waitpid(child, 0)
                os.close(master)
    finally:
        try:
            os.unlink(endpoint)
        except FileNotFoundError:
            pass
        os.rmdir(directory)


def stop(signum, _frame):
    # Clean the socket and reap the child in normal supervisor termination.
    raise KeyboardInterrupt(signum)


def main(args):
    if args == ['--check']:
        start_ticks(os.getpid())
        if not os.access('/tmp', os.W_OK | os.X_OK):
            raise PermissionError('/tmp is not writable')
        master, slave = os.openpty()
        os.close(master)
        os.close(slave)
        return 0
    if len(args) < 3 or str(uuid.UUID(args[1])) != args[1]:
        return 2
    folder, token, *command = args
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, stop)
    try:
        status = run(folder, token, command)
        if os.WIFEXITED(status):
            code = os.WEXITSTATUS(status)
            result = {'code': code}
        else:
            sig = os.WTERMSIG(status)
            code = 128 + sig
            result = {'code': code, 'signal': signal.Signals(sig).name}
    except KeyboardInterrupt as error:
        sig = error.args[0] if error.args else signal.SIGINT
        code = 128 + sig
        result = {'code': code, 'signal': signal.Signals(sig).name}
    except Exception as error:
        code = 1
        result = {'error': str(error)}
        print('PTY host:', error, file=sys.stderr)
    publish(folder, 'exit.json', result)
    return code


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
