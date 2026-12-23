#!/usr/bin/env python3
# Freigaben im Hook mit simulierten Hook-Eingaben prüfen, in eigenen
# XDG_RUNTIME_DIR/XDG_STATE_HOME/XDG_CONFIG_HOME (die echte Insel sieht
# nichts davon). Aufruf: tests/hook-test.py
import json, os, re, shutil, signal, subprocess, sys, tempfile, threading, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib"))
from testing import check, done, sandbox_env  # noqa: E402

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "bin", "omarchy-buddy-hook")
RT = tempfile.mkdtemp(prefix="omarchy-buddy-test-")
# German texts, whatever the system says (case 18 checks English).
ENV = dict(os.environ, LC_ALL="", LC_MESSAGES="", LANG="de_DE.UTF-8", XDG_RUNTIME_DIR=RT, XDG_STATE_HOME=os.path.join(RT, "state"), XDG_CONFIG_HOME=os.path.join(RT, "config"),
           ORCA_PANE_KEY="fake:pane", ORCA_WORKTREE_ID="fake", HYPRLAND_INSTANCE_SIGNATURE="test")
ENV.pop("CLAUDE_CONFIG_DIR", None)  # the main Claude account (case 13 tests a further one)
STATE = os.path.join(RT, "omarchy-buddy", "state.json")


def island_alive():
    """The island's sign of life: without it the hook does not wait."""
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    open(os.path.join(RT, "omarchy-buddy", "island"), "w").close()


def start(event):
    island_alive()
    p = subprocess.Popen([HOOK], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=ENV, text=True)
    p.stdin.write(json.dumps(event)); p.stdin.close()
    return p


def run(*args, event=None, text=""):
    return subprocess.run([HOOK, *args], input=json.dumps(event) if event else text, env=ENV, capture_output=True, text=True)


def state():
    with open(STATE) as f:
        return json.load(f)


def requests(sid="s1"):
    return state().get(sid, {}).get("requests", [])


def wait_requests(n, sid="s1"):
    for _ in range(50):
        try:
            if len(requests(sid)) == n:
                return True
        except (OSError, ValueError):
            pass
        time.sleep(0.1)
    return False


def perm(cmd, agent=None, suggestions=None, sid="s1", description=None):
    e = {"hook_event_name": "PermissionRequest", "session_id": sid, "cwd": "/x/proj",
         "tool_name": "Bash", "tool_input": {"command": cmd}}
    if description is not None:
        e["tool_input"]["description"] = description
    if agent:
        e.update(agent_id="id-" + agent, agent_type=agent)
    if suggestions:
        e["permission_suggestions"] = suggestions
    return e


SUG = [{"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "rm -rf build:*"}],
        "behavior": "allow", "destination": "localSettings"}]

# 1. Two subagents ask in the same session; each decision reaches only its hook.
a = start(perm("rm -rf build\necho fertig", "Explore", SUG))
wait_requests(1)
b = start(perm("git push", "general-purpose", description="  Änderungen\n hochladen "))
check("zwei offene Anfragen", wait_requests(2))
ra, rb = requests()
check("Reihenfolge und Text", ra["detail"] == "rm -rf build echo fertig" and rb["detail"] == "git push")
check("voller Befehl mit Zeilenumbruch", ra["full"] == "rm -rf build\necho fertig")
check("Regeltext", ra["always"] == "Bash(rm -rf build:*) – dieses Projekt (nur bei dir)")
check("Agent", ra["agent"] == "Explore")
check("Claudes Beschreibung über dem Befehl (#193)", rb.get("description") == "Änderungen hochladen" and "description" not in ra)
run("--decide", "s1", rb["id"], "deny")
out_b = b.communicate(timeout=3)[0]
dec_b = json.loads(out_b)["hookSpecificOutput"]["decision"]
check("b abgelehnt", dec_b["behavior"] == "deny" and dec_b["message"] == "Abgelehnt über O-Morchy.")
check("a wartet weiter", a.poll() is None and [r["id"] for r in requests()] == [ra["id"]])
check("Sitzung bleibt needs", state()["s1"]["state"] == "needs")
run("--decide", "s1", ra["id"], "always")
out_a = json.loads(a.communicate(timeout=3)[0])["hookSpecificOutput"]["decision"]
check("a immer erlaubt", out_a["behavior"] == "allow" and out_a["updatedPermissions"] == SUG)
check("danach working, keine Anfragen", state()["s1"]["state"] == "working" and "requests" not in state()["s1"])
check("decide leer", os.listdir(os.path.join(RT, "omarchy-buddy", "decide")) == [])

# 2. Unknown request id is ignored (no decision for a request the user did not see).
c = start(perm("ls"))
wait_requests(1)
run("--decide", "s1", "999-1", "allow")
run("--decide", "s1", "../state.json", "allow")
time.sleep(0.5)
check("fremde ID ignoriert", c.poll() is None)
rc = requests()[0]
run("--decide", "s1", rc["id"], "allow")
out_c = json.loads(c.communicate(timeout=3)[0])["hookSpecificOutput"]["decision"]
check("allow ohne updatedPermissions", out_c == {"behavior": "allow"})

# 3. Focus ends all waits of the session without output.
d = start(perm("one", "x")); wait_requests(1)
e = start(perm("two", "y")); wait_requests(2)
run("--decide", "s1", "focus")
check("focus: keine Ausgabe", d.communicate(timeout=3)[0] == "" and e.communicate(timeout=3)[0] == "")
check("focus: Anfragen weg, needs bleibt", "requests" not in state()["s1"] and state()["s1"]["state"] == "needs")

# 4. Claude kills the hook (Escape): SIGTERM cleans up, exit 0.
f = start(perm("sleep")); wait_requests(1)
f.send_signal(signal.SIGTERM)
f.wait(timeout=3)
check("SIGTERM: Exit 0", f.returncode == 0)
check("SIGTERM: Anfrage weg", "requests" not in state()["s1"])
f = start(perm("sleep")); wait_requests(1)
f.send_signal(signal.SIGINT)
check("SIGINT: Exit 0, kein Traceback", f.wait(timeout=3) == 0 and f.stderr.read() == "")
check("SIGINT: Anfrage weg", "requests" not in state()["s1"])

# 4a. "needs" and the request come in one write: never "needs" without the request,
#     even with a slow hyprctl (the hook looks for the window first).
stub = os.path.join(RT, "stub")
os.makedirs(stub)
with open(os.path.join(stub, "hyprctl"), "w") as f:
    f.write('#!/bin/sh\ncase "$1" in activewindow) sleep 1; echo \'{"address": "0xother"}\';; *) echo "[]";; esac\n')
os.chmod(os.path.join(stub, "hyprctl"), 0o755)
with open(STATE) as f:
    s0 = json.load(f)
s0["view"] = {"window": "0xabc", "pid": os.getpid(), "state": "working", "updated": time.time()}
with open(STATE, "w") as f:
    json.dump(s0, f)
island_alive()
p = subprocess.Popen([HOOK], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                     env=dict(ENV, PATH=stub + os.pathsep + ENV["PATH"]))
p.stdin.write(json.dumps(perm("ls", sid="view"))); p.stdin.close()
gap, end = False, time.time() + 2.5
while time.time() < end and not requests("view"):
    try:
        r = state().get("view", {})
        gap = gap or (r.get("state") == "needs" and not r.get("requests"))
    except (OSError, ValueError):
        pass
    time.sleep(0.02)
check("needs und Anfrage in einem Schritt", requests("view") and not gap)
p.send_signal(signal.SIGTERM); p.wait(timeout=3)

# 4a2. The terminal is in view (its window has the focus): the island still
#      gets the request, the hook keeps waiting and takes the island's answer.
with open(os.path.join(stub, "hyprctl"), "w") as f:
    f.write('#!/bin/sh\ncase "$1" in activewindow) echo \'{"address": "0xabc"}\';; *) echo "[]";; esac\n')
plain = {k: v for k, v in ENV.items() if not k.startswith("ORCA_")}
s0 = state()
s0["view"] = {"window": "0xabc", "pid": os.getpid(), "state": "working", "updated": time.time()}
with open(STATE, "w") as f:
    json.dump(s0, f)
island_alive()
p = subprocess.Popen([HOOK], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                     env=dict(plain, PATH=stub + os.pathsep + ENV["PATH"]))
p.stdin.write(json.dumps(perm("ls", sid="view"))); p.stdin.close()
check("im Blick: Anfrage steht in der Insel", wait_requests(1, "view"))
time.sleep(2)
check("im Blick: Hook wartet weiter", p.poll() is None and len(requests("view")) == 1)
run("--decide", "view", requests("view")[0]["id"], "allow")
out_v = json.loads(p.communicate(timeout=3)[0])["hookSpecificOutput"]["decision"]
check("im Blick: Antwort aus der Insel", out_v == {"behavior": "allow"} and "requests" not in state()["view"])

# 4a3. Only a living island gets to wait (#149): without its sign of life,
#      with an old one or without Hyprland the terminal asks at once.
island_file = os.path.join(RT, "omarchy-buddy", "island")
for what, env, age in (("ohne Lebenszeichen", ENV, None), ("altes Lebenszeichen", ENV, 20),
                       ("ohne Hyprland", {k: v for k, v in ENV.items() if k != "HYPRLAND_INSTANCE_SIGNATURE"}, 0)):
    island_alive()
    if age is None:
        os.remove(island_file)
    else:
        os.utime(island_file, (time.time() - age,) * 2)
    began = time.time()
    r = subprocess.run([HOOK], input=json.dumps(perm("ls", sid="dead")), env=env, capture_output=True, text=True, timeout=10)
    rec = state().get("dead", {})
    check(f"{what}: sofort zurück, Terminal fragt", time.time() - began < 3 and r.returncode == 0 and r.stdout == "")
    check(f"{what}: braucht dich, ohne Anfrage", rec.get("state") == "needs" and rec.get("detail") == "ls" and "requests" not in rec)

# 4b. A command too long for the island says so; a short one does not.
f = start(perm("echo " + "x" * 5000)); wait_requests(1)
rf = requests()[0]
check("langer Befehl: gekürzt markiert", rf.get("truncated") is True and rf["full"].endswith(" …") and len(rf["full"]) == 4002)
f.send_signal(signal.SIGTERM); f.wait(timeout=3)
f = start(perm("echo " + "x" * 3995)); wait_requests(1)
check("Befehl genau an der Grenze: nicht markiert", "truncated" not in requests()[0])
f.send_signal(signal.SIGTERM); f.wait(timeout=3)

# 5. SIGKILL leaves the request; --prune removes it.
g = start(perm("kill")); wait_requests(1)
g.kill(); g.wait()
check("SIGKILL: Anfrage bleibt erst", len(requests()) == 1)
run("--prune")
check("prune: Anfrage weg", "requests" not in state().get("s1", {}))

# 6. Notification after the hook keeps the specific text.
run(event={"hook_event_name": "Notification", "session_id": "s1", "cwd": "/x/proj",
           "notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash"})
check("Notification überschreibt Text nicht", state()["s1"]["detail"] == "kill")
# Without a hook before it: a German text, and no tool left over from earlier.
run(event={"hook_event_name": "PreToolUse", "session_id": "s7", "cwd": "/x/proj", "tool_name": "Read",
           "tool_use_id": "t7", "tool_input": {"file_path": "/x/a"}})
run(event={"hook_event_name": "Notification", "session_id": "s7", "cwd": "/x/proj",
           "notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash"})
check("Notification: deutsch, tool leer", state()["s7"]["detail"] == "Freigabe für Bash im Terminal"
      and state()["s7"]["tool"] == "" and state()["s7"]["state"] == "needs")
run(event={"hook_event_name": "Notification", "session_id": "s8", "cwd": "/x/proj",
           "notification_type": "elicitation_dialog", "message": "MCP server needs input"})
check("Notification: Eingabe für MCP", state()["s8"]["detail"] == "Eingabe für einen MCP-Server im Terminal")

# 6b. --prune: a session without a hook event for 12 hours goes (no pid to check).
def age(sid, seconds):
    data = state()
    data[sid]["updated"] = time.time() - seconds
    data[sid].pop("pid", None)
    with open(STATE, "w") as f:
        json.dump(data, f)
age("s7", 12 * 3600 + 60); age("s8", 11 * 3600)
run("--prune")
check("prune: 12 h alt weg, 11 h bleibt", "s7" not in state() and "s8" in state())
before = os.stat(STATE).st_ino  # (every write is a new file: os.replace)
run("--prune")
check("prune: nichts zu tun, nichts geschrieben", os.stat(STATE).st_ino == before)
run(event={"hook_event_name": "SessionEnd", "session_id": "s8"})

# 7. Broken input never fails.
r = subprocess.run([HOOK], input="{kaputt", env=ENV, capture_output=True, text=True)
check("kaputte Eingabe: Exit 0", r.returncode == 0)
r = run("--decide", "nix", "focus")
check("decide ohne Sitzung: Exit 0", r.returncode == 0)
# The starter (bin/) with a broken lib/hook.py: still exit 0, the error on stderr.
broken = os.path.join(RT, "kaputt-plugin")
os.makedirs(os.path.join(broken, "bin")); os.makedirs(os.path.join(broken, "lib"))
shutil.copy(HOOK, os.path.join(broken, "bin"))
open(os.path.join(broken, "lib", "hook.py"), "w").write("def (\n")
r = subprocess.run([os.path.join(broken, "bin", "omarchy-buddy-hook")], input="{}", env=ENV, capture_output=True, text=True)
check("kaputtes lib/hook.py: Exit 0 mit Meldung", r.returncode == 0 and r.stderr.startswith("omarchy-buddy-hook: "))

# 8. Privacy: folders 700, files 600, an old 644 file is fixed on the next write.
mode = lambda p: os.stat(p).st_mode & 0o777
DIR = os.path.dirname(STATE)
os.chmod(STATE, 0o644); os.chmod(DIR, 0o755)
run(event={"hook_event_name": "UserPromptSubmit", "session_id": "s2", "cwd": "/x/proj"})
check("Rechte: Ordner 700", mode(DIR) == 0o700)
check("Rechte: state.json 600", mode(STATE) == 0o600)
check("Rechte: lock 600", mode(os.path.join(DIR, "lock")) == 0o600)
h = start(perm("rechte", sid="s3")); wait_requests(1, "s3")
run("--decide", "s3", str(requests("s3")[0]["id"]), "deny"); h.wait(timeout=5)
check("Rechte: decide 700", mode(os.path.join(DIR, "decide")) == 0o700)

# omarchy-buddy-say: news.json and its folder (own XDG_STATE_HOME).
SAY = os.path.join(os.path.dirname(HOOK), "omarchy-buddy-say")
news_dir = os.path.join(RT, "state", "omarchy-buddy")
os.makedirs(news_dir); os.chmod(news_dir, 0o755)
with open(os.path.join(news_dir, "news.json"), "w") as f:
    f.write("[]")
os.chmod(os.path.join(news_dir, "news.json"), 0o644)
subprocess.run([SAY, "Test"], env=dict(ENV, XDG_STATE_HOME=os.path.join(RT, "state")), check=True)
check("omarchy-buddy-say: Ordner 700", mode(news_dir) == 0o700)
check("omarchy-buddy-say: news.json 600", mode(os.path.join(news_dir, "news.json")) == 0o600)
check("omarchy-buddy-say: lock 600", mode(os.path.join(news_dir, "lock")) == 0o600)
# A gallery's test items (key buddy-test-…) push no real item out of the 100 (#126).
# Times two hours ago: older than 7 days would go anyway (#397).
T0 = time.time() - 7200
with open(os.path.join(news_dir, "news.json"), "w") as f:
    json.dump([{"time": T0 + i, "title": f"echt{i}"} for i in range(1, 100)], f)
for k in range(3):
    subprocess.run([SAY, "--key", f"buddy-test-{k}", "Galerie"], env=dict(ENV, XDG_STATE_HOME=os.path.join(RT, "state")), check=True)
titles = [i["title"] for i in json.load(open(os.path.join(news_dir, "news.json")))]
check("omarchy-buddy-say: Test-Neuigkeiten drücken keine echten hinaus", len(titles) == 102 and "echt1" in titles)
subprocess.run([SAY, "echt100"], env=dict(ENV, XDG_STATE_HOME=os.path.join(RT, "state")), check=True)
subprocess.run([SAY, "echt101"], env=dict(ENV, XDG_STATE_HOME=os.path.join(RT, "state")), check=True)
titles = [i["title"] for i in json.load(open(os.path.join(news_dir, "news.json")))]
check("omarchy-buddy-say: echte Grenze bleibt 100", len(titles) == 103 and "echt1" not in titles and "echt2" in titles)
# --popup-only (#173): only for the island's pop-up; after a minute it leaves news.json,
# as do finished runs from before #173 (done-… at level good), errors stay.
with open(os.path.join(news_dir, "news.json"), "w") as f:
    json.dump([{"time": T0 + 1, "title": "alt fertig", "level": "good", "key": "done-a-1"},
               {"time": T0 + 2, "title": "alt Fehler", "level": "error", "key": "done-b-2"},
               {"time": T0 + 3, "title": "alt nur Pop-up", "popup_only": True}], f)
subprocess.run([SAY, "--popup-only", "fertig"], env=dict(ENV, XDG_STATE_HOME=os.path.join(RT, "state")), check=True)
news = json.load(open(os.path.join(news_dir, "news.json")))
check("omarchy-buddy-say --popup-only: markiert, alte Fertigmeldungen weg",
      [(i["title"], i.get("popup_only")) for i in news] == [("alt Fehler", None), ("fertig", True)])
with open(os.path.join(news_dir, "news.json"), "w") as f:
    f.write("[]")

# 9. AskUserQuestion: the island's answers reach the tool as updatedInput.answers.
QUESTIONS = [{"question": "Welche Farbe?", "header": "Farbe", "multiSelect": False,
              "options": [{"label": "Rot", "description": "warm"}, {"label": "Blau", "description": "kalt"}]},
             {"question": "Welche Tiere?", "header": "Tiere", "multiSelect": True,
              "options": [{"label": "Hund", "description": ""}, {"label": "Katze", "description": ""}]}]


def ask(tool, tool_input, sid="s2"):
    return {"hook_event_name": "PermissionRequest", "session_id": sid, "cwd": "/x/proj",
            "tool_name": tool, "tool_input": tool_input}


q = start(ask("AskUserQuestion", {"questions": QUESTIONS})); wait_requests(1, "s2")
rq = requests("s2")[0]
check("Frage: Art, Fragen, Kurztext, 300 s", rq["kind"] == "question" and rq["questions"] == QUESTIONS
      and rq["detail"] == "Welche Farbe?" and rq["wait"] == 300 and rq["always"] == "")
run("--answer", "s2", rq["id"], text=json.dumps({"Welche Farbe?": "Blau", "Welche Tiere?": ["Hund", "Katze"], "Fremd?": "x"}))
out_q = json.loads(q.communicate(timeout=3)[0])["hookSpecificOutput"]["decision"]
check("Frage: Antworten als updatedInput", out_q == {"behavior": "allow", "updatedInput": {
    "questions": QUESTIONS, "answers": {"Welche Farbe?": "Blau", "Welche Tiere?": "Hund, Katze"}}})
check("Frage: danach working", state()["s2"]["state"] == "working" and "requests" not in state()["s2"])

q = start(ask("AskUserQuestion", {"questions": QUESTIONS})); wait_requests(1, "s2")
run("--decide", "s2", requests("s2")[0]["id"], "allow")
check("Frage: allow ohne Antworten → Terminal", q.communicate(timeout=3)[0] == "")

# 10. ExitPlanMode: approve (auto / default mode) or send back with feedback.
PLAN = {"plan": "# Farben anlegen\n\n1. Datei schreiben", "planFilePath": "/x/plan.md"}
for choice, extra, expect in [
        ("auto", [], {"behavior": "allow", "updatedInput": PLAN, "updatedPermissions": [
            {"type": "setMode", "mode": "auto", "destination": "session"}]}),
        ("allow", [], {"behavior": "allow", "updatedInput": PLAN, "updatedPermissions": [
            {"type": "setMode", "mode": "default", "destination": "session"}]}),
        ("revise", "Bitte  auch\nBlau", {"behavior": "deny", "message": "Bitte auch Blau"})]:
    p = start(ask("ExitPlanMode", PLAN)); wait_requests(1, "s2")
    rp = requests("s2")[0]
    if choice == "auto":
        check("Plan: Art, Titel, ganzer Plan", rp["kind"] == "plan" and rp["detail"] == "Farben anlegen"
              and rp["full"] == PLAN["plan"] and rp["wait"] == 300 and "truncated" not in rp)
    run("--decide", "s2", rp["id"], choice, text="".join(extra))
    check("Plan: " + choice, json.loads(p.communicate(timeout=3)[0])["hookSpecificOutput"]["decision"] == expect)
p = start(ask("ExitPlanMode", PLAN)); wait_requests(1, "s2")
run("--decide", "s2", requests("s2")[0]["id"], "always")
check("Plan: always gilt nicht", p.communicate(timeout=3)[0] == "")

# 10a. Deny with the user's words, and deny and stop (#548): Claude only.
for word, text, args, expect in [
        ("reason", "Nimm  lieber\nrg", [], {"behavior": "deny", "message": "Nimm lieber rg"}),
        ("stop", "", [], {"behavior": "deny", "message": "Abgelehnt über O-Morchy.", "interrupt": True}),
        ("reason-stop", "Halt", [], {"behavior": "deny", "message": "Halt", "interrupt": True}),
        ("reason-stop", "Halt", ["--codex"], {"behavior": "deny", "message": "Abgelehnt über O-Morchy."})]:
    p = subprocess.Popen([HOOK, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=ENV, text=True)
    p.stdin.write(json.dumps(ask("Bash", {"command": "ls"}))); p.stdin.close(); wait_requests(1, "s2")
    run("--decide", "s2", requests("s2")[0]["id"], word, text=text)
    check(f"Ablehnen {word} {args}", json.loads(p.communicate(timeout=3)[0])["hookSpecificOutput"]["decision"] == expect)
p = start(ask("Bash", {"command": "ls"})); wait_requests(1, "s2")
rid, began = requests("s2")[0]["id"], requests("s2")[0]["until"] - requests("s2")[0]["wait"]
time.sleep(1.1)
run("--decide", "s2", rid, "hold")
for _ in range(50):
    if requests("s2")[0]["wait"] == 300:
        break
    time.sleep(0.05)
check("Grund schreiben: wartet 5 min ab Beginn der Anfrage, Countdown mit (#552)", requests("s2")[0]["wait"] == 300
      and abs(requests("s2")[0]["until"] - (began + 300)) < 0.01 and p.poll() is None, requests("s2")[0])
run("--decide", "s2", rid, "reason", text="nein")
check("… dann abgelehnt mit Grund", json.loads(p.communicate(timeout=3)[0])["hookSpecificOutput"]["decision"]
      == {"behavior": "deny", "message": "nein"})

# 10b. File changes carry old and new text for the island's diff.
old_file = os.path.join(RT, "alt.txt")
with open(old_file, "w") as f:
    f.write("a\nb\n")
for tool, tool_input, expect, cut in [
        ("Edit", {"file_path": "/x/a.py", "old_string": "x = 1", "new_string": "x = 2"},
         [{"file": "/x/a.py", "old": "x = 1", "new": "x = 2", "created": False}], False),
        ("Write", {"file_path": old_file, "content": "a\nc\n"},
         [{"file": old_file, "old": "a\nb\n", "new": "a\nc\n", "created": False}], False),
        ("Write", {"file_path": os.path.join(RT, "neu.txt"), "content": "z\n" * 20000}, None, True),
        ("Write", {"file_path": old_file, "content": "y" * 40000}, [], True)]:
    p = start(ask(tool, tool_input)); wait_requests(1, "s2")
    r = requests("s2")[0]
    if expect is None:  # a new file's start, cut at a line end
        ok = r["edits"][0]["created"] and len(r["edits"][0]["new"]) == 30000 and r["edits"][0]["new"].endswith("\n")
    else:
        ok = r["edits"] == expect
    check(f"Diff: {tool} {'gekürzt' if cut else ''}", ok and r.get("edits_cut", False) == cut)
    p.send_signal(signal.SIGTERM); p.wait(timeout=3)
p = start(perm("ls", sid="s2")); wait_requests(1, "s2")
check("Diff: Bash ohne edits", "edits" not in requests("s2")[0])
p.send_signal(signal.SIGTERM); p.wait(timeout=3)


# 11. Running tools: PreToolUse adds, PostToolUse removes, also when it overtakes.
def tool(name, tid, sid="s3", **extra):
    return dict({"session_id": sid, "cwd": "/x/proj", "hook_event_name": name, "tool_name": "Bash",
                 "tool_input": {"command": "npm test"}, "tool_use_id": tid}, **extra)


run(event=tool("PreToolUse", "t1"))
run(event=tool("PreToolUse", "t2", agent_id="a1", agent_type="Explore"))
running = state()["s3"]["running"]
check("Laufband: zwei Werkzeuge", [r["id"] for r in running] == ["t1", "t2"] and running[0]["detail"] == "npm test"
      and running[1]["agent"] == "Explore")
run(event=tool("PostToolUse", "t1"))
check("Laufband: t1 fertig", [r["id"] for r in state()["s3"]["running"]] == ["t2"])
check("Letzter Schritt: t1 der Hauptsitzung (#398)", [dict(x, at=0) for x in state()["s3"].get("last")] == [{"tool": "Bash", "detail": "npm test", "agent": "", "at": 0}])
run(event=tool("PostToolUseFailure", "t3"))
run(event=tool("PreToolUse", "t3"))
check("Laufband: überholtes Pre kommt nicht zurück", [r["id"] for r in state()["s3"]["running"]] == ["t2"])
run(event=tool("PreToolUse", "q1", tool_name="AskUserQuestion"))
check("Laufband: Fragen nicht", [r["id"] for r in state()["s3"]["running"]] == ["t2"])
run(event=tool("PreToolUse", "t4", tool_input={"command": "npm run build", "timeout": 600000}))
check("Laufband: eigener Timeout in Sekunden", state()["s3"]["running"][-1]["timeout"] == 600
      and "timeout" not in state()["s3"]["running"][0])
run(event=tool("PostToolUse", "t4"))
run(event=tool("PreToolUse", "t6", agent_id="a1", agent_type="Explore", tool_input={"command": "x" * 300}))
run(event=tool("PostToolUse", "t6", agent_id="a1", agent_type="Explore"))
last = state()["s3"]["last"]
check("Letzter Schritt: je Agent der neueste, gekürzt", [(x["agent"], x["detail"][:13]) for x in last] == [("", "npm run build"), ("Explore", "x" * 13)]
      and len(last[1]["detail"]) <= 120, f"{last}")
run(event={"session_id": "s3", "cwd": "/x/proj", "hook_event_name": "Stop"})
check("Laufband: Stop leert", state()["s3"]["running"] == [])
run(event=tool("PostToolUse", "t2"))
check("spätes PostToolUse nach Stop: bleibt fertig", state()["s3"]["state"] == "done")
run(event={"session_id": "s3", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "weiter"})
run(event=tool("PostToolUse", "t5"))
check("PostToolUse im nächsten Lauf: working", state()["s3"]["state"] == "working")
check("Letzter Schritt: die neue Runde beginnt ohne", state()["s3"]["last"] == [])
check("Schritt-Ring (#403): die neue Runde beginnt ohne", state()["s3"]["trail"] == [])

# 11b. #546: a failed step stays marked in the ring (not one the user stopped);
#      Claude's Interrupt (2.1.335, recorded with 2.1.353) ends the round as
#      "interrupted", a late one does not end the next round.
run(event=tool("PreToolUse", "f1", sid="s3f"))
run(event=tool("PostToolUseFailure", "f1", sid="s3f", error="Exit code 1", is_interrupt=False))
run(event=tool("PreToolUse", "f2", sid="s3f"))
run(event=tool("PostToolUseFailure", "f2", sid="s3f", error="", is_interrupt=True))
run(event=tool("PreToolUse", "f3", sid="s3f"))
run(event=tool("PostToolUse", "f3", sid="s3f"))
check("Fehlgeschlagener Schritt im Ring markiert, abgebrochener und gelungener nicht",
      [x.get("failed") for x in state()["s3f"]["trail"]] == [True, None, None], f"{state()['s3f']['trail']}")
run(event=tool("PreToolUse", "f4", sid="s3f", tool_input={"command": "sleep 60"}))
interrupt = {"session_id": "s3f", "cwd": "/x/proj", "hook_event_name": "Interrupt", "source": "user",
             "reason": "stop", "via": "terminal", "prompt_id": "p1", "permission_mode": "auto"}
run(event=interrupt)
check("Claude-Interrupt: unterbrochen, nichts läuft mehr",
      state()["s3f"]["state"] == "interrupted" and state()["s3f"]["running"] == [])
run(event={"session_id": "s3f", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "weiter"})
with open(STATE) as f:
    raw = json.load(f)
raw["s3f"]["since"] = time.time() + 60  # the next prompt came after this Interrupt started
with open(STATE, "w") as f:
    json.dump(raw, f)
run(event=interrupt)
check("spätes Interrupt nach dem nächsten Prompt: arbeitet weiter", state()["s3f"]["state"] == "working")

# 11a. The overview (#403): the last steps as a ring, subagents told apart by
#      their id, the agent's own list of steps, and where the session works.
for n in range(10):
    run(event=tool("PreToolUse", f"r{n}", sid="s3r", tool_input={"command": f"schritt {n} " + "x" * 300}))
    run(event=tool("PostToolUse", f"r{n}", sid="s3r"))
trail = state()["s3r"]["trail"]
check("Schritt-Ring: höchstens 8, die neuesten, gekürzt, ohne Zeit", len(trail) == 8 and trail[-1]["detail"].startswith("schritt 9")
      and trail[0]["detail"].startswith("schritt 2") and all(len(x["detail"]) <= 120 and set(x) == {"tool", "detail", "agent"} for x in trail), f"{trail}")
for aid in ("a1", "a2"):
    run(event=tool("PreToolUse", "sub-" + aid, sid="s3r", agent_id=aid, agent_type="Explore"))
    run(event=tool("PostToolUse", "sub-" + aid, sid="s3r", agent_id=aid, agent_type="Explore"))
run(event=tool("PreToolUse", "sub-run", sid="s3r", agent_id="a2", agent_type="Explore"))
last = state()["s3r"]["last"]
check("Subagents: zwei gleicher Art bleiben zwei", [x.get("aid") for x in last] == [None, "a1", "a2"]
      and state()["s3r"]["running"][-1]["aid"] == "a2" and state()["s3r"]["trail"][-1]["aid"] == "a2", f"{last}")
run(event={"session_id": "s3r", "cwd": "/x/proj", "hook_event_name": "SubagentStop", "agent_id": "a2", "agent_type": "Explore"})
check("SubagentStop: seine Schritte gehen, der Ring bleibt", [x.get("aid") for x in state()["s3r"]["last"]] == [None, "a1"]
      and state()["s3r"]["running"] == [] and len(state()["s3r"]["trail"]) == 8)
todos = [{"content": "Hook  erweitern", "status": "completed", "activeForm": "x"},
         {"content": "Regeln " + "y" * 200, "status": "in_progress"}, {"content": "Tests", "status": "pending"}]
run(event=tool("PreToolUse", "todo1", sid="s3r", tool_name="TodoWrite", tool_input={"todos": todos}))
steps = state()["s3r"]["steps"]
check("Schrittliste: Anzahl, erledigte, Titel des laufenden (gekürzt)", (steps["total"], steps["done"]) == (3, 1)
      and steps["title"].startswith("Regeln") and len(steps["title"]) <= 80 and set(steps) == {"total", "done", "title"}, f"{steps}")
run(event=tool("PreToolUse", "todo2", sid="s3r", tool_name="update_plan", tool_input={
    "plan": [{"step": "eins", "status": "completed"}, {"step": "zwei", "status": "pending"}, {"step": "weg", "status": "cancelled"}]}))
check("Schrittliste: auch als plan, nichts läuft: der nächste offene", state()["s3r"]["steps"] == {"total": 2, "done": 1, "title": "zwei"})
run(event=tool("PreToolUse", "todo3", sid="s3r", tool_name="TodoWrite", agent_id="a1", agent_type="Explore",
               tool_input={"todos": [{"content": "sub", "status": "pending"}]}))
run(event=tool("PreToolUse", "todo4", sid="s3r", tool_name="ExitPlanModeX", tool_input={"plan": "# nur Text", "todos": "nein"}))
check("Schrittliste: nicht die eines Subagents, kein Text als Liste", state()["s3r"]["steps"]["total"] == 2)
run(event={"session_id": "s3r", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "weiter"})
check("Schrittliste: bleibt über die nächste Eingabe, solange etwas offen ist", state()["s3r"]["steps"]["done"] == 1)
run(event=tool("PreToolUse", "todo5", sid="s3r", tool_name="TodoWrite", tool_input={"todos": [{"content": "a", "status": "completed"}]}))
run(event={"session_id": "s3r", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "neu"})
check("Schrittliste: alles erledigt, die neue Aufgabe beginnt ohne", "steps" not in state()["s3r"])

repo = os.path.join(RT, "repo")
os.makedirs(os.path.join(repo, ".git", "worktrees", "karte-1"))
os.makedirs(os.path.join(repo, "shell"))
with open(os.path.join(repo, ".git", "HEAD"), "w") as f:
    f.write("ref: refs/heads/main\n")
wt = os.path.join(RT, "wt", "karte-1")
os.makedirs(os.path.join(wt, "tests"))
with open(os.path.join(wt, ".git"), "w") as f:
    f.write(f"gitdir: {repo}/.git/worktrees/karte-1\n")
with open(os.path.join(repo, ".git", "worktrees", "karte-1", "HEAD"), "w") as f:
    f.write("ref: refs/heads/karte-1-zweig\n")
sub = os.path.join(RT, "wt", "modul")
os.makedirs(sub)
with open(os.path.join(sub, ".git"), "w") as f:
    f.write("gitdir: ../../repo/.git/modules/modul\n")
os.makedirs(os.path.join(repo, ".git", "modules", "modul"))


def place(cwd, sid):
    run(event={"session_id": sid, "cwd": cwd, "hook_event_name": "SessionStart"})
    r = state()[sid]
    return r.get("root"), r.get("worktree"), r.get("checkout"), r.get("branch")


check("Projekt: Hauptcheckout, auch aus einem Unterordner", place(os.path.join(repo, "shell"), "p1") == (repo, False, "repo", "main"))
check("Projekt: Worktree gehört zum Hauptcheckout", place(os.path.join(wt, "tests"), "p2") == (repo, True, "karte-1", "karte-1-zweig"))
check("Projekt: Submodul ist ein eigenes", place(sub, "p3") == (sub, False, "modul", ""), f"{place(sub, 'p3')}")
lone = os.path.join(RT, "ohne-git")
os.makedirs(lone)
check("Projekt: ohne Repository der Ordner", place(lone, "p4") == (lone, False, "ohne-git", ""))
check("Projekt: ein Ordner, den es nicht gibt, bricht nichts", place("/gibt/es/nicht", "p5") == ("/gibt/es/nicht", False, "nicht", ""))
with open(os.path.join(repo, ".git", "HEAD"), "w") as f:
    f.write("ref: refs/heads/anders\n")
run(event=tool("PreToolUse", "b1", sid="p1") | {"cwd": os.path.join(repo, "shell")})
check("Projekt: einmal je Sitzung und Ordner", state()["p1"]["branch"] == "main")
run(event={"session_id": "p1", "cwd": os.path.join(repo, "shell"), "hook_event_name": "UserPromptSubmit", "prompt": "x"})
check("Projekt: der Zweig mit jeder Eingabe neu", state()["p1"]["branch"] == "anders")

# 11a. #444: a FIFO where git keeps a file (HEAD, .git, also behind a worktree's
# "gitdir:") must not hold the hook: it ends at once, writes the session, no branch.
def place_fast(cwd, sid):
    try:
        subprocess.run([HOOK], input=json.dumps({"session_id": sid, "cwd": cwd, "hook_event_name": "SessionStart"}),
                       env=ENV, capture_output=True, text=True, timeout=5)
    except subprocess.TimeoutExpired:
        return "hängt"
    r = state().get(sid, {})
    return r.get("root"), r.get("worktree"), r.get("checkout"), r.get("branch"), r.get("state")


fifo_head = os.path.join(RT, "fifo-head")
os.makedirs(os.path.join(fifo_head, ".git"))
os.mkfifo(os.path.join(fifo_head, ".git", "HEAD"))
check("Sonderdatei: FIFO als HEAD hält den Hook nicht auf", place_fast(fifo_head, "f1") == (fifo_head, False, "fifo-head", "", "idle"),
      f"{place_fast(fifo_head, 'f1')}")
fifo_git = os.path.join(RT, "fifo-git")
os.makedirs(fifo_git)
os.mkfifo(os.path.join(fifo_git, ".git"))
check("Sonderdatei: FIFO als .git ist kein Repository", place_fast(fifo_git, "f2") == (fifo_git, False, "fifo-git", "", "idle"),
      f"{place_fast(fifo_git, 'f2')}")
fifo_far, fifo_wt = os.path.join(RT, "fifo-fern"), os.path.join(RT, "fifo-wt")
os.makedirs(fifo_far)
os.makedirs(fifo_wt)
os.mkfifo(os.path.join(fifo_far, "HEAD"))
with open(os.path.join(fifo_wt, ".git"), "w") as f:
    f.write(f"gitdir: {fifo_far}\n")
check("Sonderdatei: gitdir-Verweis auf einen Ordner mit FIFO", place_fast(fifo_wt, "f3") == (fifo_wt, False, "fifo-wt", "", "idle"),
      f"{place_fast(fifo_wt, 'f3')}")
# The other files an event names: a plan, a file to be overwritten or deleted, a notebook.
fifo = os.path.join(RT, "fifo")
os.mkfifo(fifo)
code = ("import sys, json; sys.path.insert(0, sys.argv[1]); import hook; p = sys.argv[2]; print(json.dumps(["
        "hook.plan_text({'planFilePath': p}), hook.file_edits('Write', {'file_path': p, 'content': 'neu'}), "
        "hook.patch_edits('*** Delete File: ' + p, '/'), hook.notebook_cell(p, 'cell-0')]))")
try:
    out = json.loads(subprocess.run([sys.executable, "-c", code, os.path.join(os.path.dirname(HOOK), "..", "lib"), fifo],
                                    env=ENV, capture_output=True, text=True, timeout=5).stdout)
except (subprocess.TimeoutExpired, ValueError) as e:
    out = str(e)
check("Sonderdatei: Plan, Write, Delete und Notebook lesen kein FIFO",
      out == ["", [[{"file": fifo, "old": "", "new": "neu", "created": False}], False], [[fifo, "", "", False]], ""], f"{out}")

# 11b. Async overtaking: a Stop that arrives after the next prompt started leaves the new round
#      alone (since lies after the Stop's start); a compaction mid-round keeps it working.
run(event={"session_id": "s3", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "runde zwei"})
st = state()
st["s3"]["since"] = time.time() + 60  # as if UserPromptSubmit came after this Stop started
with open(STATE, "w") as f:
    json.dump(st, f)
run(event={"session_id": "s3", "cwd": "/x/proj", "hook_event_name": "Stop"})
check("spätes Stop nach neuem Prompt: Runde arbeitet weiter", state()["s3"]["state"] == "working")
run(event={"session_id": "s3", "cwd": "/x/proj", "hook_event_name": "SessionStart", "source": "compact"})
check("SessionStart nach Kompaktierung: bleibt working", state()["s3"]["state"] == "working")
run(event={"session_id": "s3", "cwd": "/x/proj", "hook_event_name": "SessionStart", "source": "clear"})
check("SessionStart nach /clear: bereit", state()["s3"]["state"] == "idle")

# 11c. #549: Stop keeps the agent's last words (plain, short); Claude's background work
#      still running makes it "pending" without a pop-up, and the round that starts
#      when the work ends goes on (its start stays, so its end may pop up).
NEWS = os.path.join(RT, "state", "omarchy-buddy", "news.json")
stop9 = lambda tasks, text: run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "Stop",  # noqa: E731
                                       "last_assistant_message": text, "background_tasks": tasks, "session_crons": []})
run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "lang"})
st = state()
st["s9"]["since"] = since9 = time.time() - 120
with open(STATE, "w") as f:
    json.dump(st, f)
stop9([{"id": "b1", "type": "subagent", "status": "running", "description": "Sleep", "agent_type": "general-purpose"}],
      "Ich habe den Helfer gestartet.\n\nIch melde mich, sobald `sleep 30` **fertig** ist.")
check("Stop mit laufendem Subagent: pending, letzter Satz als reiner Text",
      state()["s9"]["state"] == "pending" and state()["s9"]["reply"] == "Ich melde mich, sobald sleep 30 fertig ist.", f"{state()['s9']}")
check("Stop mit Hintergrundarbeit: keine Fertigmeldung",
      not any(str(n.get("key", "")).startswith("done-s9") for n in (json.load(open(NEWS)) if os.path.exists(NEWS) else [])))
run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "Notification", "notification_type": "idle_prompt"})
check("pending: idle_prompt macht nicht fertig", state()["s9"]["state"] == "pending")
run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "<task-notification>b1</task-notification>"})
check("Ende der Hintergrundarbeit: Runde geht weiter, Start bleibt",
      state()["s9"]["state"] == "working" and state()["s9"]["since"] == since9 and state()["s9"]["prompt"] == "lang")
stop9([], "x" * 300)
check("letzter Satz: gekürzt", state()["s9"]["state"] == "done" and len(state()["s9"]["reply"]) == 160)
done9 = [n for n in json.load(open(NEWS)) if str(n.get("key", "")).startswith("done-s9")]
check("Fertigmeldung mit dem letzten Satz statt der Aufgabe", [n["body"] for n in done9] == [state()["s9"]["reply"]], f"{done9}")
run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "neu"})
check("neuer Prompt: letzter Satz weg", state()["s9"]["reply"] == "")
# #552: a shell in the background (a dev server) does not hold the round; a question at the end asks.
def s9_since(seconds):  # (a new start second each: the pop-up's key holds it)
    st = state()
    st["s9"]["since"] = time.time() - seconds
    with open(STATE, "w") as f:
        json.dump(st, f)


s9_since(200)
stop9([{"id": "b2", "type": "shell", "status": "running", "description": "Dev-Server", "command": "npm run dev"}],
      "Der Server läuft auf Port 3000.")
check("nur Hintergrund-Shell: fertig mit Meldung (#552)", state()["s9"]["state"] == "done"
      and "Der Server läuft auf Port 3000." in [n["body"] for n in json.load(open(NEWS))])
run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "frag"})
s9_since(300)
stop9([], "Alles gebaut. Soll ich **mergen?**")
check("Frage am Ende: fragt dich, keine Fertigmeldung (#552)",
      [state()["s9"][k] for k in ("state", "tool", "detail")] == ["needs", "AskUserQuestion", "Alles gebaut. Soll ich mergen?"]
      and "Alles gebaut. Soll ich mergen?" not in [n["body"] for n in json.load(open(NEWS))], f"{state()['s9']}")
run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "Notification", "notification_type": "idle_prompt"})
check("Frage am Ende: idle_prompt lässt sie warten", state()["s9"]["state"] == "needs")
run(event={"session_id": "s9", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "ja"})
s9_since(400)
stop9([{"id": "b3", "type": "subagent", "status": "running"}], "Läuft. Soll ich danach weitermachen?")
check("Frage mit laufendem Subagent: pending, er geht noch weiter", state()["s9"]["state"] == "pending")
code = ("import sys, json; sys.path.insert(0, sys.argv[1]); import hook; "
        "print(json.dumps([hook.ends_with_question(x) for x in json.loads(sys.argv[2])]))")
cases = [("Soll ich?", True), ("Soll ich?\n", True), ("„Soll ich?“", True), ("Soll ich (oder?)", True),
         ("Passt das? 🙂", True), ("Passt das? 👍🏽", True), ("Ok? 👨‍💻", True), ("*Weiter?*", True), ("Fertig.", False),
         ("Warum? Weil es geht.", False), ("Siehe `a?b`", False), ("", False), (None, False), ("?!", False)]
got = json.loads(subprocess.run([sys.executable, "-c", code, os.path.join(os.path.dirname(HOOK), "..", "lib"),
                                 json.dumps([c for c, _ in cases])], env=ENV, capture_output=True, text=True).stdout or "null")
check("Fragezeichen-Regel (#552)", got == [e for _, e in cases], [c for (c, e), g in zip(cases, got or []) if e != g])

# 11d. #551: Codex's subagents show from their start until their end, its round
#      waits for them ("pending"), and the last one ending finishes it; a question
#      it asked without waiting (request_user_input_async) asks when its round ends.
ev10 = lambda name, **kw: run("--codex", event=dict({"session_id": "s10", "cwd": "/x/proj", "hook_event_name": name}, **kw))  # noqa: E731
done10 = lambda: [n for n in (json.load(open(NEWS)) if os.path.exists(NEWS) else []) if str(n.get("key", "")).startswith("done-s10")]  # noqa: E731
ev10("UserPromptSubmit", prompt="hilf")
st = state()
st["s10"]["since"] = time.time() - 120
with open(STATE, "w") as f:
    json.dump(st, f)
ev10("SubagentStart", agent_id="c1", agent_type="default")
check("Codex-Subagent ab dem Start, Rolle „default“ heißt Subagent",
      [(x["agent"], x["aid"], x.get("live")) for x in state()["s10"]["last"]] == [("Subagent", "c1", True)], f"{state()['s10']}")
ev10("Stop", last_assistant_message="Helfer läuft.")
check("Codex-Stop mit laufendem Subagent: pending, keine Fertigmeldung", state()["s10"]["state"] == "pending" and not done10())
ev10("SubagentStop", agent_id="c1", agent_type="default")
check("letzter Subagent endet: fertig, mit Meldung", state()["s10"]["state"] == "done" and state()["s10"]["last"] == []
      and [n["body"] for n in done10()] == ["Helfer läuft."], f"{done10()}")
ev10("UserPromptSubmit", prompt="noch einer")
ev10("SubagentStart", agent_id="c2", agent_type="worker")
ev10("UserPromptSubmit", prompt="und weiter")
check("neuer Prompt: laufender Subagent bleibt", [x["aid"] for x in state()["s10"]["last"]] == ["c2"])
ev10("PreToolUse", tool_name="request_user_input_async", tool_use_id="q1",
     tool_input={"questions": [{"title": "Welche  Farbe?", "options": ["Rot", "Blau"]}]})
ev10("PostToolUse", tool_name="request_user_input_async", tool_use_id="q1", tool_response="{\"accepted\":true}")
check("Frage ohne Warten: läuft nicht als Schritt", state()["s10"]["state"] == "working" and state()["s10"]["running"] == [])
ev10("PreToolUse", tool_name="Bash", tool_use_id="r1", review_only=True, tool_input={"command": "rm -rf build"})
check("Codex review_only: kein laufender Schritt, es folgt kein PostToolUse (#552)", state()["s10"]["running"] == [])
ev10("Stop", last_assistant_message="Welche Farbe?")
check("Runde endet mit offener Frage: fragt dich", [state()["s10"][k] for k in ("state", "tool", "detail")]
      == ["needs", "AskUserQuestion", "Welche Farbe?"] and "question" not in state()["s10"])
ev10("UserPromptSubmit", prompt="Blau")
check("Antwort als Prompt: arbeitet", state()["s10"]["state"] == "working")
ev10("Stop", last_assistant_message="Danke.")
check("danach wieder: pending (Subagent läuft noch)", state()["s10"]["state"] == "pending")

# 12. API errors and the auto mode's refusals end up as news with a clear text.
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "mach was"})
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "StopFailure", "error": "authentication_failed"})
s4 = state()["s4"]
check("StopFailure: Text im Zustand", s4["error"] is True and s4["error_text"] == "Anmeldung abgelaufen")
news = json.load(open(NEWS))
check("StopFailure: Meldung", news[-1]["level"] == "error" and news[-1]["title"] == "proj: Anmeldung abgelaufen"
      and news[-1]["body"] == "Im Terminal /login ausführen. „mach was“")
os.makedirs(os.path.join(RT, "omarchy-buddy"), exist_ok=True)
resets = time.time() + 600  # once: computed twice, the minute could change in between
with open(os.path.join(RT, "omarchy-buddy", "usage.json"), "w") as f:
    json.dump({"limits": {"five_hour": {"used": 100, "resets": resets}}}, f)
time.sleep(1.1)  # a news item per run: its key holds the run's start second
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "weiter"})
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "StopFailure", "error": "rate_limit"})
news = json.load(open(NEWS))
check("Limit: ab wann frei", news[-1]["title"] == "proj: Limit erreicht"
      and news[-1]["body"] == "Wieder frei ab " + time.strftime("%H:%M", time.localtime(resets)) + ". „weiter“")
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "PermissionDenied", "tool_name": "Bash",
           "tool_input": {"command": "rm -rf /"}, "reason": "[Irreversible Local Destruction]"})
news = json.load(open(NEWS))
check("Auto-Modus: still in den Verlauf", news[-1]["quiet"] is True and news[-1]["level"] == "warn"
      and news[-1]["body"] == "Bash: rm -rf / – [Irreversible Local Destruction]")

# 12b. "Verlauf speichern" (Frage 9): "ohne Text" keeps no prompt and no command,
# "gar nicht" keeps news.json in memory ($XDG_RUNTIME_DIR); switching moves it.
CONFIG = os.path.join(RT, "config", "omarchy-buddy", "config.json")
NEWS_RAM = os.path.join(RT, "omarchy-buddy", "news.json")
BUDDY = os.path.join(os.path.dirname(HOOK), "..", "lib", "buddy.py")
def history(mode):
    os.makedirs(os.path.dirname(CONFIG), exist_ok=True)
    with open(CONFIG, "w") as f:
        json.dump({"history": mode}, f)
    subprocess.run([sys.executable, BUDDY, "news", mode], env=ENV, check=True)
history("noText")
news = json.load(open(NEWS))
check("ohne Text: alte Prompts und Befehle aus news.json",
      [n["body"] for n in news[-3:]] == ["", "", ""] and not any("private" in n for n in news))
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "PermissionDenied", "tool_name": "Bash",
           "tool_input": {"command": "rm -rf /"}, "reason": "geheim"})
time.sleep(1.1)
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "geheim"})
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "StopFailure", "error": "authentication_failed"})
news = json.load(open(NEWS))
check("ohne Text: Sperre nur mit Werkzeug", news[-2]["body"] == "Bash")
check("ohne Text: Fehler ohne Prompt", news[-1]["body"] == "Im Terminal /login ausführen.")
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "Stop", "last_assistant_message": "Geheime Antwort hier."})
check("ohne Text: letzter Satz nicht gespeichert (#549)", state()["s4"]["reply"] == "")
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "UserPromptSubmit", "prompt": "geheim"})
run(event={"session_id": "s4", "cwd": "/x/proj", "hook_event_name": "Stop", "last_assistant_message": "Geheime Frage?"})
check("ohne Text: Frage am Ende fragt trotzdem, ohne ihren Text (#552)",
      [state()["s4"][k] for k in ("state", "tool", "detail", "reply")] == ["needs", "AskUserQuestion", "", ""])
count = len(news)
history("off")
check("gar nicht: news.json auf der Platte leer, alles im Speicher",
      json.load(open(NEWS)) == [] and len(json.load(open(NEWS_RAM))) == count and mode(NEWS_RAM) == 0o600)
subprocess.run([SAY, "im Speicher"], env=ENV, check=True)
check("gar nicht: Neues nur in den Speicher",
      json.load(open(NEWS)) == [] and json.load(open(NEWS_RAM))[-1]["title"] == "im Speicher")
history("full")
news = json.load(open(NEWS))
check("zurück auf voll: alles wieder auf der Platte, nichts doppelt, Speicherdatei weg",
      len(news) == count + 1 and len({n["time"] for n in news}) == len(news) and not os.path.exists(NEWS_RAM))
os.remove(CONFIG)

# 13. Status line: usage.json, one warning per window, the old status line runs.
STATUS = os.path.join(os.path.dirname(HOOK), "omarchy-buddy-statusline")
os.makedirs(os.path.join(RT, "state", "omarchy-buddy"), exist_ok=True)
with open(os.path.join(RT, "state", "omarchy-buddy", "statusline.json"), "w") as f:
    json.dump({"command": "cat >/dev/null; echo alte Zeile"}, f)
resets = int(time.time()) + 3600
line = {"session_id": "s5", "context_window": {"used_percentage": 71.6},
        "rate_limits": {"five_hour": {"used_percentage": 81, "resets_at": resets},
                        "seven_day": {"used_percentage": 12.34, "resets_at": resets + 86400}}}
before = len(json.load(open(NEWS)))
r = subprocess.run([STATUS], input=json.dumps(line), env=ENV, capture_output=True, text=True)
check("Statuszeile: alte Zeile läuft", r.stdout == "alte Zeile\n" and r.returncode == 0)
usage = json.load(open(os.path.join(RT, "omarchy-buddy", "usage.json")))
check("Statuszeile: usage.json", usage["limits"] == {"five_hour": {"used": 81, "resets": resets},
                                                      "seven_day": {"used": 12.3, "resets": resets + 86400}}
      and usage["sessions"]["s5"]["context"] == 72)
line["rate_limits"]["five_hour"]["used_percentage"] = 90
line["rate_limits"]["five_hour"]["resets_at"] = resets + 2
subprocess.run([STATUS], input=json.dumps(line), env=ENV, capture_output=True, text=True)
time.sleep(0.5)
news = json.load(open(NEWS))
check("Statuszeile: eine Warnung pro Fenster", len(news) == before + 1
      and news[-1]["title"] == "Claude: 5-Stunden-Limit zu 81 % verbraucht")
# limitWarn from config.json (0: never), before that from ui.json
os.makedirs(os.path.join(RT, "config", "omarchy-buddy"), exist_ok=True)
with open(os.path.join(RT, "config", "omarchy-buddy", "config.json"), "w") as f:
    json.dump({"limitWarn": 0}, f)
line["rate_limits"]["seven_day"]["used_percentage"] = 95
before = len(json.load(open(NEWS)))
subprocess.run([STATUS], input=json.dumps(line), env=ENV, capture_output=True, text=True)
time.sleep(0.5)
check("Statuszeile: limitWarn 0 in config.json warnt nie", len(json.load(open(NEWS))) == before)
# A reset at hh:30 that wobbles by a second is still the same window.
with open(os.path.join(RT, "config", "omarchy-buddy", "config.json"), "w") as f:
    json.dump({"limitWarn": 80}, f)
half = (int(time.time()) // 3600 + 5) * 3600 + 1800
line["rate_limits"]["seven_day"]["used_percentage"] = 12
before = len(json.load(open(NEWS)))
for wobble in (0, -1, 1):
    line["rate_limits"]["five_hour"] = {"used_percentage": 85, "resets_at": half + wobble}
    subprocess.run([STATUS], input=json.dumps(line), env=ENV, capture_output=True, text=True)
time.sleep(0.5)
check("Statuszeile: Reset um hh:30 wackelt, eine Warnung", len(json.load(open(NEWS))) == before + 1)
r = subprocess.run([STATUS], input="{kaputt", env=ENV, capture_output=True, text=True)
check("Statuszeile: kaputte Eingabe", r.returncode == 0 and r.stdout == "alte Zeile\n")
# A further Claude account (Omarchy 4.5: its own CLAUDE_CONFIG_DIR) keeps its
# limits apart; the main account's stay, the hook reads its session's own.
second = dict(ENV, CLAUDE_CONFIG_DIR="/x/accounts/claude/zweit/")
main_limits = json.load(open(os.path.join(RT, "omarchy-buddy", "usage.json")))["limits"]
line = {"session_id": "s6", "rate_limits": {"five_hour": {"used_percentage": 100, "resets_at": resets + 600}}}
subprocess.run([STATUS], input=json.dumps(line), env=second, capture_output=True, text=True)
usage = json.load(open(os.path.join(RT, "omarchy-buddy", "usage.json")))
check("Zweites Konto: eigene Limits, Hauptkonto unberührt", usage["limits"] == main_limits
      and usage["accounts"] == {"/x/accounts/claude/zweit": {"limits": {"five_hour": {"used": 100, "resets": resets + 600}}}})
time.sleep(0.5)
news = json.load(open(NEWS))
check("Zweites Konto: eigene Warnung, obwohl das Hauptkonto im selben Fenster schon gewarnt hat",
      news[-1]["title"] == "Claude: 5-Stunden-Limit zu 100 % verbraucht")
time.sleep(1.1)
subprocess.run([HOOK], input=json.dumps({"session_id": "s6", "cwd": "/x/proj", "hook_event_name": "StopFailure", "error": "rate_limit"}),
               env=second, capture_output=True, text=True)
check("Zweites Konto: „frei ab“ nach seinem Limit", json.load(open(NEWS))[-1]["body"]
      .startswith("Wieder frei ab " + time.strftime("%H:%M", time.localtime(resets + 600))))
same = dict(ENV, CLAUDE_CONFIG_DIR=os.path.expanduser("~/.claude"))
subprocess.run([STATUS], input=json.dumps(line), env=same, capture_output=True, text=True)
usage = json.load(open(os.path.join(RT, "omarchy-buddy", "usage.json")))
check("CLAUDE_CONFIG_DIR=~/.claude ist das Hauptkonto", usage["limits"]["five_hour"]["used"] == 100
      and list(usage["accounts"]) == ["/x/accounts/claude/zweit"])

# 14. Herkunft: eine Sitzung des Claude-Dienstes (claude --bg) liegt im
# Hintergrund, auch wenn ORCA_* aus dem Terminal geerbt ist, das den Dienst startete.
bg = dict(ENV, CLAUDE_CODE_SESSION_KIND="bg")
subprocess.run([HOOK], input=json.dumps({"hook_event_name": "SessionStart", "session_id": "bg1", "cwd": "/x/bg"}),
               env=bg, capture_output=True, text=True)
rec = state()["bg1"]
check("Herkunft: Claude-Dienst", rec.get("origin") == "daemon" and not rec.get("orca") and not rec.get("window"))
run(event={"hook_event_name": "SessionStart", "session_id": "or1", "cwd": "/x/or"})
# The hook walks the real process tree: run from a session of Claude's service, it is "daemon".
def under_daemon(pid=os.getpid()):
    while pid > 1:
        args = open(f"/proc/{pid}/cmdline", "rb").read().split(b"\0")
        if b"--bg-pty-host" in args or (os.path.basename(args[0]) == b"claude" and args[1:2] == [b"daemon"]):
            return True
        pid = int(open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[1])
    return False
if under_daemon():
    print("skip Herkunft: Orca (läuft unter Claudes Hintergrunddienst)")
else:
    check("Herkunft: Orca", state()["or1"].get("origin") == "orca" and state()["or1"].get("orca") is True)
# The window is looked up before the lock: hyprctl runs while every other hook may write.
lock_log = os.path.join(RT, "lock-log")
with open(os.path.join(stub, "hyprctl"), "w") as f:
    f.write(f'#!/bin/sh\nflock -n {os.path.join(RT, "omarchy-buddy", "lock")} true && echo frei >> {lock_log} || echo gesperrt >> {lock_log}\necho "[]"\n')
subprocess.run([HOOK], input=json.dumps({"hook_event_name": "UserPromptSubmit", "session_id": "lk1", "cwd": "/x/lk", "prompt": "x"}),
               env=dict(ENV, PATH=stub + os.pathsep + ENV["PATH"]), capture_output=True, text=True)
check("Fenster vor dem Lock gesucht", open(lock_log).read() == "frei\n" and state()["lk1"]["state"] == "working")

# 15. Beenden: SIGTERM nur an einen claude-Prozess, danach ist die Sitzung weg.
fake = os.path.join(RT, "claude")
shutil.copy(shutil.which("sleep"), fake)
victim = subprocess.Popen([fake, "60"])
other = subprocess.Popen(["sleep", "60"])
with open(STATE) as f:
    data = json.load(f)
def started(pid):
    return int(open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[19])


# (#444) the pid went to another session of the same agent: a claude with another start time; and a record from before, without one
reused, old = subprocess.Popen([fake, "60"]), subprocess.Popen([fake, "60"])
data["end1"] = {"state": "idle", "pid": victim.pid, "started": started(victim.pid), "updated": time.time()}
data["end2"] = {"state": "idle", "pid": other.pid, "started": started(other.pid), "updated": time.time()}
data["end3"] = {"state": "idle", "pid": reused.pid, "started": started(reused.pid) - 1, "updated": time.time()}
data["end4"] = {"state": "idle", "pid": old.pid, "updated": time.time()}
with open(STATE, "w") as f:
    json.dump(data, f)
threading.Thread(target=victim.wait, daemon=True).start()  # reap, as claude's parent would
run("--end", "end3")
run("--end", "end4")
check("Beenden: anderer claude unter derselben PID (andere Startzeit) bleibt", reused.poll() is None)
check("Beenden: Eintrag ohne Startzeit beendet nichts", old.poll() is None and "end4" in state())
run("--end", "end1")
run("--end", "end2")
check("Aufräumen: Eintrag, dessen PID ein anderer Prozess hat, ist weg", "end3" not in state() and "end4" in state())
reused.kill(); old.kill()
check("Beenden: claude beendet, Sitzung weg", victim.wait(timeout=2) == -signal.SIGTERM and "end1" not in state())
check("Beenden: fremder Prozess bleibt", other.poll() is None and "end2" in state())
other.kill()
check("Beenden: unbekannte Sitzung", run("--end", "gibtsnicht").returncode == 0)

# 16. A call from the island that does not fit (--decide whose empty
# request id got lost) returns at once instead of waiting for stdin.
p = subprocess.Popen([HOOK, "--decide", "s1", "allow"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                     stderr=subprocess.PIPE, env=ENV)
try:
    code = p.wait(timeout=5)
except subprocess.TimeoutExpired:
    p.kill()
    code = None
p.stdin.close()
check("--decide ohne Anfrage-ID hängt nicht", code == 0)

# 18. English after the system (and "language" in config.json wins).
en_env = dict(ENV, LANG="en_US.UTF-8", XDG_CONFIG_HOME=os.path.join(RT, "config-en"))
r = subprocess.run([HOOK], input=json.dumps({"hook_event_name": "Notification", "session_id": "s4", "cwd": "/x",
                                            "notification_type": "permission_prompt",
                                            "message": "Claude needs your permission to use Bash"}),
                   env=en_env, capture_output=True, text=True)
check("Englisch: Notification", state()["s4"]["detail"] == "Permission for Bash in the terminal")
os.makedirs(os.path.join(RT, "config-en", "omarchy-buddy"))
with open(os.path.join(RT, "config-en", "omarchy-buddy", "config.json"), "w") as f:
    json.dump({"language": "de"}, f)
subprocess.run([HOOK], input=json.dumps({"hook_event_name": "Notification", "session_id": "s5", "cwd": "/x",
                                        "notification_type": "elicitation_dialog", "message": ""}),
               env=en_env, capture_output=True, text=True)
check("config.json language gewinnt", state()["s5"]["detail"] == "Eingabe für einen MCP-Server im Terminal")

# 18b. state.json in a shape the hook did not write: start over instead of failing for good.
with open(STATE, "w") as f:
    json.dump([], f)
run(event={"hook_event_name": "SessionStart", "session_id": "s6", "cwd": "/x"})
check("state.json als Liste: neu angefangen", state().get("s6", {}).get("state") == "idle")
with open(STATE, "w") as f:
    json.dump({"z4": "x", "s6": {"state": "idle", "updated": time.time()}}, f)
run("--prune")
check("prune: Eintrag ohne Objekt weg", "z4" not in state() and "s6" in state())

# 18c. A long prompt is cut at a word end, with "…".
run(event={"hook_event_name": "UserPromptSubmit", "session_id": "s6", "cwd": "/x", "prompt": "wort " * 40})
check("Prompt am Wortende gekürzt", state()["s6"]["prompt"] == ("wort " * 23).strip() + "…")
run(event={"hook_event_name": "UserPromptSubmit", "session_id": "s6", "cwd": "/x", "prompt": "a" * 200})
check("Prompt ohne Leerzeichen hart gekürzt", state()["s6"]["prompt"] == "a" * 119 + "…")

# 18d. Many hooks at once (subagents, B24): the lock keeps every session.
crowd = [start({"hook_event_name": "UserPromptSubmit", "session_id": f"p{i}", "cwd": "/x", "prompt": f"Aufgabe {i}"})
         for i in range(40)]
for p in crowd:
    p.communicate(timeout=20)
check("40 Hooks gleichzeitig: alle Sitzungen da", all(state().get(f"p{i}", {}).get("prompt") == f"Aufgabe {i}" for i in range(40)))
check("40 Hooks gleichzeitig: alle mit Exit 0", all(p.returncode == 0 for p in crowd))

# 18e. A long terminal command (#168, lib/long-commands.sh → --command): into
# the news only while "longCommands" is on, its window is not in front and it
# did not start an agent; a click brings the window up.
cmd_home = os.path.join(RT, "cmd")
os.makedirs(os.path.join(cmd_home, "bin")); os.makedirs(os.path.join(cmd_home, "config", "omarchy-buddy"))
with open(os.path.join(cmd_home, "bin", "hyprctl"), "w") as f:
    f.write(f"""#!/bin/sh
case $1 in clients) echo '[{{"pid": {os.getpid()}, "address": "0xc0de"}}]' ;; activewindow) echo "{{\\"address\\": \\"$(cat {cmd_home}/front)\\"}}" ;; esac
""")
os.chmod(os.path.join(cmd_home, "bin", "hyprctl"), 0o755)
CMD_ENV = dict(ENV, PATH=os.path.join(cmd_home, "bin") + ":" + ENV["PATH"], XDG_STATE_HOME=os.path.join(cmd_home, "state"),
               XDG_CONFIG_HOME=os.path.join(cmd_home, "config"))


def command_news(command, status="0", front="0xother", config=None):
    for name, text in (("front", front), ("config/omarchy-buddy/config.json", json.dumps(config or {"longCommands": True}))):
        with open(os.path.join(cmd_home, name), "w") as f:
            f.write(text)
    shutil.rmtree(os.path.join(cmd_home, "state"), ignore_errors=True)
    subprocess.run([HOOK, "--command", status, "185", str(os.getpid())], input=command, text=True, env=CMD_ENV, timeout=10)
    try:
        return json.load(open(os.path.join(cmd_home, "state", "omarchy-buddy", "news.json")))
    except OSError:
        return []


n = command_news("make   build", "2")
check("langer Befehl: Meldung mit Befehl, Dauer, Exit-Code, Fenster",
      len(n) == 1 and n[0]["title"] == "Befehl fehlgeschlagen nach 3 min" and n[0]["body"] == "„make build“ (Exit-Code 2)"
      and n[0]["window"] == "0xc0de" and n[0]["level"] == "error" and n[0]["source"] == "terminal" and n[0]["private"])
ok = command_news("make build")
check("langer Befehl: Exit 0 ist gut, ohne Exit-Code",
      [(i["title"], i["body"], i["level"]) for i in ok] == [("Befehl fertig nach 3 min", "„make build“", "good")])
check("langer Befehl: Fenster vorne, keine Meldung", command_news("sleep 200", front="0xc0de") == [])
check("langer Befehl: ohne Einstellung keine Meldung", command_news("sleep 200", config={"longCommands": False}) == [])
check("langer Befehl: Agenten melden selbst",
      all(command_news(c) == [] for c in ("claude", "FOO=1 codex --yolo", "sudo -E /usr/bin/opencode", "pi")))
check("langer Befehl: Verlauf ohne Text, nur Exit-Code",
      [i["body"] for i in command_news("geheim", "1", config={"longCommands": True, "history": "noText"})] == ["Exit-Code 1"]
      and [i["body"] for i in command_news("geheim", config={"longCommands": True, "history": "noText"})] == [""])

# 18f. Private text (prompt, command, reason) never stands in a process's
# arguments, which other users can read in /proc/*/cmdline (#219): every
# Python process logs its own argv and the argv it starts (sitecustomize),
# bash and zsh run lib/long-commands.sh against the real hook.
SECRET = "GEHEIM-219"
spy = os.path.join(RT, "spy")
os.makedirs(os.path.join(spy, "home", ".local", "bin"))
os.symlink(os.path.abspath(HOOK), os.path.join(spy, "home", ".local", "bin", "omarchy-buddy-hook"))
with open(os.path.join(spy, "sitecustomize.py"), "w") as f:
    f.write("""import json, os, sys
def log(argv):
    with open(os.environ["ARGV_LOG"], "a") as f:
        f.write(json.dumps([str(a) for a in argv]) + "\\n")
log(sys.argv)
sys.addaudithook(lambda event, args: event == "subprocess.Popen" and log([args[1]] if isinstance(args[1], (str, bytes)) else args[1]))
""")
SPY_ENV = dict(CMD_ENV, PYTHONPATH=spy, ARGV_LOG=os.path.join(spy, "argv.log"), HOME=os.path.join(spy, "home"))
for name, text in (("front", "0xother"), ("config/omarchy-buddy/config.json", json.dumps({"longCommands": True}))):
    with open(os.path.join(cmd_home, name), "w") as f:
        f.write(text)
shutil.rmtree(os.path.join(cmd_home, "state"), ignore_errors=True)
spy_event = lambda name, **kw: json.dumps(dict(hook_event_name=name, session_id="spy", cwd="/x/proj", **kw))  # noqa: E731
for event in (spy_event("PermissionDenied", tool_name="Bash", tool_input={"command": "rm " + SECRET}, reason=SECRET),
              spy_event("UserPromptSubmit", prompt="Bau " + SECRET), spy_event("StopFailure", error="overloaded")):
    subprocess.run([HOOK], input=event, env=SPY_ENV, capture_output=True, text=True, timeout=10)
LONG = os.path.join(os.path.dirname(HOOK), "..", "lib", "long-commands.sh")
shells = [["bash", "--norc", "-i", "-c", f'. "$1"; set -o history; history -s "make {SECRET}"; '
           '_omarchy_buddy_start=$((SECONDS - 61)); false; _omarchy_buddy_precmd; sleep 2', "bash", LONG]]
if shutil.which("zsh"):
    shells.append(["zsh", "-f", "-i", "-c", f'. "$1"; _omarchy_buddy_start=$((SECONDS - 61)); _omarchy_buddy_cmd="make {SECRET}"; '
                   'false; _omarchy_buddy_precmd; sleep 2', "zsh", LONG])
# They stay a moment: the hook finds the terminal by the shell's parents.
shells = [subprocess.Popen(sh, env=SPY_ENV, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
          for sh in shells]
spy_news = []
for _ in range(100):  # the shells start the hook in the background
    try:
        spy_news = json.load(open(os.path.join(cmd_home, "state", "omarchy-buddy", "news.json")))
    except (OSError, ValueError):
        pass
    if sum(i["source"] == "terminal" for i in spy_news) == len(shells):
        break
    time.sleep(0.05)
for sh in shells:
    sh.wait(timeout=10)
spy_argv = open(SPY_ENV["ARGV_LOG"]).read().splitlines()
check("Private Texte (#219): Ablehnung, Fehler mit Prompt, lange Befehle kommen an",
      sum(SECRET in i["body"] for i in spy_news) == 2 + len(shells)
      and any("omarchy-buddy-say" in a for a in spy_argv) and any("--command" in a for a in spy_argv))
check("Private Texte (#219): in keinem argv", not [a for a in spy_argv if SECRET in a])

# 19. lib/texts.py: both languages complete, same placeholders.
sys.path.insert(0, os.path.join(os.path.dirname(HOOK), "..", "lib"))
# #158: an agent switched off in config.json leaves no trace, also Cursor
# (it runs Claude's hooks) and Codex; Claude is always on.
off_env = dict(ENV, XDG_CONFIG_HOME=os.path.join(RT, "config-off"))
os.makedirs(os.path.join(RT, "config-off", "omarchy-buddy"))
with open(os.path.join(RT, "config-off", "omarchy-buddy", "config.json"), "w") as f:
    json.dump({"agents": {"cursor-agent": False, "codex": False, "gemini": False, "claude": False}}, f)
prompt = lambda sid, **extra: json.dumps({"hook_event_name": "UserPromptSubmit", "session_id": sid, "cwd": RT, "prompt": "hallo", **extra})  # noqa: E731
for args, sid, extra in (([], "off-cursor", {"cursor_version": "2026.10"}), (["--codex"], "off-codex", {}),
                         (["--agent", "gemini"], "off-gemini", {"hook_event_name": "BeforeAgent"}), ([], "on-claude", {})):
    subprocess.run([HOOK, *args], input=prompt(sid, **extra), env=dict(off_env, OMARCHY_BUDDY_HOOK_WAIT="1"), capture_output=True, text=True)
time.sleep(0.3)
got = state()
check("Agent aus (#158): Cursor, Codex, Gemini hinterlassen nichts, Claude bleibt an",
      not any(k in got for k in ("off-cursor", "off-codex", "off-gemini")) and "on-claude" in got)

# 20. #547: since when a session waits; --prune reminds once after 5 min.
note = {"hook_event_name": "Notification", "session_id": "w1", "cwd": "/x/proj",
        "notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash"}
run(event=note)
first = state()["w1"]["waits_since"]
run(event=note)
check("Wartezeit: ab der ersten Rückfrage", state()["w1"]["waits_since"] == first)
reminders = lambda: [i for i in json.load(open(NEWS)) if i.get("key", "").startswith("remind-w1-")]  # noqa: E731


def waited(seconds):
    data = state()
    data["w1"]["waits_since"] = time.time() - seconds
    data["w1"].pop("pid", None)
    data["w1"].pop("window", None)
    with open(STATE, "w") as f:
        json.dump(data, f)


waited(240)
run("--prune")
check("Erinnerung: nicht vor 5 min", reminders() == [])
waited(301)
run("--prune")
run("--prune")
got = reminders()
check("Erinnerung: genau einmal, nur als Pop-up, mit Knopf zum Terminal",
      [(i["title"], i["body"], i.get("popup_only"), i.get("action")) for i in got]
      == [("Claude wartet seit 5 min auf dich", "In proj: Freigabe für Bash im Terminal", True, "orca")])
run(event={"hook_event_name": "SessionEnd", "session_id": "w1"})
# … also for a question it ended its round with (#552)
run(event={"session_id": "w2", "cwd": "/x/proj", "hook_event_name": "Stop", "last_assistant_message": "Soll ich mergen?"})
data = state()
data["w2"]["waits_since"] = time.time() - 301
data["w2"].pop("pid", None)
with open(STATE, "w") as f:
    json.dump(data, f)
run("--prune")
check("Erinnerung auch an eine Frage am Ende (#552)", [(i["title"], i["body"]) for i in json.load(open(NEWS))
      if i.get("key", "").startswith("remind-w2-")] == [("Claude wartet seit 5 min auf dich", "In proj: Soll ich mergen?")])
run(event={"hook_event_name": "SessionEnd", "session_id": "w2"})

import texts  # noqa: E402
check("Texte: gleiche Schlüssel", texts.TEXTS["de"].keys() == texts.TEXTS["en"].keys())
holes = lambda text: sorted(re.findall(r"{\w+}", text))  # noqa: E731
check("Texte: gleiche Platzhalter", all(holes(texts.TEXTS["de"][k]) == holes(texts.TEXTS["en"][k]) for k in texts.TEXTS["de"]))
check("Texte: jeder Fehler hat Text", all("error." + e in texts.TEXTS["de"] for e in texts.ERRORS))
check("Texte: Sprache wie die Insel", [texts.pick_language(*a) for a in (("auto", ["", "de_AT.UTF-8"]), ("auto", ["C", "de_DE"]),
                                                                         ("en", ["de_DE"]), (None, []))] == ["de", "en", "en", "en"])
check("Texte: Sprache wie Omarchy (4.5)", [texts.pick_language(*a) for a in (("auto", ["en_US"], "de\n"), ("auto", ["de_DE"], "fr"),
                                                                          ("auto", ["de_DE"], ""), ("de", [], "fr"))] == ["de", "en", "de", "de"])
lang_file = os.path.join(RT, "config-omarchy", "omarchy", "language")
os.makedirs(os.path.dirname(lang_file), exist_ok=True)
with open(lang_file, "w") as f:
    f.write("en\n")
r = subprocess.run([sys.executable, os.path.join(os.path.dirname(HOOK), "..", "lib", "texts.py"), "setup.shellSame"],
                   env=dict(ENV, XDG_CONFIG_HOME=os.path.join(RT, "config-omarchy")), capture_output=True, text=True)
check("Texte: folgen ~/.config/omarchy/language", r.stdout.strip() == "Omarchy: nothing to change.")

shutil.rmtree(RT, ignore_errors=True)
done()
