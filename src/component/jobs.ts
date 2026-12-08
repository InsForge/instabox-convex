// Background jobs, laid out the way the instabox CLI and @insforge/instabox-sdk lay them out
// (~/.instabox/jobs/<jobId>/{cmd,pid,out,exit,boot}), so `instabox jobs ls` and `instabox jobs logs`
// see the jobs this component starts. The scripts are the SDK's (0.11.0, src/commands.ts).

const JOBS_DIR = "$HOME/.instabox/jobs";
export const JOB_NO_SUCH = "instabox-no-job";
export const JOB_UNSUPPORTED = "instabox-job-unsupported:";
export const JOB_UNSUPPORTED_EXIT = 97;
/** At most this many bytes of a job's output per read. */
export const JOB_CHUNK = 512 << 10;

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function newJobId(length = 8): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export function validJobId(jobId: string): boolean {
  return /^[a-z0-9]{1,64}$/.test(jobId);
}

const JOB_WRAPPER = `d=$1
s=
trap 's=129' HUP; trap 's=130' INT; trap 's=131' QUIT; trap 's=143' TERM
echo $$ > "$d/pid.tmp" && mv -f -- "$d/pid.tmp" "$d/pid"
g=
while IFS= read -r l; do case $l in 0::*) g=\${l#0::} ;; esac; done 2>/dev/null < '/proc/self/cgroup'
ok() { [ -n "$g" ] || return; while read -r k v; do if [ "$k" = oom_kill ]; then echo "$v"; return; fi; done 2>/dev/null < '/sys/fs/cgroup'"$g/memory.events"; }
k0=$(ok)
x=$(cat -- "$d/cmd")
c=$?
if [ -n "$s" ]; then
  c=$s
elif [ "$c" = 0 ]; then
  INSTABOX_EXEC_CMD=$x bash -c 'export -n INSTABOX_EXEC_CMD; eval "$INSTABOX_EXEC_CMD"'
  c=$?
fi
k1=$(ok)
if [[ $k0 =~ ^[0-9]+$ && $k1 =~ ^[0-9]+$ ]]; then k=$((k1-k0)); else k=-; fi
[ -n "$g" ] && echo "$k $g" > "$d/oom"
echo "$c" > "$d/exit.tmp" && mv -f -- "$d/exit.tmp" "$d/exit"
`;

const JOB_STATUS = `st() {
  if [ -s "$1/exit" ]; then echo "exited $(cat -- "$1/exit")"; return; fi
  if [ "$(cat -- "$1/boot" 2>/dev/null)" = "$(cat /proc/sys/kernel/random/boot_id)" ] &&
    p=$(cat -- "$1/pid" 2>/dev/null) && [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo running; return; fi
  if [ -s "$1/exit" ]; then echo "exited $(cat -- "$1/exit")"; else echo lost; fi
}
oo() { local k g b; b=$(cat -- "$1/boot" 2>/dev/null); if read -r k g < "$1/oom" 2>/dev/null && [ -n "$g" ] && [ -n "$b" ]; then printf ' %s %s %s' "$k" "$g" "$b"; fi; }
`;

const JOB_PREFLIGHT = `p=
command -v bash >/dev/null 2>&1 || p="$p, bash"
setsid -f true < /dev/null > /dev/null 2>&1 || p="$p, setsid -f (util-linux)"
[ "$(stat -c %s -- /dev/null 2>/dev/null)" = 0 ] || p="$p, stat -c (GNU coreutils)"
[ "$(printf abc | dd iflag=skip_bytes,count_bytes skip=1 count=1 bs=65536 status=none 2>/dev/null)" = b ] ||
  p="$p, dd iflag=skip_bytes,count_bytes (GNU coreutils)"
[ "$(printf abc | base64 -w0 2>/dev/null)" = YWJj ] || p="$p, base64 -w0 (GNU coreutils)"
if [ -n "$p" ]; then echo "${JOB_UNSUPPORTED}\${p#, }" >&2; exit ${JOB_UNSUPPORTED_EXIT}; fi
`;

const JOB_START = `${JOB_PREFLIGHT}set -e
mkdir -p -- "$J"
mkdir -- "$d"
cat > "$d/cmd"
date +%s.%N > "$d/started"
cat /proc/sys/kernel/random/boot_id > "$d/boot"
setsid -f bash -c "$W" instabox-job "$d" < /dev/null > "$d/out" 2>&1
i=0
while [ ! -s "$d/pid" ]; do
  i=$((i+1))
  if [ "$i" -gt 200 ]; then echo "the job did not start" >&2; exit 1; fi
  sleep 0.05
done
cat -- "$d/pid"
`;

const JOB_READ = `[ -d "$d" ] || { echo ${JOB_NO_SUCH}; exit 0; }
i=0
while :; do
  s=$(st "$d")
  sz=$(stat -c %s -- "$d/out" 2>/dev/null || echo 0)
  if [ "$s" != running ] || [ "$sz" -gt "$off" ] || [ "$i" -ge $((w*4)) ]; then break; fi
  sleep 0.25
  i=$((i+1))
done
case $s in "exited "*) s=$s$(oo "$d") ;; esac
echo "$s"
if [ "$max" -gt 0 ]; then
  dd if="$d/out" iflag=skip_bytes,count_bytes skip="$off" count="$max" bs=65536 status=none | base64 -w0
fi
`;

function jobScript(jobId: string, vars: Record<string, string>, script: string): string {
  let s = `J=${JOBS_DIR}\nd=$J/${shellQuote(jobId)}\n`;
  for (const k of Object.keys(vars).sort()) s += `${k}=${shellQuote(vars[k])}\n`;
  return s + JOB_STATUS + script;
}

/** The script that starts a job; the command itself goes in as stdin. Prints the job's PID. */
export function startScript(jobId: string): string {
  return jobScript(jobId, { W: JOB_WRAPPER }, JOB_START);
}

/** The script that reads a job's status and up to `max` bytes of output from `off`, waiting up to `w` seconds. */
export function readScript(jobId: string, off: number, max: number, w: number): string {
  return jobScript(jobId, { off: String(off), max: String(max), w: String(w) }, JOB_READ);
}

/** Parse what `readScript` printed. null: no such job. */
export function parseRead(stdout: string): { status: string; exitCode: number | null; base64: string } | null {
  const nl = stdout.indexOf("\n");
  const head = (nl < 0 ? stdout : stdout.slice(0, nl)).trim();
  if (head === JOB_NO_SUCH) return null;
  const rest = nl < 0 ? "" : stdout.slice(nl + 1).trim();
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(rest)) throw new Error("instabox returned job output that is not base64");
  const exited = /^exited (-?\d+)(?: \S+ \S+ \S+)?$/.exec(head);
  if (exited) return { status: "exited", exitCode: Number(exited[1]), base64: rest };
  return { status: head === "running" ? "running" : "lost", exitCode: null, base64: rest };
}
