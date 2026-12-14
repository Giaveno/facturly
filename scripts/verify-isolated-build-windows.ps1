[CmdletBinding()]
param([switch] $Probe, [switch] $Build)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($Probe.IsPresent -eq $Build.IsPresent) { throw 'Specify exactly one of -Probe or -Build.' }
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion -lt [version]'5.1' -or
    [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
    throw 'This launcher requires x64 Windows PowerShell 5.1.'
}

function Test-SamePath([string] $Left, [string] $Right) {
    return [string]::Equals($Left, $Right, [StringComparison]::OrdinalIgnoreCase)
}

function Assert-PlainPath([string] $Path, [bool] $Directory) {
    if ($Path -notmatch '^[A-Za-z]:\\' -or -not (Test-SamePath $Path ([IO.Path]::GetFullPath($Path)))) {
        throw "Not an absolute canonical path: $Path"
    }
    $current = $Path
    $mustBeDirectory = $Directory
    while ($null -ne $current) {
        $entry = Get-Item -LiteralPath $current -Force
        if ($entry -isnot [IO.FileSystemInfo] -or $entry.PSIsContainer -ne $mustBeDirectory -or
            ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            -not (Test-SamePath $current $entry.FullName)) { throw "Not a plain path: $current" }
        $mustBeDirectory = $true
        $current = [IO.Path]::GetDirectoryName($current)
    }
}

if ((Get-Location).Provider.Name -ne 'FileSystem') { throw 'Use the repository filesystem location.' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not (Test-SamePath (Get-Location).ProviderPath $root)) { throw 'Run from the repository root.' }
$system32 = [Environment]::SystemDirectory
$systemRoot = [IO.Path]::GetDirectoryName($system32)
if (-not (Test-SamePath ([IO.Path]::GetFileName($system32)) 'System32')) { throw 'Unexpected Windows system directory.' }
$node = 'C:\Program Files\nodejs\node.exe'
$git = 'C:\Program Files\Git\mingw64\bin\git.exe'
$commandInterpreter = Join-Path $system32 'cmd.exe'
$helper = Join-Path $root 'scripts\verify-isolated-build.mjs'
$results = Join-Path $root 'test-results'
foreach ($path in @($node, $git, $commandInterpreter, $helper, $PSCommandPath)) { Assert-PlainPath $path $false }
foreach ($path in @($root, $system32, $results, (Join-Path $root '.git'))) { Assert-PlainPath $path $true }

function Assert-GitIgnored([string] $Path) {
    $prefix = $root + '\'
    if (-not $Path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Evidence path is outside the repository.' }
    $relative = $Path.Substring($prefix.Length).Replace('\', '/')
    if ($relative -notmatch '^test-results(?:/[a-zA-Z0-9_.-]+)+$' -or $relative -match '(?:^|/)\.{1,2}(?:/|$)') {
        throw "Unexpected evidence path: $relative"
    }
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $git
    $start.Arguments = "--no-pager -c core.excludesFile=NUL check-ignore --no-index -q -- $relative"
    $start.WorkingDirectory = $root
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.EnvironmentVariables.Clear()
    $start.EnvironmentVariables['SystemRoot'] = $systemRoot
    $start.EnvironmentVariables['WINDIR'] = $systemRoot
    $start.EnvironmentVariables['PATH'] = [IO.Path]::GetDirectoryName($git) + ';' + $system32
    $start.EnvironmentVariables['GIT_CONFIG_NOSYSTEM'] = '1'
    $start.EnvironmentVariables['GIT_CONFIG_GLOBAL'] = 'NUL'
    $start.EnvironmentVariables['GIT_OPTIONAL_LOCKS'] = '0'
    $process = [Diagnostics.Process]::Start($start)
    if ($null -eq $process) { throw 'Git ignore verification could not be started.' }
    try {
        if (-not $process.WaitForExit(5000)) {
            try { $process.Kill() } catch { if (-not $process.HasExited) { throw } }
            if (-not $process.WaitForExit(5000)) { throw 'Git ignore verification did not stop.' }
            throw 'Git ignore verification timed out.'
        }
        if ($process.ExitCode -ne 0) { throw "Path is not verified as Git-ignored: $relative" }
    } finally { $process.Dispose() }
}

function New-OwnedDirectory([string] $Parent, [string] $Name) {
    Assert-PlainPath $Parent $true
    $candidate = Join-Path $Parent $Name
    Assert-GitIgnored $candidate
    [void](New-Item -ItemType Directory -Path $candidate -ErrorAction Stop)
    Assert-PlainPath $candidate $true
    return $candidate
}

function Write-NewText([string] $Path, [string] $Content) {
    Assert-PlainPath ([IO.Path]::GetDirectoryName($Path)) $true
    Assert-GitIgnored $Path
    $file = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes($Content)
        $file.Write($bytes, 0, $bytes.Length)
    } finally { $file.Dispose() }
}

$runId = [guid]::NewGuid().ToString('N')
$evidence = New-OwnedDirectory $results "t3-evidence-$runId"
$compilerTemp = New-OwnedDirectory $evidence 'compiler-temp'
Write-Output "FACTURLY_T3_EVIDENCE=$evidence"

$interop = @'
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Facturly.IsolatedBuild {
    public static class WindowsJob {
        private const uint KillOnClose = 0x2000;
        private const uint CreateFlags = 0x4 | 0x400 | 0x80000 | 0x08000000;
        private const uint WaitTimeout = 258;
        private const int AccountingClass = 1;
        private const int LimitsClass = 9;
        private static readonly IntPtr InvalidHandle = new IntPtr(-1);

        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimits {
            public long ProcessTime, JobTime;
            public uint Flags;
            public UIntPtr MinWorkingSet, MaxWorkingSet;
            public uint ActiveLimit;
            public UIntPtr Affinity;
            public uint Priority, Scheduling;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct IoCounters {
            public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct Limits {
            public BasicLimits Basic;
            public IoCounters Io;
            public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct Accounting {
            public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
            public uint PageFaults, Total, Active, Terminated;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct SecurityAttributes {
            public int Size;
            public IntPtr Descriptor;
            [MarshalAs(UnmanagedType.Bool)] public bool Inherit;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct Startup {
            public uint Size;
            public IntPtr Reserved, Desktop, Title;
            public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
            public ushort Show, ReservedSize;
            public IntPtr ReservedData, Input, Output, Error;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct StartupEx {
            public Startup Startup;
            public IntPtr Attributes;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessHandles {
            public IntPtr Process, Thread;
            public uint ProcessId, ThreadId;
        }

        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern IntPtr CreateJobObjectW(IntPtr security, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr job, int info, ref Limits limits, uint size);
        [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "QueryInformationJobObject")]
        private static extern bool QueryLimits(IntPtr job, int info, out Limits limits, uint size, IntPtr returnLength);
        [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "QueryInformationJobObject")]
        private static extern bool QueryAccounting(IntPtr job, int info, out Accounting accounting, uint size, IntPtr returnLength);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateJobObject(IntPtr job, uint code);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateProcess(IntPtr process, uint code);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref UIntPtr size);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, UIntPtr attribute,
            IntPtr value, UIntPtr size, IntPtr previous, IntPtr returnSize);
        [DllImport("kernel32.dll")]
        private static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CreatePipe(out IntPtr readPipe, out IntPtr writePipe, ref SecurityAttributes security, uint size);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern IntPtr CreateFileW(string path, uint access, uint share, ref SecurityAttributes security,
            uint disposition, uint attributes, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool CreateProcessW(string app, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity,
            bool inheritHandles, uint flags, IntPtr environment, string cwd, ref StartupEx startup, out ProcessHandles process);

        public sealed class Result {
            public string Status = "supervisor_error";
            public string Error;
            public bool Started, Assigned, Resumed, DeadlineExpired, ForcedTermination, ConfirmedZero;
            public uint? RootExitCode, ActiveProcesses, TotalProcesses;
            public long ElapsedMilliseconds;
        }

        private static Exception NativeError(string operation) {
            return new Win32Exception(Marshal.GetLastWin32Error(), operation);
        }

        private static void Require(bool ok, string operation) {
            if (!ok) throw NativeError(operation);
        }

        private static void Close(IntPtr handle) {
            if (handle != IntPtr.Zero && handle != InvalidHandle) CloseHandle(handle);
        }

        private static string QuoteToken(string token) {
            if (token.IndexOfAny(new char[] { '"', '\0', '\r', '\n' }) >= 0 || token.EndsWith("\\", StringComparison.Ordinal))
                throw new ArgumentException("Invalid fixed command argument.");
            return "\"" + token + "\"";
        }

        private static void Observe(IntPtr job, Result result) {
            Accounting accounting;
            Require(QueryAccounting(job, AccountingClass, out accounting, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero),
                "QueryInformationJobObject accounting");
            result.ActiveProcesses = accounting.Active;
            result.TotalProcesses = accounting.Total;
            result.ConfirmedZero = accounting.Active == 0;
        }

        private static void StopAndConfirm(IntPtr job, ref ProcessHandles child, Result result, uint code) {
            result.ForcedTermination = true;
            Require(TerminateJobObject(job, code), "TerminateJobObject");
            var wait = Stopwatch.StartNew();
            RecordStoppedRootAndRelease(ref child, result, 5000);
            do {
                Observe(job, result);
                if (result.ConfirmedZero) return;
                Thread.Sleep(25);
            } while (wait.ElapsedMilliseconds < 5000);
            throw new TimeoutException("The job did not confirm zero active processes after termination.");
        }

        private static void RecordStoppedRootAndRelease(ref ProcessHandles child, Result result, uint milliseconds) {
            if (child.Process == IntPtr.Zero) return;
            uint status = WaitForSingleObject(child.Process, milliseconds);
            if (status == WaitTimeout) throw new TimeoutException("The root process stop was not confirmed.");
            Require(status == 0, "Wait for stopped root process");
            uint code;
            Require(GetExitCodeProcess(child.Process, out code), "GetExitCodeProcess");
            result.RootExitCode = code;
            if (child.Thread != IntPtr.Zero) {
                Require(CloseHandle(child.Thread), "Release root thread handle");
                child.Thread = IntPtr.Zero;
            }
            Require(CloseHandle(child.Process), "Release root process handle");
            child.Process = IntPtr.Zero;
        }

        public static Result Run(string executable, string script, string mode, string cwd, string[] environment,
            string stdout, string stderr, uint milliseconds) {
            var result = new Result();
            var clock = Stopwatch.StartNew();
            var job = IntPtr.Zero;
            var output = IntPtr.Zero;
            var error = IntPtr.Zero;
            var input = IntPtr.Zero;
            var pipeWriter = IntPtr.Zero;
            var attributeList = IntPtr.Zero;
            var handles = IntPtr.Zero;
            var environmentBlock = IntPtr.Zero;
            var attributeInitialized = false;
            var child = new ProcessHandles();
            try {
                var command = new StringBuilder(QuoteToken(executable) + " " + QuoteToken(script) +
                    (mode.Length == 0 ? "" : " " + QuoteToken(mode)));
                job = CreateJobObjectW(IntPtr.Zero, null);
                Require(job != IntPtr.Zero, "CreateJobObjectW");
                var limits = new Limits();
                limits.Basic.Flags = KillOnClose;
                uint limitsSize = (uint)Marshal.SizeOf(typeof(Limits));
                Require(SetInformationJobObject(job, LimitsClass, ref limits, limitsSize), "SetInformationJobObject limits");
                Require(QueryLimits(job, LimitsClass, out limits, limitsSize, IntPtr.Zero), "QueryInformationJobObject limits");
                if (limits.Basic.Flags != KillOnClose) throw new InvalidOperationException("Unexpected job limits.");

                var security = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)), Inherit = true };
                Require(CreatePipe(out input, out pipeWriter, ref security, 0), "CreatePipe for EOF stdin");
                Require(CloseHandle(pipeWriter), "Close stdin writer");
                pipeWriter = IntPtr.Zero;
                output = CreateFileW(stdout, 0x40000000, 1, ref security, 1, 0x80, IntPtr.Zero);
                Require(output != InvalidHandle, "Create exclusive stdout log");
                error = CreateFileW(stderr, 0x40000000, 1, ref security, 1, 0x80, IntPtr.Zero);
                Require(error != InvalidHandle, "Create exclusive stderr log");

                var attributesSize = UIntPtr.Zero;
                bool sized = InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attributesSize);
                if (sized || Marshal.GetLastWin32Error() != 122 || attributesSize == UIntPtr.Zero)
                    throw new InvalidOperationException("Could not size the handle attribute list.");
                attributeList = Marshal.AllocHGlobal(checked((int)attributesSize.ToUInt64()));
                Require(InitializeProcThreadAttributeList(attributeList, 1, 0, ref attributesSize), "Initialize handle attribute list");
                attributeInitialized = true;
                var inherited = new IntPtr[] { input, output, error };
                handles = Marshal.AllocHGlobal(IntPtr.Size * inherited.Length);
                Marshal.Copy(inherited, 0, handles, inherited.Length);
                Require(UpdateProcThreadAttribute(attributeList, 0, new UIntPtr(0x20002u), handles,
                    new UIntPtr((uint)(IntPtr.Size * inherited.Length)), IntPtr.Zero, IntPtr.Zero), "Limit inherited handles");

                var startup = new StartupEx();
                startup.Startup.Size = (uint)Marshal.SizeOf(typeof(StartupEx));
                startup.Startup.Flags = 0x100;
                startup.Startup.Input = input;
                startup.Startup.Output = output;
                startup.Startup.Error = error;
                startup.Attributes = attributeList;
                Array.Sort(environment, StringComparer.OrdinalIgnoreCase);
                var envBytes = Encoding.Unicode.GetBytes(String.Join("\0", environment) + "\0\0");
                environmentBlock = Marshal.AllocHGlobal(envBytes.Length);
                Marshal.Copy(envBytes, 0, environmentBlock, envBytes.Length);
                Require(CreateProcessW(executable, command, IntPtr.Zero, IntPtr.Zero, true, CreateFlags, environmentBlock,
                    cwd, ref startup, out child), "CreateProcessW suspended");
                result.Started = true;
                Require(AssignProcessToJobObject(job, child.Process), "Assign suspended process to job");
                result.Assigned = true;
                bool member;
                Require(IsProcessInJob(child.Process, job, out member), "Verify job membership");
                if (!member) throw new InvalidOperationException("Suspended process is not in the job.");

                long remaining = milliseconds - clock.ElapsedMilliseconds;
                if (remaining <= 0) {
                    result.DeadlineExpired = true;
                    StopAndConfirm(job, ref child, result, 124);
                    result.Status = "timeout";
                } else {
                    uint previousCount = ResumeThread(child.Thread);
                    if (previousCount == UInt32.MaxValue) throw NativeError("Resume assigned process");
                    if (previousCount != 1) throw new InvalidOperationException("Unexpected suspended thread state.");
                    result.Resumed = true;
                    remaining = Math.Max(0, milliseconds - clock.ElapsedMilliseconds);
                    uint wait = WaitForSingleObject(child.Process, (uint)remaining);
                    if (wait == WaitTimeout) {
                        result.DeadlineExpired = true;
                        StopAndConfirm(job, ref child, result, 124);
                        result.Status = "timeout";
                    } else if (wait == 0) {
                        RecordStoppedRootAndRelease(ref child, result, 0);
                        Observe(job, result);
                        if (!result.ConfirmedZero) {
                            StopAndConfirm(job, ref child, result, 125);
                            result.Status = "leftover_processes";
                        } else { result.Status = "exited"; }
                    } else { throw NativeError("Wait for root process"); }
                }
            } catch (Exception failure) {
                result.Status = "supervisor_error";
                var native = failure as Win32Exception;
                result.Error = failure.Message + (native == null ? "" : " (Win32 " + native.NativeErrorCode + ")");
                if (result.Started) {
                    try {
                        if (result.Assigned && !result.ConfirmedZero && !result.ForcedTermination)
                            StopAndConfirm(job, ref child, result, 125);
                        if (!result.Assigned) {
                            // No code was resumed, so only the returned process handle is needed.
                            if (WaitForSingleObject(child.Process, 0) != 0) Require(TerminateProcess(child.Process, 125), "Terminate unassigned root");
                            RecordStoppedRootAndRelease(ref child, result, 5000);
                        }
                    } catch (Exception stopFailure) { result.Error += "; " + stopFailure.Message; }
                }
            } finally {
                // Last close is a fallback, not accounting evidence. No launch handles are inherited except stdio.
                Close(job);
                Close(child.Thread);
                Close(child.Process);
                Close(pipeWriter);
                Close(input);
                Close(output);
                Close(error);
                if (attributeInitialized) DeleteProcThreadAttributeList(attributeList);
                Marshal.FreeHGlobal(attributeList);
                Marshal.FreeHGlobal(handles);
                Marshal.FreeHGlobal(environmentBlock);
                result.ElapsedMilliseconds = clock.ElapsedMilliseconds;
            }
            return result;
        }
    }
}
'@

$tempKeys = @('TEMP', 'TMP', 'TMPDIR')
$previousTemp = @{}
foreach ($key in $tempKeys) { $previousTemp[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
try {
    foreach ($key in $tempKeys) { [Environment]::SetEnvironmentVariable($key, $compilerTemp, 'Process') }
    Add-Type -Language CSharp -TypeDefinition $interop -ErrorAction Stop
} finally {
    foreach ($key in $tempKeys) { [Environment]::SetEnvironmentVariable($key, $previousTemp[$key], 'Process') }
}

function Invoke-Contained([string] $Script, [string] $Mode, [string] $Label, [string] $Temp, [uint32] $Deadline) {
    foreach ($path in @($root, $evidence, $Temp, $system32)) { Assert-PlainPath $path $true }
    foreach ($path in @($node, $Script)) { Assert-PlainPath $path $false }
    if (@(Get-ChildItem -LiteralPath $Temp -Force).Count -ne 0) { throw 'Node temporary directory is not empty.' }
    $stdout = Join-Path $evidence "$Label.stdout.log"
    $stderr = Join-Path $evidence "$Label.stderr.log"
    $resultPath = Join-Path $evidence "$Label.result.json"
    foreach ($path in @($stdout, $stderr, $resultPath)) { Assert-GitIgnored $path }
    $pathValue = [IO.Path]::GetDirectoryName($node) + ';' + (Join-Path $systemRoot 'System32')
    [string[]] $allowedEnvironment = @(
        "TEMP=$Temp", "TMP=$Temp", "TMPDIR=$Temp", "SystemRoot=$systemRoot", "WINDIR=$systemRoot",
        "ComSpec=$commandInterpreter", "PATH=$pathValue", 'FACTURLY_BUILD_JOB_ASSIGNED=1'
    )
    $result = [Facturly.IsolatedBuild.WindowsJob]::Run($node, $Script, $Mode, $root, $allowedEnvironment, $stdout, $stderr, $Deadline)
    $json = $result | ConvertTo-Json -Compress
    Write-NewText $resultPath $json
    Write-Host "FACTURLY_T3_$($Label.ToUpperInvariant())=$json"
    return $result
}

$probeScript = Join-Path $evidence 'probe.cjs'
Write-NewText $probeScript @'
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const expected = ['COMSPEC', 'FACTURLY_BUILD_JOB_ASSIGNED', 'PATH', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'WINDIR'];
assert.deepEqual(Object.keys(process.env).map((key) => key.toUpperCase()).sort(), expected);
assert.equal(process.env.FACTURLY_BUILD_JOB_ASSIGNED, '1');
assert.equal(process.env.TEMP, require('node:os').tmpdir());
const mode = process.argv[2];
assert.ok(['normal', 'timeout', 'orphan'].includes(mode));
const code = 'process.stdout.write("FACTURLY_T3_WORKER_READY\\n");' +
  (mode === 'normal' ? '' : 'setInterval(() => {}, 1000);');
const child = spawn(process.execPath, ['-e', code], {
  windowsHide: true,
  // A separate console group must survive the probe root's exit long enough
  // to test the job's descendant cleanup rather than console teardown.
  detached: mode === 'orphan',
  stdio: ['ignore', mode === 'orphan' ? 'pipe' : 'inherit', 'inherit'],
});
child.once('error', () => { process.exitCode = 2; });
child.once('exit', (status) => { if (status !== 0 || mode !== 'normal') process.exitCode = 2; });
if (mode === 'orphan') {
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk.toString();
    if (output.includes('FACTURLY_T3_WORKER_READY\n')) process.stdout.write(output, () => process.exit(0));
  });
}
'@

foreach ($mode in @('normal', 'timeout', 'orphan')) {
    $probeTemp = New-OwnedDirectory $results "t3-probe-$mode-$runId"
    $label = "probe-$mode"
    $deadline = if ($mode -eq 'normal') { 10000 } else { 3000 }
    $result = Invoke-Contained $probeScript $mode $label $probeTemp $deadline
    $worker = $false
    $log = Join-Path $evidence "$label.stdout.log"
    if (Test-Path -LiteralPath $log -PathType Leaf) {
        Assert-PlainPath $log $false
        $worker = [IO.File]::ReadAllText($log).Contains('FACTURLY_T3_WORKER_READY')
    }
    if (-not ($result.Assigned -and $result.Resumed -and $result.ConfirmedZero -and
              $result.ActiveProcesses -eq 0 -and $result.TotalProcesses -ge 2 -and $worker)) {
        throw "The $mode probe did not prove process-tree containment. No build was started."
    }
    if (($mode -eq 'normal' -and ($result.Status -ne 'exited' -or $result.RootExitCode -ne 0 -or $result.ForcedTermination)) -or
        ($mode -eq 'timeout' -and ($result.Status -ne 'timeout' -or $result.RootExitCode -ne 124 -or
                                  -not $result.ForcedTermination -or -not $result.DeadlineExpired)) -or
        ($mode -eq 'orphan' -and ($result.Status -ne 'leftover_processes' -or $result.RootExitCode -ne 0 -or
                                 -not $result.ForcedTermination -or $result.DeadlineExpired))) {
        throw "The $mode probe did not produce the expected outcome. No build was started."
    }
}
Write-Output 'FACTURLY_T3_PROBES_PASSED'
if ($Build) {
    $buildTemp = New-OwnedDirectory $results "t3-build-$runId"
    Write-Output "FACTURLY_T3_SCRATCH=$buildTemp"
    $result = Invoke-Contained $helper '' 'build' $buildTemp 180000
    if (-not ($result.Status -eq 'exited' -and $result.Assigned -and $result.Resumed -and $result.RootExitCode -eq 0 -and
              $result.ConfirmedZero -and $result.ActiveProcesses -eq 0 -and -not $result.ForcedTermination -and -not $result.DeadlineExpired)) {
        throw 'The isolated build did not finish successfully with verified process-tree containment. See the retained evidence.'
    }
    Write-Output 'FACTURLY_T3_BUILD_PASSED'
}
