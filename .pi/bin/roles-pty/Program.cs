using System.Buffers.Binary;
using System.ComponentModel;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Microsoft.Win32.SafeHandles;

// One worker, one private local pipe and one client at a time. No terminal
// history is persisted here. Pipe disconnect never terminates the worker.
internal static class Program
{
    static int Main(string[] args)
    {
        if (args.Length < 3 || !Guid.TryParseExact(args[1], "D", out _)) return 2;
        var folder = args[0];
        object result;
        int code;
        try { code = Run(folder, args[1], args[2..]); result = new { code }; }
        catch (Exception error) { Console.Error.WriteLine(error); code = 1; result = new { error = error.Message }; }
        try { Publish(folder, "exit.json", result); }
        catch (Exception error) { Console.Error.WriteLine(error); }
        return code;
    }

    static void Publish(string folder, string name, object data)
    {
        var target = Path.Combine(folder, name);
        File.WriteAllText(target + ".pty-next", JsonSerializer.Serialize(data));
        File.Move(target + ".pty-next", target, overwrite: false);
    }

    static int Run(string folder, string token, string[] command)
    {
        Check(CreatePipe(out var consoleIn, out var write, IntPtr.Zero, 0));
        using var input = consoleIn;
        using var toConsole = new FileStream(write, FileAccess.Write, 1);
        Check(CreatePipe(out var read, out var consoleOut, IntPtr.Zero, 0));
        using var output = consoleOut;
        using var fromConsole = new FileStream(read, FileAccess.Read);
        CheckHResult(CreatePseudoConsole(new Coord(120, 30), input, output, 0, out var pty));
        input.Dispose(); output.Dispose();
        var relay = new Relay(fromConsole, toConsole, pty, folder, token);
        var drain = Task.Factory.StartNew(relay.Drain, TaskCreationOptions.LongRunning);
        try
        {
            using var job = CreateJobObjectW(IntPtr.Zero, null);
            Check(!job.IsInvalid);
            var limits = new JobLimits { Basic = new BasicLimits { Flags = 0x2000 } }; // KILL_ON_JOB_CLOSE
            Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf<JobLimits>()));
            var info = Start(pty, job, command);
            using var child = new SafeFileHandle(info.Process, true);
            using var thread = new SafeFileHandle(info.Thread, true);
            try
            {
                Check(GetProcessTimes(child, out var started, out _, out _, out _));
                Publish(folder, "pty-child.json", new { hostPid = Environment.ProcessId, pid = info.Pid, startFileTime = started.ToString(System.Globalization.CultureInfo.InvariantCulture) });
                _ = relay.Listen();
                Check(ResumeThread(thread) != uint.MaxValue);
                Check(WaitForSingleObject(child, uint.MaxValue) == 0);
                Check(GetExitCodeProcess(child, out var exit));
                return (int)exit;
            }
            finally
            {
                job.Dispose(); // Terminate descendants and any worker left by a startup failure.
                WaitForSingleObject(child, uint.MaxValue);
            }
        }
        finally
        {
            relay.Stop();
            // On older ConPTY builds ClosePseudoConsole waits for the output pipe to drain.
            ClosePseudoConsole(pty);
            drain.Wait(TimeSpan.FromSeconds(2));
        }
    }

    sealed class Relay
    {
        readonly FileStream output, input;
        readonly IntPtr pty;
        readonly string folder, token;
        public Relay(FileStream output, FileStream input, IntPtr pty, string folder, string token)
        {
            this.output = output; this.input = input; this.pty = pty; this.folder = folder; this.token = token;
        }
        readonly CancellationTokenSource stop = new();
        volatile Channel<byte[]>? active;
        int generation;
        public void Stop() => stop.Cancel();

        public void Drain()
        {
            var bytes = new byte[8192];
            try
            {
                for (int n; (n = output.Read(bytes, 0, bytes.Length)) > 0;)
                {
                    var peer = active;
                    // A stalled client is disconnected instead of blocking ConPTY.
                    if (peer != null && !peer.Writer.TryWrite(bytes.AsSpan(0, n).ToArray())) peer.Writer.TryComplete();
                }
            }
            catch (IOException) { }
            finally { Stop(); }
        }

        public async Task Listen()
        {
            try
            {
                while (!stop.IsCancellationRequested)
                {
                    using var pipe = new NamedPipeServerStream("pi-roles-pty-" + token, PipeDirection.InOut, 1,
                        PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                    await pipe.WaitForConnectionAsync(stop.Token);
                    using var peer = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
                    var queue = Channel.CreateBounded<byte[]>(64);
                    Task send = Task.CompletedTask, receive = Task.CompletedTask;
                    try
                    {
                        await pipe.WriteAsync(BitConverter.GetBytes(Environment.ProcessId), peer.Token);
                        active = queue;
                        send = Send(pipe, queue, peer.Token);
                        receive = Receive(pipe, peer.Token);
                        var first = await Task.WhenAny(send, receive);
                        await first;
                    }
                    catch (IOException) { /* Client disconnected. */ }
                    finally
                    {
                        active = null;
                        peer.Cancel();
                        try { await Task.WhenAll(send, receive); }
                        catch (Exception ex) when (ex is OperationCanceledException or IOException) { }
                    }
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
            catch (Exception error) { Console.Error.WriteLine(error); }
        }

        static async Task Send(Stream pipe, Channel<byte[]> queue, CancellationToken cancel)
        {
            await foreach (var chunk in queue.Reader.ReadAllAsync(cancel)) await pipe.WriteAsync(chunk, cancel);
        }

        async Task Receive(Stream pipe, CancellationToken cancel)
        {
            var header = new byte[4];
            while (true)
            {
                await Exact(pipe, header, cancel);
                var size = BinaryPrimitives.ReadInt32LittleEndian(header);
                if (size == 0)
                {
                    await Exact(pipe, header, cancel);
                    var cols = BinaryPrimitives.ReadInt16LittleEndian(header);
                    var rows = BinaryPrimitives.ReadInt16LittleEndian(header.AsSpan(2));
                    if (cols is < 5 or > 600 || rows is < 5 or > 300) return;
                    if (ResizePseudoConsole(pty, new Coord(cols, rows)) < 0) return;
                    File.WriteAllText(Path.Combine(folder, "pty-redraw"), (++generation).ToString());
                }
                else
                {
                    if (size is < 0 or > 65536) return;
                    var bytes = new byte[size];
                    await Exact(pipe, bytes, cancel);
                    // ConPTY requires synchronous pipe handles; don't block its independent output pump.
                    input.Write(bytes);
                }
            }
        }

        static async Task Exact(Stream pipe, byte[] bytes, CancellationToken cancel)
        {
            for (int offset = 0; offset < bytes.Length;)
            {
                var count = await pipe.ReadAsync(bytes.AsMemory(offset), cancel);
                if (count == 0) throw new EndOfStreamException();
                offset += count;
            }
        }
    }

    static ProcessInfo Start(IntPtr pty, SafeFileHandle job, string[] args)
    {
        var size = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 2, 0, ref size);
        var list = Marshal.AllocHGlobal(size);
        var jobPointer = Marshal.AllocHGlobal(IntPtr.Size);
        try
        {
            Check(InitializeProcThreadAttributeList(list, 2, 0, ref size));
            try
            {
                Marshal.WriteIntPtr(jobPointer, job.DangerousGetHandle());
                Check(UpdateProcThreadAttribute(list, 0, (IntPtr)0x20016, pty, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero));
                Check(UpdateProcThreadAttribute(list, 0, (IntPtr)0x2000D, jobPointer, (IntPtr)IntPtr.Size, IntPtr.Zero, IntPtr.Zero));
                var startup = new StartupEx { Startup = new Startup { Size = Marshal.SizeOf<StartupEx>() }, Attributes = list };
                // The hidden launcher has redirected standard handles. Leave them unset
                // during creation so Windows supplies all three from the pseudoconsole.
                int[] ids = { -10, -11, -12 };
                var saved = ids.Select(GetStdHandle).ToArray();
                try
                {
                    foreach (var id in ids) Check(SetStdHandle(id, IntPtr.Zero));
                    Check(CreateProcessW(args[0], new StringBuilder(string.Join(" ", args.Select(Quote))), IntPtr.Zero, IntPtr.Zero,
                        false, 0x80004, IntPtr.Zero, null, ref startup, out var info)); // EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED
                    return info;
                }
                finally { for (int i = 0; i < ids.Length; i++) SetStdHandle(ids[i], saved[i]); }
            }
            finally { DeleteProcThreadAttributeList(list); }
        }
        finally { Marshal.FreeHGlobal(jobPointer); Marshal.FreeHGlobal(list); }
    }

    static string Quote(string arg) => "\"" + System.Text.RegularExpressions.Regex.Replace(arg, "(\\\\*)(\"|$)",
        m => new string('\\', m.Groups[1].Length * 2 + (m.Groups[2].Length > 0 ? 1 : 0)) + m.Groups[2].Value) + "\"";
    static void Check(bool ok) { if (!ok) throw new Win32Exception(); }
    static void CheckHResult(int hr) { if (hr < 0) Marshal.ThrowExceptionForHR(hr); }

    [StructLayout(LayoutKind.Sequential)] readonly struct Coord
    {
        public readonly short X, Y;
        public Coord(short x, short y) { X = x; Y = y; }
    }
    [StructLayout(LayoutKind.Sequential)] struct Startup
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public short Show, ReservedLength;
        public IntPtr Reserved2, StdIn, StdOut, StdErr;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupEx { public Startup Startup; public IntPtr Attributes; }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr Process, Thread; public int Pid, Tid; }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWork, MaxWork;
        public uint Active;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct JobLimits
    {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }

    [DllImport("kernel32", SetLastError = true)] static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, IntPtr security, uint size);
    [DllImport("kernel32")] static extern int CreatePseudoConsole(Coord size, SafeFileHandle input, SafeFileHandle output, uint flags, out IntPtr pty);
    [DllImport("kernel32")] static extern int ResizePseudoConsole(IntPtr pty, Coord size);
    [DllImport("kernel32")] static extern void ClosePseudoConsole(IntPtr pty);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern SafeFileHandle CreateJobObjectW(IntPtr attributes, string? name);
    [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits limits, int size);
    [DllImport("kernel32", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr key, IntPtr value, IntPtr size, IntPtr previous, IntPtr retSize);
    [DllImport("kernel32")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcessW(string exe, StringBuilder cmd, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr env, string? cwd, ref StartupEx startup, out ProcessInfo info);
    [DllImport("kernel32")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32", SetLastError = true)] static extern bool SetStdHandle(int id, IntPtr handle);
    [DllImport("kernel32", SetLastError = true)] static extern uint ResumeThread(SafeFileHandle thread);
    [DllImport("kernel32", SetLastError = true)] static extern uint WaitForSingleObject(SafeFileHandle process, uint ms);
    [DllImport("kernel32", SetLastError = true)] static extern bool GetProcessTimes(SafeFileHandle process, out long created, out long exit, out long kernel, out long user);
    [DllImport("kernel32", SetLastError = true)] static extern bool GetExitCodeProcess(SafeFileHandle process, out uint code);
}
