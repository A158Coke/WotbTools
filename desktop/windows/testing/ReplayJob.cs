using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;

// One anonymous, non-inheritable job per run. The supervisor and this helper stay outside.
public static class ReplayJob {
    [StructLayout(LayoutKind.Sequential)]
    struct Startup {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, Width, Height, XChars, YChars, Fill, Flags;
        public short Show, ReservedSize;
        public IntPtr ReservedBytes, In, Out, Error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Info { public IntPtr Process, Thread; public int Id, ThreadId; }

    [StructLayout(LayoutKind.Sequential)]
    struct Limits {
        public long UserTime, JobTime;
        public uint Flags;
        public UIntPtr MinSet, MaxSet;
        public uint Active;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }
    [DllImport("kernel32", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits data, int size);
    [DllImport("kernel32", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr data, int size, IntPtr length);
    [DllImport("kernel32", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CreateProcessW(string file, StringBuilder args,
        IntPtr processSecurity, IntPtr threadSecurity, bool inherit, uint flags, IntPtr env, string cwd, ref Startup startup, out Info info);
    [DllImport("kernel32", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32")] static extern bool TerminateProcess(IntPtr process, uint exitCode);
    [DllImport("kernel32")] public static extern bool CloseHandle(IntPtr handle);

    public static IntPtr Create() {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        var limits = new Limits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) return job;
        var error = new Win32Exception();
        CloseHandle(job);
        throw error;
    }

    public static int Start(IntPtr job, string exe, string[] args) {
        var command = new StringBuilder("\"" + exe + "\"");
        foreach (string arg in args) {
            if (arg.Contains("\"") || arg.EndsWith("\\")) throw new ArgumentException("Invalid file argument");
            command.Append(" \"").Append(arg).Append("\"");
        }
        var startup = new Startup();
        startup.Size = Marshal.SizeOf(startup);
        Info info;
        // CREATE_NO_WINDOW | CREATE_SUSPENDED. No inherited stdio, job or owner handles.
        if (!CreateProcessW(exe, command, IntPtr.Zero, IntPtr.Zero, false, 0x08000004, IntPtr.Zero, null,
                            ref startup, out info)) throw new Win32Exception();
        try {
            if (!AssignProcessToJobObject(job, info.Process) || ResumeThread(info.Thread) == uint.MaxValue)
                throw new Win32Exception();
            return info.Id;
        } catch {
            TerminateProcess(info.Process, 2);
            throw;
        } finally {
            CloseHandle(info.Thread);
            CloseHandle(info.Process);
        }
    }

    // The sampler is a member, so NULL selects the immediate job without transferring its handle.
    public static int[] Members() {
        const int capacity = 8 + 1024 * 8;
        var data = Marshal.AllocHGlobal(capacity);
        try {
            if (!QueryInformationJobObject(IntPtr.Zero, 3, data, capacity, IntPtr.Zero)) throw new Win32Exception();
            int count = Marshal.ReadInt32(data, 4);
            if (count != Marshal.ReadInt32(data)) throw new InvalidOperationException("incomplete-topology");
            int[] ids = new int[count];
            for (int i = 0; i < count; ++i) ids[i] = Marshal.ReadIntPtr(data, 8 + i * IntPtr.Size).ToInt32();
            Array.Sort(ids);
            return ids;
        } finally { Marshal.FreeHGlobal(data); }
    }

    public static Task<string> WatchPipe() {
        return Task.Factory.StartNew(() => Console.ReadLine());
    }
}
