import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createConnection } from "node:net";
import * as path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

// PTY v1: first 4 bytes from the host = its PID (u32 LE), then live VT bytes.
// Client frames: i32 LE length + UTF-8 input; length 0 + i16 LE cols, rows resizes.
// Both hosts own one Pi writer, publish pty-child.json before starting it,
// signal native redraw via pty-redraw and publish exit.json after reaping Pi.
export type LiveBackend = { host: string; args: string[]; kind: "conpty" | "linux-pty" };
const tokenPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export function liveEndpoint(token: string) {
  if (!tokenPattern.test(token)) throw new Error("Некорректный адрес канала Developer.");
  if (process.platform === "win32") return `\\\\.\\pipe\\pi-roles-pty-${token}`;
  if (process.platform === "linux") return `/tmp/pi-roles-${token}/tty`;
  throw new Error("Для этой ОС нет PTY-хоста Developer.");
}

export function discoverLiveBackend(cwd: string): { backend?: LiveBackend; unavailable?: string } {
  const dir = path.join(cwd, ".pi", "bin", "roles-pty");
  if (process.platform === "win32") {
    const host = path.join(dir, "bin", "Release", "net6.0", "RolesPty.exe");
    return fs.statSync(host, { throwIfNoEntry: false })?.isFile()
      ? { backend: { host, args: [], kind: "conpty" } }
      : { unavailable: "Не собран локальный RolesPty.exe: dotnet build .pi/bin/roles-pty/RolesPty.csproj -c Release." };
  }
  if (process.platform === "linux") {
    const helper = path.join(dir, "linux.py");
    if (!fs.statSync(helper, { throwIfNoEntry: false })?.isFile()) return { unavailable: "Не найден .pi/bin/roles-pty/linux.py." };
    const args = ["-I", helper];
    const probe = spawnSync("python3", [...args, "--check"], { cwd, timeout: 3000, stdio: "ignore" });
    if (probe.error && (probe.error as NodeJS.ErrnoException).code === "ENOENT") return { unavailable: "В PATH не найден python3." };
    if (probe.status !== 0) return { unavailable: "Linux PTY недоступен; проверь /dev/pts, /proc и /tmp: python3 -I .pi/bin/roles-pty/linux.py --check." };
    return { backend: { host: "python3", args, kind: "linux-pty" } };
  }
  return { unavailable: "Живой вход поддерживается только на Linux и Windows." };
}

export function linuxProcessIdentity(pid: number) {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
  if (!/^\d+$/.test(fields[19] ?? "")) throw new Error("Нет starttime в /proc.");
  return { startTicks: fields[19], gone: fields[0] === "Z" || fields[0] === "X" };
}

export async function attachTerminal(ctx: ExtensionCommandContext, token: string, pid: number, signal: AbortSignal) {
  const stdin = process.stdin, stdout = process.stdout;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error("Для живого входа нужен интерактивный терминал.");
  const address = liveEndpoint(token);
  if (process.platform === "linux") {
    try {
      const dir = fs.lstatSync(path.dirname(address)), endpoint = fs.lstatSync(address);
      const uid = process.getuid!();
      if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o777) !== 0o700 ||
          !endpoint.isSocket() || endpoint.uid !== uid || (endpoint.mode & 0o777) !== 0o600) {
        throw new Error("Недоверенный локальный сокет Developer.");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Канал Developer ещё не готов или уже закрыт.");
      throw error;
    }
  }
  const socket = createConnection(address);
  try {
    await ctx.ui.custom<void>((tui, _theme, _keys, done) => {
      let suspended = false, closed = false, received = Buffer.alloc(0);
      let failure: Error | undefined;
      const decoder = new StringDecoder("utf8");
      let partial = "";
      const output = (chunk: Buffer) => {
        // ConPTY emits window-size requests on ResizePseudoConsole. Apply the
        // outer size to the child, never the reverse. Keep split CSI intact.
        const text = partial + decoder.write(chunk);
        partial = /\x1b(?:\[[0-9;]*)?$/.exec(text)?.[0] ?? "";
        if (!stdout.write(text.slice(0, text.length - partial.length).replace(/\x1b\[8;\d+;\d+t/g, ""))) socket.pause();
      };
      const finish = (error?: Error) => {
        if (closed) return;
        closed = true; failure = error;
        // Windows TTY mode changes must not run inside the stdin read callback.
        setImmediate(done); // dispose restores the suspended renderer, not another session.
      };
      const send = (frame: Buffer) => {
        if (closed) return;
        if (socket.writableLength > 256 * 1024) return finish(new Error("Канал ввода Developer перегружен."));
        socket.write(frame);
      };
      const input = (text: string) => {
        // Ctrl+] in raw mode; do not send the detach key or bytes after it to Pi.
        const detach = /\x1d|\x1b\[(?:93;5(?::[12])?u|27;5;93~)/.exec(text);
        const bytes = Buffer.from(detach ? text.slice(0, detach.index) : text);
        for (let offset = 0; offset < bytes.length; offset += 65536) {
          const chunk = bytes.subarray(offset, offset + 65536), header = Buffer.alloc(4);
          header.writeInt32LE(chunk.length);
          send(Buffer.concat([header, chunk]));
        }
        if (detach) finish();
      };
      const resize = () => {
        const frame = Buffer.alloc(8);
        frame.writeInt16LE(Math.max(5, Math.min(600, stdout.columns || 120)), 4);
        frame.writeInt16LE(Math.max(5, Math.min(300, stdout.rows || 30)), 6);
        send(frame);
      };
      const abort = () => finish();
      const resumeOutput = () => { if (!closed) socket.resume(); };
      const timer = setTimeout(() => finish(new Error("Developer ещё не готов или уже подключён.")), 2500);
      const data = (chunk: Buffer) => {
        if (closed) return;
        if (suspended) return output(chunk);
        received = Buffer.concat([received, chunk]);
        if (received.length < 4) return;
        if (received.readUInt32LE() !== pid) return finish(new Error("Не совпал PID хоста Developer."));
        clearTimeout(timer);
        try {
          tui.stop({ preserveScreen: true });
          suspended = true;
          stdin.setRawMode(true);
          // Keep the child screen out of the parent's scrollback. The child
          // renderer is already in fullscreen; enable the local input modes.
          stdout.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[?25l\x1b[?7l\x1b[?2004h\x1b[?1000h\x1b[?1002h\x1b[?1006h");
          stdin.on("data", input); stdin.resume(); stdout.on("resize", resize); stdout.on("drain", resumeOutput);
          resize();
          if (received.length > 4) output(received.subarray(4));
          received = Buffer.alloc(0);
        } catch (error) { finish(error as Error); }
      };
      socket.on("data", data);
      socket.on("error", () => finish(new Error("Канал Developer занят или недоступен.")));
      socket.on("close", () => finish(suspended ? undefined : new Error("Developer уже подключён или завершился.")));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) queueMicrotask(abort);
      return {
        render: () => ["Подключение к Developer… Ctrl+] — назад"],
        invalidate() {},
        dispose() {
          closed = true;
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          stdin.off("data", input); stdout.off("resize", resize); stdout.off("drain", resumeOutput);
          socket.destroy();
          if (suspended) {
            stdin.pause(); stdin.setRawMode(false);
            stdout.write("\x1b[?2026l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1004l\x1b[?2004l\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l");
            tui.start(); tui.requestRender(true);
          }
          if (failure && !signal.aborted) ctx.ui.notify(failure.message, "warning");
        },
      };
    });
  } finally { socket.destroy(); }
}
