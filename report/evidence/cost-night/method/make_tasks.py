#!/usr/bin/env python3
"""make_tasks.py [ID...]: build the task projects under tasks/ID from the pinned clones in src/.

Each task is a real library at a pinned tag with wrong lines put into function bodies. The project is a fresh
git repository of one commit (the wrong lines are in it), so the history says nothing. A task is kept only when
its tests fail with the wrong lines and pass without them; the failing tests found are named in its prompt.
"""
import json, os, re, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
PY = os.path.join(HERE, "venv", "bin", "python")
GIT = {"GIT_AUTHOR_NAME": "score", "GIT_AUTHOR_EMAIL": "score@example.invalid", "GIT_COMMITTER_NAME": "score", "GIT_COMMITTER_EMAIL": "score@example.invalid", "PATH": "/usr/bin:/bin", "HOME": HERE}

# id: repo, tag, env, test files, edits (file, right line, wrong line), kind
TASKS = {
    "idna": ("idna", "v3.10", "", ["tests/test_idna.py"], [("idna/core.py", '    if label[2:4] == "--":', '    if label[1:3] == "--":')]),
    "xmltodict": ("xmltodict", "v0.14.2", "", ["tests/test_xmltodict.py"], [("xmltodict.py", "                item[key] = [value, data]", "                item[key] = [data, value]")]),
    "toolz": ("toolz", "1.0.0", "", ["toolz/tests/test_dicttoolz.py"], [
        ("toolz/dicttoolz.py", "            dtemp.update(d)", "            dtemp.update(inner)"),
        ("toolz/dicttoolz.py", "    if len(dicts) == 1 and not isinstance(dicts[0], Mapping):\n        dicts = dicts[0]\n    factory = _get_factory(merge_with, kwargs)", "    if len(dicts) == 1 and isinstance(dicts[0], Mapping):\n        dicts = dicts[0]\n    factory = _get_factory(merge_with, kwargs)"),
    ]),
    "cachetools": ("cachetools", "v5.5.0", "PYTHONPATH=src", ["tests/test_ttl.py", "tests/test_lfu.py"], [
        ("src/cachetools/__init__.py", "        while curr is not root and not (time < curr.expires):\n            expired.append((curr.key, cache_getitem(self, curr.key)))", "        while curr is not root and not (time <= curr.expires):\n            expired.append((curr.key, cache_getitem(self, curr.key)))"),
        ("src/cachetools/__init__.py", "        if key in self:  # __missing__ may not store item\n            self.__counter[key] -= 1\n        return value\n\n    def __setitem__(self, key, value, cache_setitem=Cache.__setitem__):\n        cache_setitem(self, key, value)\n        self.__counter[key] -= 1", "        if key in self:  # __missing__ may not store item\n            self.__counter[key] += 1\n        return value\n\n    def __setitem__(self, key, value, cache_setitem=Cache.__setitem__):\n        cache_setitem(self, key, value)\n        self.__counter[key] -= 1"),
    ]),
    "tomli": ("tomli", "2.2.1", "PYTHONPATH=src", ["tests/test_data.py"], [("src/tomli/_parser.py", '    if escape_id == "\\\\U":\n        return parse_hex_char(src, pos, 8)', '    if escape_id == "\\\\U":\n        return parse_hex_char(src, pos, 4)')]),
    "sorteddict": ("python-sortedcontainers", "v2.4.0", "", ["tests/test_coverage_sorteddict.py"], [("sortedcontainers/sorteddict.py", "            self._list_remove(key)\n            return dict.pop(self, key)", "            self._list_remove(key)\n            return dict.get(self, key)")]),
    "schema": ("schema", "v0.7.7", "", ["test_schema.py"], [("schema.py", "                if self.match_count > 1 and self.only_one:\n                    break", "                if self.match_count >= 1 and self.only_one:\n                    break")]),
    "parse": ("parse", "1.20.2", "", ["-o", "addopts=", "tests/test_parse.py", "tests/test_pattern.py"], [("parse.py", "        fill = format[0]\n        align = format[1]\n        format = format[2:]", "        fill = format[0]\n        align = format[1]\n        format = format[1:]")]),
    "three": ("toolz", "1.0.0", "", ["toolz/tests/test_itertoolz.py", "toolz/tests/test_dicttoolz.py", "toolz/tests/test_functoolz.py"], [
        ("toolz/itertoolz.py", "            yield prev[:len(seq) % n]", "            yield prev[:len(seq) % n + 1]"),
        ("toolz/dicttoolz.py", "            dtemp.update(d)", "            dtemp.update(inner)"),
        ("toolz/functoolz.py", "        if len(funcs) == 1 and not callable(funcs[0]):\n            funcs = funcs[0]\n        self.funcs = tuple(funcs)", "        if len(funcs) == 1 and callable(funcs[0]):\n            funcs = funcs[0]\n        self.funcs = tuple(funcs)"),
    ]),
    "rename": ("toolz", "1.0.0", "", ["toolz/tests/test_itertoolz.py", "toolz/tests/test_curried.py", "toolz/sandbox"], [], {
        "prompt": "Rename the function `partition_all` to `chunk_all` across this project: the library, its curried namespace, the sandbox, the tests and the docs. Keep no alias under the old name. Run `%s` to confirm.",
        "check": "! grep -rn --include=*.py --include=*.rst partition_all toolz doc && %s -c 'from toolz import chunk_all; from toolz.curried import chunk_all as c; assert list(chunk_all(2, [1, 2, 3])) == [(1, 2), (3,)]'" % PY,
        "keep_tests": True,
    }),
    "far": ("python-sortedcontainers", "v2.4.0", "", ["tests/test_coverage_sortedlist.py"], [("sortedcontainers/sortedlist.py", "            if idx < index_child:\n                pos = child\n            else:\n                idx -= index_child\n                pos = child + 1\n\n            child = (pos << 1) + 1\n\n        return (pos - self._offset, idx)", "            if idx <= index_child:\n                pos = child\n            else:\n                idx -= index_child\n                pos = child + 1\n\n            child = (pos << 1) + 1\n\n        return (pos - self._offset, idx)")]),
    "alike": ("python-tabulate", "v0.9.0", "", ["test/test_output.py"], [("tabulate/__init__.py", '        headerrow=DataRow("||", "||", "||"),', '        headerrow=DataRow("|", "|", "|"),')]),
}


def sh(cmd, cwd, env=None):
    return subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True)


def tests(proj, envline, files):
    env = dict(os.environ)
    if envline:
        k, v = envline.split("=", 1)
        env[k] = v
    r = sh([PY, "-m", "pytest", "-q", "-p", "no:cacheprovider"] + files, proj, env)
    failed = sorted(set(re.findall(r"^(?:FAILED|SUBFAILED\[[^\]]*\]) (\S+)", r.stdout, re.M)))
    tail = [l for l in r.stdout.strip().split("\n") if l][-1] if r.stdout.strip() else r.stderr[-200:]
    return failed, tail


def build(tid):
    repo, tag, envline, files, edits = TASKS[tid][:5]
    extra = TASKS[tid][5] if len(TASKS[tid]) > 5 else {}
    root = os.path.join(HERE, "tasks", tid)
    proj = os.path.join(root, "project")
    shutil.rmtree(root, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "src", repo), proj, ignore=shutil.ignore_patterns(".git", "__pycache__", ".pytest_cache", "*.pyc", ".github"))
    clean_failed, clean_tail = tests(proj, envline, files)
    sizes = {}
    for path, right, wrong in edits:
        full = os.path.join(proj, path)
        text = open(full).read()
        if text.count(right) != 1:
            sys.exit("%s: %s holds the right line %d times" % (tid, path, text.count(right)))
        open(full, "w").write(text.replace(right, wrong))
        sizes[path] = text.count("\n")
    failed, tail = tests(proj, envline, files)
    new = [f for f in failed if f not in clean_failed]
    for d, _, names in os.walk(proj):
        for n in names:
            if n.endswith(".pyc"):
                os.remove(os.path.join(d, n))
    for d, dirs, _ in os.walk(proj):
        for n in list(dirs):
            if n in ("__pycache__", ".pytest_cache"):
                shutil.rmtree(os.path.join(d, n))
    open(os.path.join(proj, ".gitignore"), "a").write("\n__pycache__/\n.pytest_cache/\n")
    for cmd in (["git", "init", "-q", "-b", "main"], ["git", "add", "-A"], ["git", "commit", "-q", "-m", "%s %s" % (repo, tag)]):
        r = sh(cmd, proj, GIT)
        if r.returncode:
            sys.exit("%s: %s: %s" % (tid, cmd, r.stderr[-300:]))
    command = "%s%s -m pytest %s -q -p no:cacheprovider" % (envline + " " if envline else "", PY, " ".join(files))
    named = new[:2] if len(edits) > 1 else new[:1]
    if len(edits) > 1:
        by_file = {}
        for f in new:
            by_file.setdefault(f.split("::")[0], f)
        if len(by_file) > 1:
            named = list(by_file.values())[:3]
    which = "" if not named else "the test `%s` fails" % named[0] if len(named) == 1 else "these tests fail: %s" % ", ".join("`%s`" % n for n in named)
    more = "" if len(new) <= len(named) else " (%d tests fail in all)" % len(new)
    prompt = "In this project %s%s. Find the cause in the library's code and fix it there; do not change the tests. Run `%s` to confirm." % (which, more, command)
    if "prompt" in extra:
        prompt = extra["prompt"] % command
    json.dump({"check": extra.get("check"), "keep_tests": extra.get("keep_tests", False), "id": tid, "repo": repo, "tag": tag, "env": envline, "files": files, "edits": [{"file": p, "right": r, "wrong": w, "lines": sizes[p]} for p, r, w in edits], "failing": new, "clean_failing": clean_failed, "prompt": prompt}, open(os.path.join(root, "task.json"), "w"), indent=1)
    print("%-11s %-24s clean: %s | wrong: %s | new failures %d: %s" % (tid, ",".join("%s(%d)" % (p.split("/")[-1], n) for p, n in sizes.items()), clean_tail[:40], tail[:40], len(new), " ".join(n.split("::", 1)[1] for n in new[:4])))
    return bool(new)


if __name__ == "__main__":
    ok = [build(t) for t in (sys.argv[1:] or list(TASKS))]
    print("built %d, with failing tests %d" % (len(ok), sum(ok)))
