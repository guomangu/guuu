import subprocess, sys

def command(args, timeout=60):
    p = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=True)
    return p.stdout.strip()

cid, other = sys.argv[1:3]
if command(['podman', 'inspect', '--format', '{{.State.Running}}', other]) != 'false':
    raise SystemExit('Un autre serveur utilise le volume.')
state = command(['podman', 'inspect', '--format', '{{.State.Running}}', cid])
if state == 'false':
    command(['podman', 'start', cid])
limits = command(['podman', 'exec', cid, 'cat', '/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory.swap.max', '/sys/fs/cgroup/cpu.max']).splitlines()
if len(limits) != 3 or int(limits[0]) != 575668224 or int(limits[1]) != 0:
    raise SystemExit('Limites mémoire inattendues.')
quota, period = map(int, limits[2].split())
if not 0 < quota / period <= 2:
    raise SystemExit('Limite CPU inattendue.')
print('Peergos démarré, limites vérifiées.', flush=True)
p = subprocess.run(['podman', 'wait', cid], capture_output=True, text=True)
raise SystemExit(p.returncode or int(p.stdout.strip()))
