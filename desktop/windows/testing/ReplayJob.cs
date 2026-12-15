using System;
using System.ComponentModel;
using System.Collections.Generic;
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

    // Query creation time and PROCESS_MEMORY_COUNTERS_EX on one handle
    // for the selected Job member.
    [StructLayout(LayoutKind.Sequential)]
    struct MemoryCounters {
        public uint Size, PageFaultCount;
        public UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool;
        public UIntPtr PeakNonPagedPool, NonPagedPool, Pagefile, PeakPagefile, PrivateUsage;
    }

    [DllImport("kernel32", SetLastError=true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
    [DllImport("kernel32", SetLastError=true)]
    static extern bool GetProcessTimes(IntPtr process, out long created, out long exit, out long kernel, out long user);
    [DllImport("psapi", SetLastError=true)]
    static extern bool GetProcessMemoryInfo(IntPtr process, ref MemoryCounters counters, uint size);

    public struct Usage {
        public long CreationTime, PrivateBytes, WorkingSetBytes;
    }

    public static Usage MeasureMember(int processId) {
        const uint QueryLimitedInformation = 0x1000;
        var handle = OpenProcess(QueryLimitedInformation, false, processId);
        if (handle == IntPtr.Zero) throw new Win32Exception();
        try {
            long created, exit, kernel, user;
            if (!GetProcessTimes(handle, out created, out exit, out kernel, out user)) throw new Win32Exception();
            var counters = new MemoryCounters { Size = (uint)Marshal.SizeOf(typeof(MemoryCounters)) };
            if (!GetProcessMemoryInfo(handle, ref counters, counters.Size)) throw new Win32Exception();
            return new Usage {
                CreationTime = created,
                PrivateBytes = checked((long)counters.PrivateUsage.ToUInt64()),
                WorkingSetBytes = checked((long)counters.WorkingSet.ToUInt64())
            };
        } finally { CloseHandle(handle); }
    }

    // PROCESSENTRY32W. Keep only parent edges within the supplied Job membership.
    // No process names, paths or command lines leave the snapshot.
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct ProcessEntry {
        public uint Size, Usage;
        public int Id;
        public UIntPtr DefaultHeap;
        public uint Module, Threads;
        public int ParentId, Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string File;
    }
    [DllImport("kernel32", SetLastError=true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32", SetLastError=true, ExactSpelling=true)]
    static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32", SetLastError=true, ExactSpelling=true)]
    static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);

    public static Dictionary<int, int> ParentIds(int[] members) {
        const uint SnapshotProcesses = 2;
        const int NoMoreFiles = 18;
        var parents = new Dictionary<int, int>();
        var snapshot = CreateToolhelp32Snapshot(SnapshotProcesses, 0);
        if (snapshot == new IntPtr(-1)) throw new Win32Exception();
        try {
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            if (!Process32FirstW(snapshot, ref entry)) throw new Win32Exception();
            do {
                if (Array.IndexOf(members, entry.Id) < 0) continue;
                parents.Add(entry.Id, Array.IndexOf(members, entry.ParentId) < 0 ? 0 : entry.ParentId);
            } while (Process32NextW(snapshot, ref entry));
            int error = Marshal.GetLastWin32Error();
            if (error != NoMoreFiles) throw new Win32Exception(error);
            return parents;
        } finally { CloseHandle(snapshot); }
    }

    public static Task<string> WatchPipe() {
        return Task.Factory.StartNew(() => Console.ReadLine());
    }
}
