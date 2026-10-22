"""Conservative estimates from Siso's dry-run and local compilation history."""
import re
import shlex


def timings(out):
    result = {}
    try:
        for line in (out / '.ninja_log').read_text().splitlines():
            columns = line.split('\t')
            if len(columns) >= 5:
                result[columns[3].removeprefix('./')] = max(0, (int(columns[1]) - int(columns[0])) / 1000)
    except FileNotFoundError:
        pass
    return result


def estimate(output, history, budget):
    if re.search(r'Regenerating ninja files|--regeneration|\bgn(?:\s+--\S+)*\s+gen\b', output, re.I):
        raise RuntimeError('Build preview still requires build-file regeneration; no clean build can be confirmed. Run app again.')
    match = re.search(r'Build Succeeded: (\d+) steps', output)
    if not match:
        raise RuntimeError('Build preview did not complete. See the preview log; no compilation started.')
    count = int(match[1])
    if not count and any(line.startswith(('../../', 'TOOL_VERSION=', 'python3 ', 'python '))
                         for line in output.splitlines()):
        raise RuntimeError('Build preview reported zero steps but contains pending commands; no clean build can be confirmed.')
    if not count:
        return {'steps': 0, 'compiles': 0, 'seconds': 0, 'fast': True}
    commands = [line for line in output.splitlines()
                if line.startswith(('../../', 'TOOL_VERSION=', 'python3 ', 'python '))]
    seconds, compiles, broad = 45, 0, False  # Reserve for relinking/packaging not propagated by dry-run.
    for command in commands:
        args = shlex.split(command)
        target = args[args.index('-o') + 1] if '-o' in args else None
        if '-c' in args and target:
            compiles += 1
            seconds += max(10, history.get(target.removeprefix('./'), 20)) * 1.5
        else:
            seconds += 15
        if target and target.endswith(('.pcm', '.pch')):
            broad = True
        if any(term in command for term in ('gn gen', 'generate_bindings.py', 'rustc', 'build/rust')):
            broad = True
    fast = (len(commands) == count and count <= 60 and compiles <= 12 and
            not broad and seconds <= budget)
    return {'steps': count, 'compiles': compiles, 'seconds': round(seconds) if len(commands) == count and not broad else None, 'fast': fast}
