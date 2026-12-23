#!/usr/bin/env python3
# bin/omarchy-buddy-prs (#550) with a stand-in gh: only github.com origins
# are asked, gh runs outside the repository with --repo, the link is built
# by the helper; a failed, too long or too slow answer leaves the branch
# out. Nothing leaves the machine. Aufruf: tests/prs-test.py
import json, os, shutil, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib"))
from testing import check, done, sandbox_env  # noqa: E402

HELPER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bin", "omarchy-buddy-prs")
BOX = tempfile.mkdtemp(prefix="omarchy-buddy-prs-")
LOG = os.path.join(BOX, "gh.log")
os.makedirs(os.path.join(BOX, "bin"))
with open(os.path.join(BOX, "bin", "gh"), "w") as f:  # the answer by the branch (the last argument)
    f.write(f'''#!/bin/sh
line=$(printf '%s|' "$PWD" "$@"); printf '%s\n' "$line" >>{LOG}  # one write: the helper runs gh in parallel
for b; do :; done
case $b in
  rot) echo '{{"number":12,"state":"OPEN","url":"https://evil.example/x","checks":["SUCCESS","FAILURE"]}}' ;;
  ssh) echo '{{"number":5,"state":"MERGED","checks":[]}}' ;;
  kaputt) exit 1 ;;
  lang) head -c 70000 /dev/zero | tr '\\0' x ;;
  langsam) sleep 30 ;;
  *) echo 'no pull requests found' >&2; exit 1 ;;
esac
''')
os.chmod(os.path.join(BOX, "bin", "gh"), 0o755)


def repo(name, url):
    root = os.path.join(BOX, name)
    os.makedirs(os.path.join(root, ".git"))
    if url:
        with open(os.path.join(root, ".git", "config"), "w") as f:
            f.write(f'[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/x/y\n[remote "origin"]\n\turl = {url}\n')
    return root


gh_https = repo("a", "https://github.com/o/r.git")
gh_ssh = repo("b", "git@github.com:o/s.git")
forgejo = repo("c", "forgejo:alice/tool.git")
none = repo("d", "")
targets = [{"key": "rot", "root": gh_https, "branch": "rot"}, {"key": "ssh", "root": gh_ssh, "branch": "ssh"},
           {"key": "forgejo", "root": forgejo, "branch": "rot"}, {"key": "none", "root": none, "branch": "rot"},
           {"key": "strich", "root": gh_https, "branch": "--web"}, {"key": "kaputt", "root": gh_https, "branch": "kaputt"},
           {"key": "lang", "root": gh_https, "branch": "lang"}, {"key": "langsam", "root": gh_https, "branch": "langsam"},
           {"key": "fehlt", "root": os.path.join(BOX, "weg"), "branch": "rot"}, "kein Objekt"]
env = sandbox_env(os.path.join(BOX, "home"), PATH=os.path.join(BOX, "bin") + ":" + os.environ["PATH"], OMARCHY_BUDDY_PRS_SECONDS="1")
start = time.monotonic()
p = subprocess.run([HELPER], input=json.dumps(targets), capture_output=True, text=True, env=env, timeout=20)
took = time.monotonic() - start
out = json.loads(p.stdout or "null")
check("Ausgabe: nur die beiden GitHub-PRs", out == {
    "rot": {"number": 12, "state": "OPEN", "url": "https://github.com/o/r/pull/12", "checks": ["SUCCESS", "FAILURE"]},
    "ssh": {"number": 5, "state": "MERGED", "url": "https://github.com/o/s/pull/5", "checks": []}}, p.stdout + p.stderr)
check("Exit 0", p.returncode == 0, p.returncode)
check("ein langsames gh wird nach der Grenze beendet", took < 5, round(took, 1))
calls = open(LOG).read().splitlines()
check("gh nur für GitHub-Origins und gültige Zweige", sorted(c.split("|")[-2] for c in calls) == ["kaputt", "lang", "langsam", "rot", "ssh"], calls)
check("gh läuft in / mit --repo und -- vor dem Zweig",
      all(c.startswith("/|pr|view|--repo|o/") and "|--|" in c for c in calls), calls)
p = subprocess.run([HELPER], input="kein json", capture_output=True, text=True, env=env, timeout=10)
check("kaputte Eingabe: leere Antwort", (p.returncode, p.stdout.strip()) == (0, "{}"), p.stdout)
shutil.rmtree(BOX, ignore_errors=True)
done()
