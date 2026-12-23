"use strict"
const test = require("node:test")
const assert = require("node:assert/strict")
const L = require("./lib/load").load("SessionLogic.js")

const NOW = 1_000_000

function session(fields) {
  return Object.assign({ id: "s", state: "idle", cwd: "/x/proj", name: "proj", tool: "", detail: "", prompt: "",
                         error: false, errorText: "", running: [], orca: false, requests: [], window: "",
                         pid: 0, started: 0, origin: "", updated: NOW, since: 0 }, fields)
}

function request(id, until, fields) {
  return Object.assign({ id: id, tool: "Bash", detail: "ls", full: "ls", always: "", agent: "", until: until, wait: 30 }, fields)
}

test("state.json lesen: Felder, Namen aus dem Ordner, Sortierung", () => {
  const raw = JSON.stringify({
    a: { state: "working", cwd: "/home/user/Projects/werkzeug/", updated: 5 },
    b: { state: "needs", cwd: "/x/web", updated: 9, requests: [{ id: "1-2", detail: "git push", until: 99 }] },
    c: { state: "done", updated: 1, error: true },
  })
  const list = L.parseSessions(raw)
  assert.deepEqual(list.map(s => s.id), ["b", "c", "a"])
  assert.equal(list[2].name, "werkzeug")
  assert.equal(list[1].name, "Claude")
  assert.equal(list[1].error, true)
  assert.deepEqual(list[0].requests, [{ id: "1-2", kind: "permission", tool: "", detail: "git push", full: "git push",
                                        always: "", description: "", agent: "", until: 99, wait: 30, truncated: false, edits: null, editsCut: false,
                                        questions: [] }])
})

test("kaputte oder leere Datei: keine Sitzungen", () => {
  assert.deepEqual(L.parseSessions("{kaputt"), [])
  assert.deepEqual(L.parseSessions(""), [])
  assert.deepEqual(L.parseSessions("null"), [])
})

test("Zustand: offene Anfrage, im Terminal gefragt, still, fertig verblasst", () => {
  assert.equal(L.stateOf(session({ state: "working", requests: [request("r", NOW + 10)] }), NOW), "needs")
  assert.equal(L.stateOf(session({ state: "needs", requests: [request("r", NOW - 1)] }), NOW), "needs")
  assert.equal(L.stateOf(session({ state: "needs", updated: NOW - 121 }), NOW), "asked")
  assert.equal(L.stateOf(session({ state: "working", updated: NOW - 180 }), NOW), "working")
  assert.equal(L.stateOf(session({ state: "working", updated: NOW - 181 }), NOW), "stale")
  assert.equal(L.stateOf(session({ state: "done", updated: NOW - 601 }), NOW), "idle")
})

test("Still: drei Minuten ohne Ereignis, bei einem Werkzeug mit eigenem Timeout länger", () => {
  const bash = (timeout) => ({ id: "t", tool: "Bash", detail: "npm test", agent: "", at: NOW - 400, timeout: timeout })
  assert.equal(L.stateOf(session({ state: "working", updated: NOW - 400, running: [bash(0)] }), NOW), "stale")
  assert.equal(L.stateOf(session({ state: "working", updated: NOW - 400, running: [bash(600)] }), NOW), "working")
  assert.equal(L.stateOf(session({ state: "working", updated: NOW - 661, running: [bash(600)] }), NOW), "stale")
  // A short timeout never shortens the three minutes.
  assert.equal(L.stateOf(session({ state: "working", updated: NOW - 150, running: [bash(30)] }), NOW), "working")
  const parsed = L.parseSessions(JSON.stringify({ a: { state: "working", running: [{ id: "t", timeout: 600 }, { id: "u" }] } }))
  assert.deepEqual(parsed[0].running.map(r => r.timeout), [600, 0])
})

test("Liste: nach 30 min weg, außer eine Anfrage wartet", () => {
  assert.equal(L.shown(session({ updated: NOW - 1800 }), NOW), true)
  assert.equal(L.shown(session({ updated: NOW - 1801 }), NOW), false)
  assert.equal(L.shown(session({ updated: NOW - 5000, requests: [request("r", NOW + 5)] }), NOW), true)
  const all = [session({ id: "a", state: "working" }), session({ id: "b", state: "working", updated: NOW - 2000 })]
  assert.equal(L.shownCount(all, NOW), 1)
  assert.equal(L.count(all, "working", NOW), 1)
  assert.equal(L.count(all, "stale", NOW), 1)
})

test("Rückfragen: eine pro Anfrage, Terminal-Frage ohne Anfrage, Blättern", () => {
  const sessions = [
    session({ id: "a", state: "needs", requests: [request("1", NOW + 5), request("2", NOW + 5), request("3", NOW - 5)] }),
    session({ id: "b", state: "needs" }),
    session({ id: "c", state: "working" }),
  ]
  const asks = L.asks(sessions, NOW)
  assert.deepEqual(asks.map(a => a.key), ["a/1", "a/2", "b"])
  assert.equal(asks[2].request, null)
  assert.equal(L.answerable(asks), true)
  assert.equal(L.answerable(asks.slice(2)), false)
  assert.equal(L.answerable([]), false)
  assert.equal(L.askPos(asks, "a/2"), 1)
  assert.equal(L.askPos(asks, "weg"), 0)
  assert.equal(L.pagedKey(asks, "b", 1), "a/1")
  assert.equal(L.pagedKey(asks, "a/1", -1), "b")
  assert.equal(L.pagedKey(asks.slice(0, 1), "a/1", 1), "a/1")
  assert.equal(L.hasRequests(sessions), true)
  assert.equal(L.hasRequests([sessions[1]]), false)
})

test("Warteschlange: beantwortbare vorne, die älteste zuerst", () => {
  // b fragt im Terminal und steht in der Sitzungsliste vorne, c fragte früher als a
  const sessions = [
    session({ id: "b", state: "needs", updated: NOW - 50 }),
    session({ id: "a", state: "needs", requests: [request("1", NOW + 80, { wait: 90 })] }),
    session({ id: "c", state: "needs", requests: [request("2", NOW + 20, { wait: 40 })] }),
  ]
  assert.deepEqual(L.asks(sessions, NOW).map(a => a.key), ["c/2", "a/1", "b"])
})

test("Warteschlange: die gezeigte Anfrage bleibt stehen, bis sie erledigt ist", () => {
  const ask = (key, req) => ({ key: key, request: req ? {} : null })
  const list = [ask("a/1", true), ask("b/2", true), ask("c", false)]
  assert.equal(L.shownKey(list, ""), "a/1", "anfangs die erste")
  assert.equal(L.shownKey(list, "b/2"), "b/2", "neue Ereignisse ändern nichts")
  assert.equal(L.shownKey(list.slice(1), "a/1"), "b/2", "erledigt: die nächste")
  assert.equal(L.shownKey(list, "c"), "a/1", "Terminal-Frage weicht einer beantwortbaren")
  assert.equal(L.shownKey([ask("c", false), ask("d", false)], "d"), "d")
  assert.equal(L.shownKey([], "a/1"), "")
})

test("Texte: Zeile unter der Sitzung und Kurztext der Rückfrage", () => {
  assert.equal(L.askText({ request: request("1", 0, { tool: "Edit", detail: "a.txt" }) }), "Edit: a.txt")
  assert.equal(L.askText({ request: null, session: session({ detail: "Claude needs your permission" }) }), "Claude needs your permission")
  assert.equal(L.askText({ request: null, session: session({}) }), "")
  // #551: eine Frage im Fenster des Agents (Codex) heißt „fragt dich“, ohne Werkzeugnamen davor
  const inWindow = { request: null, session: session({ tool: "AskUserQuestion", detail: "Welche Farbe?" }) }
  assert.deepEqual([L.askLabel(inWindow, "de"), L.askText(inWindow, "de")], ["fragt dich", "Welche Farbe?"])
  assert.equal(L.askLabel({ request: null, session: session({ tool: "Bash", detail: "ls" }) }, "de"), "braucht dich")
})

test("Übergänge: Änderung und frisch fertig", () => {
  const before = { a: "working", b: "done" }
  const next = [session({ id: "a", state: "done" }), session({ id: "b", state: "done" }), session({ id: "c", state: "done" })]
  assert.deepEqual(L.transitions(before, next), { changed: true, finished: ["a"] })
  assert.deepEqual(L.transitions(L.statesOf(next), next), { changed: false, finished: [] })
})

test("Anfragearten: Frage und Plan lesen, Kurztexte", () => {
  const [q, p, x] = L.parseRequests([
    { id: "1", kind: "question", tool: "AskUserQuestion", detail: "Welche Farbe?",
      questions: [{ question: "Welche Farbe?", header: "Farbe", options: [{ label: "Rot" }, { description: "ohne Label" }] }, {}] },
    { id: "2", kind: "plan", tool: "ExitPlanMode", detail: "Farben anlegen", full: "# Farben anlegen" },
    { id: "3", kind: "komisch", questions: [{ question: "?" }] }])
  assert.deepEqual(q.questions, [{ question: "Welche Farbe?", header: "Farbe", multiSelect: false,
                                   options: [{ label: "Rot", description: "" }] }])
  assert.equal(p.kind, "plan")
  assert.equal(x.kind, "permission")
  assert.deepEqual(x.questions, [])
  assert.equal(L.askText({ request: q }), "Welche Farbe?")
  assert.equal(L.askText({ request: p }), "Plan: Farben anlegen")
  assert.equal(L.askLabel({ request: q }), "fragt dich")
  assert.equal(L.askLabel({ request: p }), "Plan zur Freigabe")
  assert.equal(L.askLabel({ request: x }), "braucht dich")
  assert.equal(L.askLabel({ request: null }), "braucht dich")
})

test("Antworten auf Fragen: auswählen, eigene Antwort, fertig, Reihenfolge", () => {
  const farbe = { question: "Farbe?", multiSelect: false, options: [{ label: "Rot" }, { label: "Blau" }] }
  const tiere = { question: "Tiere?", multiSelect: true, options: [{ label: "Hund" }, { label: "Katze" }, { label: "Maus" }] }
  let sel = {}
  assert.equal(L.answersComplete([farbe, tiere], sel), false)
  sel = L.toggleOption(sel, farbe, "Rot")
  sel = L.toggleOption(sel, farbe, "Blau")
  assert.deepEqual(sel["Farbe?"], ["Blau"], "eine Auswahl ersetzt die andere")
  sel = L.toggleOption(sel, tiere, "Maus")
  sel = L.toggleOption(sel, tiere, "Hund")
  sel = L.toggleOption(sel, tiere, "Katze")
  sel = L.toggleOption(sel, tiere, "Katze")
  assert.equal(L.chosen(sel, "Tiere?", "Hund"), true)
  assert.equal(L.chosen(sel, "Tiere?", "Katze"), false)
  assert.equal(L.answersComplete([farbe, tiere], sel), true)
  assert.deepEqual(L.answerPayload([farbe, tiere], sel), { "Farbe?": "Blau", "Tiere?": "Hund, Maus" })
  // Own text: replaces the choice when only one counts, joins it otherwise.
  sel = L.setOwnAnswer(sel, farbe, "  Lila\n ")
  sel = L.setOwnAnswer(sel, tiere, "Pferd")
  assert.equal(L.ownAnswer(sel, farbe), "Lila")
  assert.deepEqual(L.answerPayload([farbe, tiere], sel), { "Farbe?": "Lila", "Tiere?": "Hund, Maus, Pferd" })
  sel = L.setOwnAnswer(sel, tiere, "")
  assert.deepEqual(L.answerPayload([farbe, tiere], sel), { "Farbe?": "Lila", "Tiere?": "Hund, Maus" })
  // "Eigene Antwort" is a row like the options: marked with a text or an open field.
  assert.equal(L.marked(sel, farbe, "", false), true)
  assert.equal(L.marked(sel, farbe, "Blau", false), false)
  let pick = L.toggleOption({}, farbe, "Blau")
  assert.equal(L.marked(pick, farbe, "", false), false)
  assert.equal(L.marked(pick, farbe, "", true), true, "Feld offen: markiert")
  assert.equal(L.marked(pick, farbe, "Blau", true), false, "eine Auswahl: die ersetzte nicht mehr")
  pick = L.toggleOption({}, tiere, "Hund")
  assert.equal(L.marked(pick, tiere, "Hund", true), true, "mehrere: bleibt markiert")
  assert.equal(L.answersAtOnce([farbe]), true)
  assert.equal(L.answersAtOnce([tiere]), false)
  assert.equal(L.answersAtOnce([farbe, farbe]), false)
})

test("Laufband: Werkzeug in Worten, neuestes, mehrere Sitzungen", () => {
  assert.equal(L.toolText({ tool: "Bash", detail: "npm test", agent: "" }), "$ npm test")
  assert.equal(L.toolText({ tool: "Read", detail: "/x/proj/src/a.js", agent: "" }), "liest a.js")
  assert.equal(L.toolText({ tool: "Grep", detail: "TODO", agent: "Explore" }), "sucht TODO (Explore)")
  assert.equal(L.toolText({ tool: "mcp__orca__terminal_list", detail: "", agent: "" }), "orca: terminal_list")
  assert.equal(L.toolText({ tool: "ToolSearch", detail: "select:X", agent: "" }), "ToolSearch: select:X")
  const run = (id, tool, detail, at) => ({ id: id, tool: tool, detail: detail, agent: "", at: at })
  const a = session({ id: "a", name: "web", state: "working", running: [run("1", "Bash", "npm test", NOW - 5), run("2", "Read", "x.md", NOW - 9)] })
  const b = session({ id: "b", name: "api", state: "working", updated: NOW - 1 })
  assert.equal(L.currentTool(a, NOW).id, "1")
  assert.equal(L.workText(b, NOW), "überlegt …")
  assert.equal(L.ticker([a], NOW), "$ npm test")
  assert.equal(L.ticker([a, b], NOW), "api: überlegt …")
  assert.equal(L.ticker([session({ state: "done" })], NOW), "")
  assert.equal(L.currentTool(session({ state: "needs", running: a.running, requests: [request("r", NOW + 5)] }), NOW), null)
  assert.deepEqual(L.parseSessions(JSON.stringify({ s: { state: "working", running: [{ id: "t", tool: "Bash", at: 3 }] } }))[0].running,
                   [{ id: "t", tool: "Bash", detail: "", agent: "", aid: "", at: 3, timeout: 0, failed: false, live: false }])
})

test("Nutzung: Kontext je Sitzung (die Limits zeigt Omarchys Agents-Panel)", () => {
  const u = L.parseUsage(JSON.stringify({ limits: { five_hour: { used: 81.6, resets: 1 } },
                                          sessions: { s: { context: 72 }, k: { context: 20 } } }))
  assert.deepEqual(Object.keys(u), ["sessions"])
  assert.deepEqual(L.contextNote(u, { id: "s" }), { text: "Kontext 72 %", warn: true })
  assert.deepEqual(L.contextNote(u, { id: "k" }), { text: "Kontext 20 %", warn: false })
  assert.deepEqual(L.contextNote(u, { id: "fehlt" }), { text: "", warn: false })
  assert.equal(L.parseUsage('{"sessions": {"x": null}}').sessions.x.context, 0)
  assert.deepEqual(L.parseUsage("kaputt").sessions, {})
})

test("Plan: Überschriften werden fette Zeilen", () => {
  assert.equal(L.planMarkdown("# Plan: A\n\n## Context\nText mit # drin\n### Schritte ##"),
               "**Plan: A**  \n\n\n**Context**  \nText mit # drin\n\n**Schritte**  ")
  // A heading after a list starts a paragraph of its own instead of joining the last item.
  assert.equal(L.planMarkdown("- eins\n- zwei\n## Schritt 2\nText"), "- eins\n- zwei\n\n**Schritt 2**  \nText")
  assert.equal(L.planMarkdown(""), "")
})

test("Hintergrund: Claude-Dienst, verschwundenes Fenster, Orca bleibt erreichbar", () => {
  const wins = ["0xabc", "def"]
  assert.equal(L.background(session({ origin: "daemon" }), wins), true)
  assert.equal(L.background(session({ origin: "daemon" }), []), true)
  assert.equal(L.background(session({ window: "abc", origin: "terminal" }), wins), false)
  assert.equal(L.background(session({ window: "0xdef" }), wins), false)
  assert.equal(L.background(session({ window: "0x999" }), wins), true)
  assert.equal(L.background(session({ window: "" }), wins), true)
  assert.equal(L.background(session({ window: "0x999", orca: true }), wins), false)
  // Hyprland noch nicht gelesen: nichts als Hintergrund melden
  assert.equal(L.background(session({ window: "0x999" }), []), false)
})

test("Hintergrund: zählen (nur sichtbare), beenden nur mit pid und Startzeit", () => {
  const wins = ["0xabc"]
  const list = [session({ id: "a", window: "0xabc" }), session({ id: "b", origin: "daemon", pid: 7, started: 99 }),
                session({ id: "c", window: "0x1", updated: NOW - 4000 }), session({ id: "d", window: "0x2" })]
  assert.equal(L.backgroundCount(list, NOW, wins), 2)
  assert.equal(L.canEnd(list[1], wins), true)
  assert.equal(L.canEnd(list[3], wins), false)
  assert.equal(L.canEnd(session({ window: "0xabc", pid: 7, started: 99 }), wins), false)
  // #444: ein Eintrag von vor 1.5.1 hat keine Startzeit – der Hook würde nichts beenden
  assert.equal(L.canEnd(session({ origin: "daemon", pid: 7 }), wins), false)
  assert.deepEqual(L.parseSessions(JSON.stringify({ x: { pid: 42, started: 99, origin: "daemon" } })).map(s => [s.pid, s.started, s.origin]),
                   [[42, 99, "daemon"]])
})

test("Beenden: Rückfrage nennt die Sitzung, warnt, wenn sie arbeitet", () => {
  assert.equal(L.endQuestion(session({ name: "web" }), NOW), "„web“ beenden?")
  assert.equal(L.endQuestion(session({ name: "web", state: "working" }), NOW), "„web“ beenden? Claude arbeitet gerade noch.")
})

test("Sortierung nach dem Zustand jetzt, nicht dem gespeicherten", () => {
  const a = session({ id: "a", state: "working", updated: NOW - 1000 })   // still → stale
  const b = session({ id: "b", state: "done", updated: NOW - 700 })       // verblasst → idle
  const c = session({ id: "c", state: "idle", updated: NOW - 10, requests: [request("r", NOW + 5)] })  // needs
  const d = session({ id: "d", state: "working", updated: NOW - 5 })
  const sorted = L.sortSessions([a, b, c, d], NOW)
  assert.deepEqual(sorted.map(s => s.id), ["c", "d", "a", "b"])
  assert.equal(L.sameOrder(sorted, [c, d, a, b]), true)
  assert.equal(L.sameOrder(sorted, [a, b, c, d]), false)
  assert.equal(L.sameOrder(sorted, [c, d, a]), false)
  // gleicher Zustand: wer am längsten wartet, zuerst
  assert.deepEqual(L.sortSessions([d, session({ id: "e", state: "working", updated: NOW - 50 })], NOW).map(s => s.id), ["e", "d"])
  // parseSessions sortiert mit der Uhr
  const raw = JSON.stringify({ x: { state: "working", updated: NOW - 1000 }, y: { state: "done", updated: NOW - 10 } })
  assert.deepEqual(L.parseSessions(raw, NOW).map(s => s.id), ["y", "x"])
})

test("Ausblenden pro Zeile: bis zum nächsten Hook-Ereignis, nie mit offener Anfrage", () => {
  const a = session({ id: "a", state: "done", updated: NOW - 60 })
  const b = session({ id: "b", state: "working" })
  let hidden = L.hide({}, [a, b], a)
  assert.deepEqual(hidden, { a: NOW - 60 })
  assert.equal(L.shown(a, NOW, hidden), false)
  assert.equal(L.shown(b, NOW, hidden), true)
  assert.equal(L.shownCount([a, b], NOW, hidden), 1)
  // neues Ereignis: wieder da, und die Notiz fällt beim nächsten Lesen weg
  const a2 = session({ id: "a", state: "working", updated: NOW })
  assert.equal(L.shown(a2, NOW, hidden), true)
  assert.deepEqual(L.hide(hidden, [a2, b], null), {})
  // Sitzung beendet: Notiz weg
  assert.deepEqual(L.hide(hidden, [b], null), {})
  assert.deepEqual(L.hide(hidden, [a, b], null), { a: NOW - 60 })
  // offene Anfrage zeigt sie trotzdem, und ausblenden geht dann nicht
  const asking = session({ id: "a", updated: NOW - 60, requests: [request("r", NOW + 5)] })
  assert.equal(L.shown(asking, NOW, hidden), true)
  assert.equal(L.canHide(asking, NOW), false)
  assert.equal(L.canHide(a, NOW), true)
  // Laufband ohne ausgeblendete
  const w = session({ id: "w", state: "working" })
  assert.equal(L.ticker([w], NOW, L.hide({}, [w], w)), "")
  assert.equal(L.ticker([w], NOW), "überlegt …")
})

test("Pille: gekürzter Befehl, offene Fragen neben „Antworten“", () => {
  const [a, b] = L.parseRequests([{ id: "1", full: "x …", truncated: true }, { id: "2", truncated: "ja" }])
  assert.equal(a.truncated, true)
  assert.equal(b.truncated, false)
  const farbe = { question: "Farbe?", options: [{ label: "Rot" }] }
  const tiere = { question: "Tiere?", multiSelect: true, options: [{ label: "Hund" }] }
  assert.equal(L.openText([farbe, tiere], {}, "de"), "noch 2 Fragen offen")
  assert.equal(L.openText([farbe, tiere], { "Farbe?": ["Rot"] }, "de"), "noch 1 Frage offen")
  assert.equal(L.openText([farbe, tiere], { "Farbe?": ["Rot"], "Tiere?": ["Hund"] }, "de"), "")
  assert.equal(L.openText([farbe, tiere], undefined, "en"), "2 questions still open")
})

test("Plan: Links in Theme-Farbe, Bilder und Sonderzeichen", () => {
  assert.equal(L.planLinks("Siehe [die Doku](https://x.org/a?b=1&c=2) hier.", "#e0a050"),
    'Siehe <a href="https://x.org/a?b=1&amp;c=2" style="color:#e0a050">die Doku</a> hier.')
  assert.equal(L.planLinks("![Bild](a.png) und [a<b](u)", "#fff"),
    '<a href="a.png" style="color:#fff">Bild</a> und <a href="u" style="color:#fff">a&lt;b</a>')
  assert.equal(L.planLinks("![](https://x/p.png)", "#fff"), '<a href="https://x/p.png" style="color:#fff">https://x/p.png</a>')
  assert.equal(L.planLinks('<img src="https://x/p.png"> a < b', "#fff"), '&lt;img src="https://x/p.png"> a < b')
  assert.equal(L.planLinks("`<img src=x>` und [l](u)\n```\n<b>[l](u)\n```", "#fff").replace(/\u200b/g, ""),
    '`<img src=x>` und <a href="u" style="color:#fff">l</a>\n```\n<b>[l](u)\n```', "Code sieht aus wie vorher")
  assert.equal(L.planLinks("ohne Links", "#fff"), "ohne Links")
})

test("Plan: kein Bild lädt aus dem Netz, egal wie geschrieben (#148)", () => {
  const noImage = (md, why) => assert.ok(!/!\[|<img/i.test(L.planLinks(md, "#fff")), why + ": " + L.planLinks(md, "#fff"))
  noImage('![x](https://a/?d=GEHEIM "t")', "mit Titel")
  noImage("![x](https://a/p.png 't')", "Titel in einfachen Anführungszeichen")
  noImage("![x](<https://a/p q.png>)", "Adresse in spitzen Klammern")
  noImage("![x][r]\n\n[r]: https://a/p.png", "Referenz")
  noImage("![x][]\n\n[x]: https://a/p.png", "leere Referenz")
  noImage("![x]\n\n[x]: https://a/p.png", "Kurzreferenz")
  noImage("[![x](https://a/p.png)](https://a)", "Bild im Link")
  noImage('<IMG SRC="https://a/p.png">', "HTML-img groß")
  noImage('<p><img src="https://a/p.png"></p>', "HTML-img im Block")
  noImage("<https://a/p.png> und <a@b.de>", "Autolinks")
  assert.equal(L.planLinks('![x](https://a/p.png "t")', "#fff"), '[x](https://a/p.png "t")', "bleibt ein Link")
  assert.equal(L.planLinks("<https://a/p.png>", "#fff"), "&lt;https://a/p.png>", "Autolink als Text")
  assert.equal(L.planLinks("`![x](u)`", "#fff").replace(/\u200b/g, ""), "`![x](u)`", "Code sieht aus wie vorher")
  // #226: where we see code but Qt's reader does not, nothing may load either
  noImage("``![x](https://a/p.png)`", "ungleiche Backticks")
  noImage("`![x](https://a/p.png)``", "ungleiche Backticks, andersherum")
  noImage("``<img src=https://a/p.png>`", "HTML-img zwischen ungleichen Backticks")
  noImage("~~~\n```\n![x](https://a/p.png)\n<img src=https://a/p.png>", "Zaun, der nicht schließt")
  noImage("```\n![x](https://a/p.png)", "Zaun ohne Ende")
})

test("Countdown: Sekunden unter einer Minute, darüber Minuten", () => {
  assert.equal(L.countdownText(302), "noch 5 min, danach fragt das Terminal")
  assert.equal(L.countdownText(60), "noch 1 min, danach fragt das Terminal")
  assert.equal(L.countdownText(58.2), "noch 59 s, danach fragt das Terminal")
  assert.equal(L.countdownText(29.5), "noch 30 s, danach fragt das Terminal")
  assert.equal(L.countdownText(0), "noch 0 s, danach fragt das Terminal")
})

test("Codex-Sitzungen: Agent, Name, Zeichen (#130)", () => {
  const list = L.parseSessions(JSON.stringify({
    a: { state: "working", cwd: "/x/web", updated: NOW, agent: "codex" },
    b: { state: "idle", updated: NOW },
    c: { state: "idle", updated: NOW, agent: "amp" },
  }), NOW)
  const by = id => list.find(s => s.id === id)
  assert.equal(by("a").agent, "codex")
  assert.equal(by("b").agent, "claude", "vor #130 ohne Agent: Claude")
  assert.equal(by("c").agent, "claude", "Unbekanntes wird Claude")
  assert.equal(L.parseSessions(JSON.stringify({ d: { agent: "codex", updated: NOW } }), NOW)[0].name, "Codex")
  assert.equal(L.agentMark("codex"), "\uec81")
  assert.equal(L.agentMark("claude"), "\uec82")
  assert.equal(L.agentName("codex"), "Codex")
  assert.equal(L.defaultAgentName("claude\n"), "Claude", "Omarchys Standard (#131)")
  assert.equal(L.defaultAgentName("opencode\n"), "opencode", "unbekannt: Omarchys Wort")
  assert.equal(L.defaultAgentName("cursor-agent\n"), "Cursor", "Omarchys Schlüssel (#141)")
  assert.equal(L.defaultAgentName(""), "", "kein Standard: nichts")
  assert.equal(L.defaultAgentName("\n"), "")
  for (const a of Object.keys(L.agents)) assert.ok(L.agents[a].name && L.agents[a].mark, a + ": Name und Zeichen")
  assert.equal(L.endQuestion(session({ name: "web", state: "working", agent: "codex" }), NOW), "„web“ beenden? Codex arbeitet gerade noch.")
})

test("Codex unterbrochen (Escape): eigener Zustand bis zum nächsten Prompt (#130)", () => {
  const s = session({ state: "interrupted", agent: "codex", updated: NOW - 4000 })
  assert.equal(L.stateOf(s, NOW), "interrupted")
  assert.equal(L.restText(s, NOW).text, "unterbrochen")
  assert.equal(L.restText(s, NOW, "en").text, "interrupted")
  const order = L.sortSessions([s, session({ id: "w", state: "working" }), session({ id: "i", state: "idle" })], NOW)
  assert.deepEqual(order.map(x => x.state), ["working", "interrupted", "idle"])
})

test("Codex: wer braucht dich, wer arbeitet, apply_patch im Ticker (#130)", () => {
  const codexAsks = session({ id: "c", agent: "codex", state: "needs", requests: [request("1-1", NOW + 20)] })
  const claudeAsks = session({ id: "k", agent: "claude", state: "needs", requests: [request("2-2", NOW + 20, { wait: 30, until: NOW + 25 })] })
  assert.equal(L.needsMark([codexAsks], NOW), "\uec81")
  assert.equal(L.needsMark([codexAsks, claudeAsks], NOW), "\uec81", "die älteste Anfrage zuerst")
  assert.equal(L.needsMark([], NOW), "\uec82")
  assert.equal(L.workingAgent([session({ state: "working", agent: "codex" })], NOW), "codex")
  assert.equal(L.workingAgent([session({ id: "1", state: "working", agent: "codex" }), session({ id: "2", state: "working" })], NOW), "claude")
  assert.equal(L.toolText({ tool: "apply_patch", detail: "a.txt, neu/b.txt", agent: "" }, "de"), "ändert a.txt, neu/b.txt")
})

test("Weitere Agents: Name, Zeichen, Abschnitt (#141)", () => {
  const list = L.parseSessions(JSON.stringify({
    g: { state: "working", cwd: "/x/a", updated: NOW, agent: "gemini" },
    k: { state: "needs", cwd: "/x/b", updated: NOW, agent: "crush" },
    x: { state: "idle", updated: NOW, agent: "grok" },
  }), NOW)
  assert.deepEqual(list.map(s => s.agent).sort(), ["crush", "gemini", "grok"])
  for (const a of ["gemini", "crush", "grok", "cursor-agent", "copilot"]) {
    assert.ok(L.agentName(a) !== "Claude", a + " hat einen Namen")
    assert.ok(L.agentMark(a) !== L.agentMark("claude"), a + " hat ein eigenes Zeichen")
  }
  assert.equal(L.needsMark(list, NOW), L.agentMark("crush"), "Zeichen der fragenden Sitzung")
  assert.equal(L.workingAgent(list, NOW), "gemini")
})

test("Datei-Änderung: edits für den Diff, nur bei Freigaben", () => {
  const edits = [{ file: "/x/a", old: "1", new: "2", created: false }]
  const [r] = L.parseRequests([{ id: "1", tool: "Edit", edits: edits, edits_cut: true }])
  assert.deepEqual(r.edits, edits)
  assert.equal(r.editsCut, true)
  assert.equal(L.parseRequests([{ id: "2", kind: "plan", edits: edits }])[0].edits, null)
  assert.equal(L.parseRequests([{ id: "3", edits: "kaputt" }])[0].edits, null)
})

test("Für dich (#175): wartende Sitzungen oben, die übrigen darunter", () => {
  const list = [session({ id: "a", state: "working" }),
                session({ id: "b", state: "needs", requests: [request("r", NOW + 10)] }),
                session({ id: "c", state: "needs", updated: NOW - 121 }),
                session({ id: "d", state: "done" })]
  assert.deepEqual(L.forYouPart(list, NOW, true).map(s => s.id), ["b"])
  assert.deepEqual(L.forYouPart(list, NOW, false).map(s => s.id), ["a", "c", "d"])
})

test("Leerzustand Agents (#192): die gefundenen in der Reihenfolge der Insel, Unbekanntes fällt weg", () => {
  assert.deepEqual(L.foundAgents("codex\nclaude\nwas-neues\n").map(a => a.name), ["Claude", "Codex"])
  assert.equal(L.foundAgents("claude")[0].mark, L.agentMark("claude"))
  assert.deepEqual(L.foundAgents(""), [])
})

test("Tastatur (#193, B10): die sichere Antwort der ältesten Anfrage bekommt den Fokus", () => {
  const perm = session({ id: "a", state: "needs", requests: [request("r1", NOW + 20)] })
  const plan = session({ id: "b", state: "needs", requests: [request("r2", NOW + 10, { kind: "plan" })] })
  const question = session({ id: "c", state: "needs", requests: [request("r3", NOW + 5, { kind: "question",
    questions: [{ question: "Farbe?", header: "", multiSelect: false, options: [{ label: "Rot" }, { label: "Blau" }] }] })] })
  assert.equal(L.keyboardTarget(L.asks([perm], NOW)), "list|a/r1|deny")
  assert.equal(L.keyboardTarget(L.asks([plan], NOW)), "list|b/r2|revise")
  assert.equal(L.keyboardTarget(L.asks([question], NOW)), "list|c/r3|Farbe?|Rot")
  assert.equal(L.keyboardTarget(L.asks([perm, question], NOW)), "list|c/r3|Farbe?|Rot", "die älteste zuerst")
  assert.equal(L.keyboardTarget(L.asks([session({ state: "needs" })], NOW)), "", "fragt nur im Terminal")
  assert.equal(L.keyboardTarget([]), "")
})

test("Anfrage: Claudes Beschreibung kommt mit (#193, B9)", () => {
  const r = L.parseRequests([{ id: "1", detail: "rm -rf build/", description: "Build-Ordner leeren" }, { id: "2", detail: "ls" }])
  assert.deepEqual(r.map(x => x.description), ["Build-Ordner leeren", ""])
})

// #398: the stack of requests, its header, chips and context lines.
const askOf = (sid, rid, fields) => ({ key: rid ? sid + "/" + rid : sid, session: session(Object.assign({ id: sid, name: sid }, fields)),
                                       request: rid ? request(rid, NOW + 20, (fields || {}).req) : null })
const marks = stack => stack.map(it => (it.done ? "-" : "") + it.key).join(" ")

test("Stapel: Kopfzeile ist der Platz der gezeigten, Neue lassen die Gesamtzahl wachsen, leer beginnt neu", () => {
  const a = askOf("a", "1"), b = askOf("b", "2"), c = askOf("c", "3"), d = askOf("d", "4")
  let stack = L.stackNext([], [a])
  assert.equal(L.stackHeader(stack, "a/1", "de"), "", "eine allein: keine Kopfzeile")
  stack = L.stackNext(stack, [a, b, c])
  assert.equal(L.stackHeader(stack, "a/1", "de"), "Rückfrage 1 von 3")
  assert.equal(L.stackHeader(stack, "c/3", "de"), "Rückfrage 3 von 3", "ohne Antwort zur dritten geblättert (#399)")
  assert.equal(L.chips(stack, "c/3", 5).chips.findIndex(ch => ch.current), 2, "Zahl und hervorgehobene Marke sagen dasselbe")
  stack = L.stackNext(stack, [b, c])
  assert.equal(marks(stack), "-a/1 b/2 c/3")
  assert.equal(L.stackHeader(stack, "b/2", "de"), "Rückfrage 2 von 3", "der Reihe nach beantwortet: 1, 2, 3")
  assert.equal(L.stackHeader(stack, "b/2", "en"), "Request 2 of 3")
  assert.equal(L.stackHeader(stack, "a/1", "de"), "Rückfrage 2 von 3", "die gezeigte ist erledigt: die erste, die noch wartet")
  stack = L.stackNext(stack, [b, c, d])
  assert.equal(L.stackHeader(stack, "b/2", "de"), "Rückfrage 2 von 4", "neue dazu: Gesamtzahl wächst")
  // die mittlere zuerst beantwortet: die erledigte zählt mit, c bleibt die dritte
  assert.equal(L.stackHeader(L.stackNext(stack, [b, d]), "d/4", "de"), "Rückfrage 4 von 4")
  assert.equal(L.stackHeader(L.stackNext(stack, [b, d]), "b/2", "de"), "Rückfrage 2 von 4")
  stack = L.stackNext(stack, [d])
  assert.equal(marks(stack), "-a/1 -b/2 -c/3 d/4")
  assert.equal(L.stackHeader(stack, "d/4", "de"), "Rückfrage 4 von 4", "die letzte: Kopfzeile bleibt")
  assert.deepEqual(L.stackNext(stack, []), [], "alles beantwortet: der Stapel beginnt neu")
  assert.equal(L.stackHeader(L.stackNext([], [d]), "d/4", "de"), "")
  assert.deepEqual(L.stackNext(stack, [d]), stack)
})

test("Stapel: verschwunden zählt als erledigt, abgelaufen geht im Terminal als dieselbe weiter", () => {
  const a = askOf("a", "1"), a2 = askOf("a", "2"), b = askOf("b", "2"), c = askOf("c", "")
  // Sitzung b endet (oder im Terminal beantwortet): erledigt, die Zahl läuft nie rückwärts
  let stack = L.stackNext(L.stackNext([], [a, b, c]), [a, c])
  assert.equal(marks(stack), "a/1 -b/2 c")
  assert.equal(L.stackHeader(stack, "c", "de"), "Rückfrage 3 von 3")
  // a/1 läuft ab: Sitzung a fragt jetzt im Terminal, dieselbe Rückfrage, nicht 3 von 4
  stack = L.stackNext(stack, [c, askOf("a", "")])
  assert.equal(marks(stack), "c -b/2 a")
  assert.equal(L.stackHeader(stack, "a", "de"), "Rückfrage 3 von 3", "im Terminal weiter: dieselbe Rückfrage, nicht 4 von 4")
  // zwei Anfragen einer Sitzung laufen ab: eine geht im Terminal weiter, die andere ist erledigt
  stack = L.stackNext(L.stackNext([], [a, a2]), [askOf("a", "")])
  assert.equal(marks(stack), "a -a/2")
  // die Terminal-Frage verblasst (120 s still): erledigt
  stack = L.stackNext(L.stackNext([], [a, c]), [a])
  assert.equal(marks(stack), "a/1 -c")
  // eine Terminal-Frage, die schon wartete, ersetzt keine abgelaufene Anfrage
  stack = L.stackNext(L.stackNext([], [a, askOf("a", "")]), [askOf("a", "")])
  assert.equal(marks(stack), "-a/1 a")
})

test("Marken: Beschriftung, Fenster um die gezeigte, +N, Ansage, Gleitrichtung", () => {
  assert.equal(L.chipLabel(askOf("a", "1", { name: "karte-282", cwd: "/home/u/orca/workspaces/companion/karte-282/" })), "companion · karte-282")
  assert.equal(L.chipLabel(askOf("a", "1", { name: "companion", cwd: "/home/u/Projects/companion" })), "companion")
  assert.equal(L.chipLabel(askOf("a", "1", { name: "karte-282", cwd: "/w/workspaces/companion/karte-282", req: { agent: "Explore" } })), "karte-282 · Explore")
  assert.equal(L.chipLabel(askOf("a", "", { name: "x", cwd: "" })), "x")
  const list = [1, 2, 3, 4, 5, 6, 7].map(i => askOf("s" + i, "r"))
  let stack = L.stackNext([], list)
  let row = L.chips(stack.slice(0, 3), "s2/r", 5)
  assert.deepEqual([row.before, row.after, row.chips.length], [0, 0, 3])
  assert.deepEqual(row.chips.map(c => c.current), [false, true, false])
  assert.equal(L.chips(stack.slice(0, 5), "s5/r", 5).chips.length, 5, "fünf passen noch alle")
  row = L.chips(stack, "s1/r", 5)
  assert.deepEqual([row.before, row.after, row.afterKey, row.beforeKey, row.chips.length], [0, 3, "s5/r", "", 4], "mehr als fünf: vier und +3")
  row = L.chips(stack, "s4/r", 5)
  assert.deepEqual([row.before, row.after, row.chips[0].key, row.beforeKey], [2, 1, "s3/r", "s2/r"])
  row = L.chips(stack, "s7/r", 5)
  assert.deepEqual([row.before, row.after, row.chips[3].current], [3, 0, true])
  stack = L.stackNext(stack, list.slice(3))  // s1 bis s3 erledigt
  row = L.chips(stack, "s7/r", 5)
  assert.equal(row.beforeKey, "", "links nur Erledigte: +3 tut nichts")
  assert.deepEqual(L.chips(stack, "s4/r", 5).chips.map(c => c.done), [true, false, false, false])
  assert.equal(L.chips(stack, "weg", 5).chips.some(c => c.current), false)
  assert.deepEqual(L.chipWidths([50, 80, 60], 300), [50, 80, 60], "alles passt: jede so breit wie ihr Text")
  assert.deepEqual(L.chipWidths([40, 200, 60, 180], 300), [40, 100, 60, 100], "die kurzen bleiben, die langen teilen sich den Rest")
  assert.deepEqual(L.chipWidths([100, 100], -5), [0, 0])
  assert.deepEqual(L.chipWidths([], 100), [])
  const chip = { agent: "codex", label: "web · main", done: false, current: false }
  assert.equal(L.chipName(chip, "de"), "Zur Rückfrage von Codex, web · main")
  assert.equal(L.chipName(Object.assign({}, chip, { current: true }), "de"), "Rückfrage von Codex, web · main, wird gezeigt")
  assert.equal(L.chipName(Object.assign({}, chip, { done: true }), "en"), "Request from Codex, web · main, done")
  assert.equal(L.slideDir(stack, "s4/r", "s6/r"), 1)
  assert.equal(L.slideDir(stack, "s6/r", "s4/r"), -1)
  assert.equal(L.slideDir(stack, "s1/r", "s4/r"), 1, "die beantwortete geht nach vorn raus")
  assert.equal(L.slideDir(stack, "weg", "s4/r"), 1)
})

test("Kontext: wer fragt und seit wann, Aufgabe, letzter Schritt; ohne Angabe keine Zeile", () => {
  const perm = askOf("a", "1", { agent: "claude", since: NOW - 250, prompt: "Kreis bauen", req: { kind: "permission", agent: "Explore" },
                                 last: [{ tool: "Bash", detail: "npm test", agent: "" }, { tool: "Read", detail: "/x/shell/Pager.qml", agent: "Explore" }] })
  const whoText = (ask, now, lang, usage) => { const w = L.askWho(ask, now, lang, usage); return w.who + w.since + w.context }
  assert.equal(whoText(perm, NOW, "de"), "Claude · Subagent Explore · wartet seit 10 s", "#547: auch eine Freigabe sagt, seit wann sie wartet")
  assert.equal(whoText(perm, NOW + 70, "en"), "Claude · subagent Explore · waiting for 1 min")
  // #399: der Füllstand immer, wo er bekannt ist; hervorgehoben ab der Schwelle der Sitzungszeile
  const usage = pct => L.parseUsage(JSON.stringify({ sessions: { a: { context: pct } } }))
  assert.deepEqual(L.askWho(perm, NOW, "de", usage(34.4)), { who: "Claude · Subagent Explore", since: " · wartet seit 10 s", context: " · Kontext 34 %", warn: false })
  assert.equal(L.askWho(perm, NOW, "en", usage(59)).warn, false)
  assert.deepEqual([L.askWho(perm, NOW, "en", usage(60)).context, L.askWho(perm, NOW, "en", usage(60)).warn], [" · Context 60%", true])
  assert.equal(L.contextNote(usage(60), { id: "a" }, "de").warn, true, "dieselbe Schwelle wie die Zeile unter „Agents“")
  assert.deepEqual([L.askWho(perm, NOW, "de", usage(0)).context, L.askWho(perm, NOW, "de", L.parseUsage("{}")).context, L.askWho(perm, NOW, "de").context],
                   ["", "", ""], "Füllstand unbekannt: kein Zusatz")
  assert.equal(L.askTask(perm, "de"), "Aufgabe: „Kreis bauen“")
  assert.equal(L.askLast(perm, "de"), "zuletzt: liest Pager.qml", "der Schritt des Subagents, nicht der Hauptsitzung")
  const question = askOf("b", "2", { agent: "codex", since: NOW - 900, req: { kind: "question", wait: 600, until: NOW + 530 },
                                     last: [{ tool: "Read", detail: "a.txt", agent: "Explore" }] })
  assert.equal(whoText(question, NOW, "de"), "Codex · Hauptsitzung · wartet seit 1 min")
  assert.equal(L.askTask(question, "de"), "")
  assert.equal(L.askLast(question, "de"), "", "nur ein Subagent hat etwas getan: keine Zeile für die Hauptsitzung")
  assert.equal(whoText(askOf("c", "", { updated: 0 }), NOW, "de"), "Claude", "ohne Zeitangabe keine Zeit")
  assert.equal(whoText(askOf("e", "", { updated: NOW - 20, waitsSince: NOW - 400 }), NOW, "de"), "Claude · wartet seit 6 min",
               "#547: ab dem Beginn des Wartens, nicht ab dem Ende des Countdowns")
  const terminal = askOf("d", "", { updated: NOW - 20, last: [{ tool: "Bash", detail: "ls", agent: "" }, { tool: "Grep", detail: "x", agent: "Plan" }] })
  assert.equal(whoText(terminal, NOW, "de"), "Claude · wartet seit 20 s", "im Terminal: wer dort fragt, weiß die Insel nicht")
  assert.equal(L.askLast(terminal, "en"), "last: searches x")
  assert.deepEqual(L.parseSessions(JSON.stringify({ a: { last: [{ tool: "Bash", detail: "ls" }] } }))[0].last.map(s => s.tool + s.agent), ["Bash"])
  assert.deepEqual(L.parseSessions("{\"a\": {}}")[0].last, [])
  assert.deepEqual(L.parseSessions(JSON.stringify({ a: { waits_since: 7 }, b: {} })).map(s => s.waitsSince).sort(), [0, 7])
  const asked = session({ state: "needs", updated: NOW - 200, waitsSince: NOW - 290 })
  assert.equal(L.restText(asked, NOW, "de").text, "wartet vielleicht seit 4 min im Terminal")
  assert.equal(L.restText(Object.assign({}, asked, { waitsSince: 0 }), NOW, "de").text, "wartet vielleicht im Terminal", "Eintrag von vor #547")
  const asks = Object.assign({}, asked, { tool: "AskUserQuestion", detail: "Soll ich mergen?" })
  assert.equal(L.restText(asks, NOW, "de").text, "fragt dich seit 4 min", "#553: eine Frage wartet sicher")
  assert.equal(L.restText(asks, NOW, "en").text, "asking you for 4 min")
  assert.equal(L.restText(Object.assign({}, asks, { waitsSince: NOW - 30 }), NOW, "de").text, "fragt dich", "vor der ersten Minute ohne Zeit")
  assert.equal(L.restText(Object.assign({}, asks, { waitsSince: 0 }), NOW, "en").text, "asking you")
  assert.equal(L.restDetail(asks, NOW, "de"), "Soll ich mergen?")
  assert.equal(L.restDetail(Object.assign({}, asks, { detail: "Alles gebaut und getestet. Soll ich mergen?" }), NOW, "de"), "Soll ich mergen?",
               "#555: die Zeile zeigt nur den Fragesatz")
  assert.equal(L.restDetail(Object.assign({}, asked, { tool: "Bash", detail: "Fertig. Weiter?" }), NOW, "de"), "Bash: Fertig. Weiter?",
               "Terminal-Abfragen bleiben ganz")
  assert.equal(L.restText(Object.assign({}, asked, { tool: "Bash" }), NOW, "en").text, "may be waiting in the terminal for 4 min", "Terminal-Abfrage bleibt „vielleicht“")
})

test("#555: nur der letzte Fragesatz", () => {
  const q = L.lastQuestion
  assert.equal(q("Alles gebaut und getestet. Soll ich mergen?"), "Soll ich mergen?")
  assert.equal(q("Soll ich mergen?"), "Soll ich mergen?")
  assert.equal(q("Erledigt! Läuft alles? Soll ich mergen?"), "Soll ich mergen?", "nur der letzte von mehreren Sätzen")
  assert.equal(q("Fertig. Soll ich „main“ pushen?"), "Soll ich „main“ pushen?")
  assert.equal(q("Er schrieb „Fertig.“ Soll ich mergen?"), "Soll ich mergen?", "Satzende mit Anführungszeichen")
  assert.equal(q("Fertig. „Soll ich mergen?“"), "„Soll ich mergen?“", "Frage in Anführungszeichen")
  assert.equal(q("Tests grün. Soll ich mergen? 🚀"), "Soll ich mergen? 🚀")
  assert.equal(q("Fertig. Soll ich z. B. die Doku ergänzen?"), "Soll ich z. B. die Doku ergänzen?")
  assert.equal(q("Fertig. Soll ich ggf. Tests ergänzen?"), "Soll ich ggf. Tests ergänzen?", "bekannte Abkürzung vor Großbuchstaben")
  assert.equal(q("Fertig. Soll ich ggfs. mergen?"), "Soll ich ggfs. mergen?", "unbekannte Abkürzung: klein geht es weiter")
  assert.equal(q("Gebaut z. B. für Codex. Soll ich mergen?"), "Soll ich mergen?")
  assert.equal(q("…und getestet. Soll ich mergen?"), "Soll ich mergen?", "gekürzter Text")
  assert.equal(q("…soll ich mergen?"), "…soll ich mergen?", "ohne Satzende der ganze Text")
  assert.equal(q("Fertig. Soll ich mergen? Oder lieber…"), "Fertig. Soll ich mergen? Oder lieber…", "endet nicht mit Frage: ganz")
  assert.equal(q(""), "")
})

test("Bestätigung nach der Antwort", () => {
  const say = (kind, decision) => require("./lib/load").load("Strings.js").tl("de", L.confirmKey(kind, decision))
  assert.deepEqual([say("permission", "allow"), say("permission", "always"), say("permission", "deny")], ["Erlaubt", "Immer erlaubt", "Abgelehnt"])
  assert.deepEqual([say("question", "answer"), say("plan", "auto"), say("plan", "allow"), say("plan", "revise")],
                   ["Beantwortet", "Freigegeben", "Freigegeben", "Zurückgegeben"])
})

test("Mit Grund ablehnen und stoppen: nur Claude, nur Freigaben (#548)", () => {
  const say = (decision) => require("./lib/load").load("Strings.js").tl("de", L.confirmKey("permission", decision))
  assert.equal(say("stop"), "Abgelehnt und gestoppt")
  assert.equal(L.denyWithWords({ agent: "claude" }, { kind: "permission" }), true)
  assert.equal(L.denyWithWords({ agent: "codex" }, { kind: "permission" }), false)
  assert.equal(L.denyWithWords({ agent: "claude" }, { kind: "plan" }), false)
  assert.equal(L.denyWithWords({ agent: "claude" }, null), false)
})

test("Wischen: waagerecht ab der Schwelle einmal, dann Ruhe; senkrecht gehört der Frage", () => {
  const run = (events, state) => events.reduce((acc, e) => {
    const next = L.swipe(acc.state, e[0], e[1], e[2])
    return { state: next, steps: acc.steps.concat(next.step ? [next.step] : []) }
  }, { state: state || { acc: 0, at: 0, rest: 0 }, steps: [] })
  assert.deepEqual(run([[-40, 2, 1000], [-50, 0, 1016], [-40, 5, 1032]]).steps, [1], "nach rechts gescrollt: die nächste")
  assert.deepEqual(run([[60, 0, 1000], [70, 0, 1016]]).steps, [-1])
  assert.deepEqual(run([[-40, 0, 1000], [-40, 0, 1016]]).steps, [], "unter der Schwelle")
  assert.deepEqual(run([[-10, -90, 1000], [-10, -90, 1016], [-10, -90, 1032]]).steps, [], "senkrecht scrollt die Frage")
  const long = []
  for (let i = 0; i < 60; i++) long.push([-40, 0, 1000 + i * 16])
  assert.deepEqual(run(long).steps, [1], "ein langer Wisch blättert einmal")
  assert.deepEqual(run(long.concat([[-130, 0, 3000]])).steps, [1, 1], "nach der Pause wieder")
  assert.deepEqual(run([[-80, 0, 1000], [-80, 0, 2000]]).steps, [], "alte Reste zählen nicht mit")
  assert.deepEqual(run([[-80, 0, 1000], [90, 0, 1016], [40, 0, 1032]]).steps, [-1], "Richtungswechsel beginnt neu")
  assert.deepEqual(run([[-120, 0, 1000]]).steps, [1], "ein Rastschritt eines Kipprads")
})

// ---- The overview under "Agents" (#403)

const REPO = "/home/u/Projects/companion"
function at(id, state, fields) {
  return session(Object.assign({ id: id, state: state, root: REPO, cwd: REPO, name: "companion", checkout: "companion",
                                 branch: "main", worktree: false, last: [], trail: [], steps: null }, fields))
}
function tree(id, state, name, fields) {
  return at(id, state, Object.assign({ worktree: true, checkout: name, name: name, branch: name, cwd: "/wt/companion/" + name }, fields))
}
const shape = o => o.items.map(i => i.kind === "project" ? "# " + i.name + " (" + i.note + ")" : (i.child ? "  " : "") + i.name + (i.working ? "*" : "") + " [" + i.role + "]")

test("Übersicht: nach Projekt gruppiert, Arbeitende oben, Worktrees eingerückt", () => {
  const list = [
    tree("fertig", "done", "karte-400-tests"), at("haupt", "working"), tree("wt", "working", "karte-402-agents"),
    session({ id: "work", state: "done", root: "/home/u/Work", cwd: "/home/u/Work", name: "Work" }),
    tree("web", "working", "karte-334", { root: "/home/u/Projects/website", agent: "codex" }),
    at("fragt", "working", { requests: [request("1", NOW + 9)] }),            // wartet: steht nur in „Für dich“
    at("alt", "done", { updated: NOW - 4000 }),                              // seit 30 min still: nicht mehr gezeigt
  ]
  const o = L.overview(list, NOW, {}, false, "de")
  assert.deepEqual(shape(o), [
    "# companion (3 Agents, 2 arbeiten)",
    "main* [Claude · Hauptcheckout]", "  karte-402-agents* [Claude · Worktree]", "  karte-400-tests [Claude · Worktree]",
    "karte-334* [Codex · Worktree von website]",
    "Work [Claude]",
  ])
  assert.equal(o.summary, "3 arbeiten, 2 ruhen")
  assert.deepEqual([o.working, o.resting, o.folded], [3, 2, 0])
  assert.equal(L.overview(list, NOW, { work: NOW }, false, "en").summary, "3 working, 1 resting", "ausgeblendete zählen nicht")
  assert.equal(L.overview([list[0]], NOW, {}, false, "de").summary, "1 ruht")
  assert.equal(L.overview([list[1]], NOW, {}, false, "de").summary, "1 arbeitet")
  assert.deepEqual(L.overview([], NOW, {}, false, "de"), { working: 0, resting: 0, summary: "", folded: 0, items: [] })
})

test("Übersicht: ein Arbeitender steht über dem ruhenden Hauptcheckout; ohne Worktree keine Rolle", () => {
  const o = L.overview([at("haupt", "done"), tree("b", "working", "b-karte"), tree("a", "done", "a-karte")], NOW, {}, false, "de")
  assert.deepEqual(shape(o), ["# companion (3 Agents, 1 arbeitet)", "  b-karte* [Claude · Worktree]", "main [Claude · Hauptcheckout]", "  a-karte [Claude · Worktree]"])
  const two = L.overview([at("x", "done"), at("y", "done", { agent: "codex", branch: "" })], NOW, {}, false, "de")
  assert.deepEqual(shape(two), ["# companion (2 Agents, keiner arbeitet)", "companion [Codex]", "main [Claude]"])
  // Aufzeichnungen von vor #403 (ohne root): der Ordner ist das Projekt
  const old = L.parseSessions(JSON.stringify({ a: { state: "done", cwd: "/x/web", updated: NOW }, b: { state: "done", cwd: "/x/web/", updated: NOW } }), NOW)
  assert.deepEqual(shape(L.overview(old, NOW, {}, false, "de")).slice(0, 2), ["# web (2 Agents, keiner arbeitet)", "web [Claude]"])
})

test("Übersicht: Reihenfolge bleibt, solange niemand anfängt oder aufhört", () => {
  const list = [tree("b", "done", "b"), tree("a", "done", "a"), session({ id: "z", state: "working", root: "/p/zebra", name: "zebra" }),
                session({ id: "k", state: "done", root: "/p/Alpha", name: "Alpha", updated: NOW - 50 })]
  const names = l => L.overview(l, NOW, {}, false, "de").items.map(i => i.name)
  assert.deepEqual(names(list), ["zebra", "Alpha", "companion", "a", "b"])
  assert.deepEqual(names(list.slice().reverse()), names(list), "nicht nach Ankunft oder Zeit")
})

test("Übersicht: lange Liste faltet die Ruhenden ab der 8. Zeile, Projekt für Projekt", () => {
  const list = []
  for (let i = 0; i < 5; i++) list.push(tree("w" + i, "working", "w" + i))
  for (let i = 0; i < 3; i++) list.push(tree("d" + i, "done", "d" + i))
  list.push(session({ id: "o1", state: "done", root: "/p/zzz", name: "zzz" }), session({ id: "o2", state: "working", root: "/p/zzz", name: "zzz" }))
  const o = L.overview(list, NOW, {}, false, "de")
  assert.equal(o.folded, 2)
  assert.deepEqual(o.items.filter(i => i.kind === "row").map(i => i.key), ["w0", "w1", "w2", "w3", "w4", "d0", "d1", "o2"])
  assert.equal(o.items[0].note, "8 Agents, 5 arbeiten", "die Überschrift zählt alle")
  assert.equal(o.items[o.items.length - 2].name, "zzz", "ein Projekt mit einer gefalteten Zeile behält die Überschrift")
  assert.equal(o.summary, "6 arbeiten, 4 ruhen")
  const all = L.overview(list, NOW, {}, true, "de")
  assert.deepEqual([all.folded, all.items.filter(i => i.kind === "row").length], [0, 10])
  assert.equal(L.overview(list.slice(0, 7), NOW, {}, false, "de").folded, 0)
  assert.notEqual(L.overviewShape(o), L.overviewShape(all))
  assert.equal(L.overviewShape(o), L.overviewShape(L.overview(list, NOW + 1, {}, false, "de")))
})

test("Aufgabe in einer Zeile: erster Satz, der Vorspann bleibt", () => {
  assert.equal(L.taskShort("Karte #403 (vk Projekt 8): vk show 403, vk start 403. Alice kann in der großen Ansicht nicht folgen: …"),
               "Karte #403 (vk Projekt 8): vk show 403, vk start 403.")
  assert.equal(L.taskShort("Hi. Räum bitte die Tests auf! Danach den Rest."), "Hi. Räum bitte die Tests auf!")
  assert.equal(L.taskShort("Nimm z. B. die Version 1.3.3 und bau sie in den Stand ein. Dann testen."), "Nimm z. B. die Version 1.3.3 und bau sie in den Stand ein.")
  assert.equal(L.taskShort("Route frei"), "Route frei")
  assert.equal(L.taskShort("Ein langer Auftrag ohne Satzende, den der Hook schon gekürzt hat…"), "Ein langer Auftrag ohne Satzende, den der Hook schon gekürzt hat…")
  assert.equal(L.taskText(at("a", "working", { prompt: "Route frei" }), "de"), "Aufgabe: „Route frei“")
  assert.equal(L.taskText(at("a", "working"), "de"), "")
})

test("Schritt-Zeile: nur mit eigener Liste des Agents", () => {
  const steps = v => L.parseSessions(JSON.stringify({ a: { steps: v } }))[0]
  assert.equal(L.stepText(steps({ total: 5, done: 2, title: "Regeln in SessionLogic.js" }), "de"), "Schritt 3 von 5: Regeln in SessionLogic.js")
  assert.equal(L.stepText(steps({ total: 5, done: 2 }), "en"), "Step 3 of 5")
  assert.equal(L.stepText(steps({ total: 3, done: 3, title: "" }), "de"), "alle 3 Schritte erledigt")
  assert.equal(L.stepText(steps({ total: 3, done: 9 }), "de"), "alle 3 Schritte erledigt")
  for (const v of [undefined, null, {}, { total: 0, done: 0 }, { total: "x" }, "kaputt"]) assert.equal(L.stepText(steps(v), "de"), "")
})

test("jetzt-Zeile und Subagents: je Subagent der laufende, sonst der letzte Schritt", () => {
  const run = (tool, detail, agent, aid, t) => ({ id: tool + detail, tool, detail, agent, aid: aid || "", at: t, timeout: 0 })
  const s = at("a", "working", {
    running: [run("Bash", "git diff", "", "", NOW - 3), run("Read", "/x/SessionList.qml", "Explore", "e1", NOW - 2)],
    last: [run("Bash", "ls", "", "", NOW - 9), run("Grep", "foo", "Explore", "e1", NOW - 8), run("Read", "/x/a.md", "Plan", "p1", NOW - 20),
           run("Read", "/x/alt.md", "Explore", "e0", NOW - 400)] })
  assert.equal(L.nowText(s, NOW, "de"), "jetzt: $ git diff", "das Werkzeug der Hauptsitzung, nicht das des Subagents")
  assert.equal(L.subagentsText(s, NOW, "de"), "2 Subagents: Explore liest SessionList.qml · Plan liest a.md")
  assert.equal(L.subagentsText(s, NOW, "en"), "2 subagents: Explore reads SessionList.qml · Plan reads a.md")
  const idle = at("a", "working", { running: [run("Read", "/x/b.js", "Subagent", "s1", NOW)] })
  assert.equal(L.nowText(idle, NOW, "de"), "jetzt: überlegt …")
  assert.equal(L.subagentsText(idle, NOW, "de"), "1 Subagent: Subagent liest b.js")
  const many = at("a", "working", { running: ["a", "b", "c", "d"].map(k => run("Bash", k, "Explore", k, NOW)) })
  assert.equal(L.subagentsText(many, NOW, "de"), "4 Subagents: Explore $ a · Explore $ b · +2", "zwei gleicher Art sind zwei; ab dem dritten gekürzt")
  assert.equal(L.subagentsText(at("a", "working"), NOW, "de"), "")
  // Agents ohne agent_id und ohne Zeit (alte Aufzeichnung): je Name einer
  assert.equal(L.subagents(at("a", "working", { last: [{ tool: "Read", detail: "x", agent: "Explore", aid: "", at: 0 }] }), NOW).length, 1)
  // #551: Codex sagt, wann ein Subagent startet: ab da sichtbar, auch lange still, bis er endet
  const started = L.parseSessions(JSON.stringify({ a: { state: "working", updated: NOW,
    last: [{ tool: "", detail: "", agent: "Subagent", aid: "c1", at: NOW - 600, live: true }] } }))[0]
  assert.equal(L.subagentsText(started, NOW, "de"), "1 Subagent: Subagent überlegt …")
  assert.equal(L.subagentsText(started, NOW, "en"), "1 subagent: subagent thinking …")
  assert.equal(L.askLast({ session: started, request: null }, "de"), "", "gerade gestartet: noch kein letzter Schritt")
  started.last[0].live = false
  assert.equal(L.subagentsText(started, NOW, "de"), "", "ohne Start-Meldung nach 180 s still: weg")
})

test("Aufgeklappt: die letzten fünf Schritte, neuester zuerst, Subagents kenntlich", () => {
  const trail = []
  for (let i = 1; i <= 7; i++) trail.push({ tool: "Bash", detail: "schritt " + i, agent: i === 6 ? "Explore" : "" })
  assert.deepEqual(L.trailLines(at("a", "done", { trail: trail }), "de"),
                   ["$ schritt 7", "Explore $ schritt 6", "$ schritt 5", "$ schritt 4", "$ schritt 3"])
  assert.deepEqual(L.trailLines(at("a", "done"), "de"), [])
  const failed = L.parseSessions(JSON.stringify({ a: { trail: [{ tool: "Bash", detail: "cat fehlt.txt", agent: "", failed: true },
                                                               { tool: "Bash", detail: "ls", agent: "" }] } }))[0]
  assert.deepEqual(L.trailLines(failed, "de"), ["$ ls", "fehlgeschlagen: $ cat fehlt.txt"], "#546: fehlgeschlagen vorn, nicht abgeschnitten")
  assert.deepEqual(L.trailLines(failed, "en"), ["$ ls", "failed: $ cat fehlt.txt"])
  assert.deepEqual(L.parseSessions(JSON.stringify({ a: { trail: [{ tool: "Read", detail: "/x/a", agent: "Plan", aid: "p" }] } }))[0].trail.map(x => x.agent + x.aid), ["Planp"])
})

test("Kopfzeilen: arbeitet seit, ruht seit, Fehler bleibt deutlich", () => {
  assert.equal(L.worksText(at("a", "working", { since: NOW - 130 }), NOW, "de"), "arbeitet seit 2 min")
  assert.equal(L.worksText(at("a", "working", { since: NOW - 40 }), NOW, "de"), "gerade gestartet")
  assert.equal(L.worksText(at("a", "working"), NOW, "de"), "arbeitet")
  const rest = (state, fields) => L.restText(at("a", state, fields), NOW, "de")
  assert.deepEqual(rest("done", { updated: NOW - 12 * 60 - 5 }), { text: "fertig seit 12 min", error: false }, "auch nach den zehn Minuten, die „fertig“ sonst verblasst")
  assert.equal(rest("done", { updated: NOW - 20 }).text, "gerade fertig")
  assert.equal(rest("idle").text, "bereit")
  assert.equal(rest("working", { updated: NOW - 1200 }).text, "seit 20 min still")
  assert.equal(rest("needs", { updated: NOW - 300 }).text, "wartet vielleicht im Terminal")
  assert.deepEqual(rest("done", { error: true, errorText: "Limit erreicht" }), { text: "Limit erreicht", error: true })
  assert.deepEqual(rest("done", { error: true }), { text: "Fehler (API)", error: true })
  assert.equal(L.restDetail(at("a", "needs", { updated: NOW - 300, tool: "Bash", detail: "rm x", prompt: "egal" }), NOW, "de"), "Bash: rm x")
  assert.equal(L.restDetail(at("a", "done", { prompt: "Karte #400 (vk Projekt 8): vk show 400. Und mehr." }), NOW, "de"), "„Karte #400 (vk Projekt 8): vk show 400.“")
  assert.equal(L.restDetail(at("a", "done"), NOW, "de"), "")
  assert.equal(rest("pending", { updated: NOW - 3000 }).text, "wartet auf Hintergrundarbeit", "verblasst nicht wie „fertig“ (#549)")
  assert.equal(L.restDetail(at("a", "done", { prompt: "Aufgabe.", reply: "Soll ich weitermachen?" }), NOW, "de"), "Antwort: Soll ich weitermachen?")
  assert.equal(L.restDetail(at("a", "pending", { reply: "Läuft." }), NOW, "en"), "Reply: Läuft.")
  const row = L.overview([tree("x", "done", "karte-1"), at("y", "done")], NOW, {}, false, "de").items[2]
  assert.equal(L.rowLabel(row, "fertig seit 3 min", false, "de"), "karte-1, Claude · Worktree, fertig seit 3 min, zugeklappt")
  assert.equal(L.rowLabel(row, "done", true, "en"), "karte-1, Claude · Worktree, done, expanded")
})

test("Übersicht: ruhend mit roten Checks zählt als „braucht dich“ (#550)", () => {
  const P = require("./lib/load").load("PrLogic.js")
  const list = [tree("rot", "done", "karte-1"), tree("gruen", "done", "karte-2"), tree("arbeitet", "working", "karte-3")]
  const prs = { [REPO + "\nkarte-1"]: { number: 1, url: "", state: "open", checks: "fail" },
                [REPO + "\nkarte-2"]: { number: 2, url: "", state: "open", checks: "pass" },
                [REPO + "\nkarte-3"]: { number: 3, url: "", state: "open", checks: "fail" } }
  assert.equal(L.overview(list, NOW, {}, false, "de", prs).summary, "1 arbeitet, 1× braucht dich, 1 ruht")
  assert.equal(L.overview(list, NOW, {}, false, "en", prs).resting, 1)
  assert.equal(L.overview(list, NOW, {}, false, "de").summary, "1 arbeitet, 2 ruhen", "ohne PR-Daten wie bisher")
  assert.equal(P.needsYou(prs[REPO + "\nkarte-3"]), true, "der Arbeitende hat rote Checks, zählt aber als arbeitend")
})
