.pragma library
.import "Strings.js" as Strings
.import "PrLogic.js" as PrLogic

// Claude and Codex sessions as omarchy-buddy-hook writes them to
// state.json: reading the file and what state a session is in right now. Pure functions (no
// Quickshell, no QML), so tests/*.test.js can load this file in Node.

var stateOrder = { needs: 0, done: 1, asked: 2, working: 3, pending: 4, stale: 5, interrupted: 6, idle: 7 }

// The agents the hook knows (its "agent" field): name and mark (Nerd Font
// glyph; Codicons cod-claude, cod-openai, cod-copilot, Material
// star-four-points, candy, alpha-x and cursor-default for Gemini, Crush,
// Grok and Cursor). A further agent needs a row here (its key as Omarchy names it),
// the hook's translation of its events (OTHER_AGENTS) and its source in
// omarchy-buddy-say. Records from before #130
// have no agent: Claude.
var agents = {
  claude: { name: "Claude", mark: "\uec82" },
  codex: { name: "Codex", mark: "\uec81" },
  gemini: { name: "Gemini", mark: "\udb82\udee2" },
  crush: { name: "Crush", mark: "\udb86\udd70" },
  grok: { name: "Grok", mark: "\udb82\udf05" },
  "cursor-agent": { name: "Cursor", mark: "\udb80\uddc0" },
  copilot: { name: "Copilot", mark: "\uec1e" },
  // (#142, Material code-braces, pi, pi-box)
  opencode: { name: "opencode", mark: "\udb80\udd69" },
  "pi-agent": { name: "Pi", mark: "\udb80\udfff" },
  omp: { name: "Oh My Pi", mark: "\udb81\udc00" },
  // (#145, Omarchy 4.5; Material rocket-launch, alpha-q-box, moon-waning-crescent,
  // alpha-d-box, console-line, ghost)
  agy: { name: "Antigravity", mark: "\udb85\udcde" },
  qwen: { name: "Qwen Code", mark: "\udb82\udf18" },
  kimi: { name: "Kimi", mark: "\udb83\udf65" },
  devin: { name: "Devin", mark: "\udb82\udf0b" },
  commandcode: { name: "Command Code", mark: "\udb81\udfb7" },
  "kiro-cli": { name: "Kiro", mark: "\udb80\udea0" },
  // (#144, Material alpha-m-box)
  muse: { name: "Muse", mark: "\udb82\udf14" },
}

function agentOf(value) { return agents[value] ? value : "claude" }

// Until the first session came (#192) the "Agents" section says how one
// comes and lists the agents found (omarchy-buddy-setup --agents, one per
// line) in this order, without names the island does not know.
function foundAgents(installed) {
  var have = String(installed || "").split("\n").map(function(a) { return a.trim() })
  return Object.keys(agents).filter(function(a) { return have.indexOf(a) !== -1 })
    .map(function(a) { return { id: a, name: agents[a].name, mark: agents[a].mark } })
}
function agentName(agent) { return agents[agentOf(agent)].name }
function agentMark(agent) { return agents[agentOf(agent)].mark }

// Omarchy's default agent (~/.config/omarchy/defaults/agent, as
// omarchy-default-agent writes it) → its name, "" when none is set. An agent
// the island does not know keeps Omarchy's word for it ("opencode").
function defaultAgentName(raw) {
  var agent = String(raw || "").split("\n")[0].trim()
  return agents[agent] ? agents[agent].name : agent
}

// state.json text → session records, the most urgent first (as of `now`).
function parseSessions(raw, now) {
  var data = {}
  try { data = JSON.parse(String(raw || "{}")) } catch (e) { data = {} }
  if (!data || typeof data !== "object" || Array.isArray(data)) data = {}
  var list = []
  for (var id in data) {
    var s = data[id] || {}
    var cwd = String(s.cwd || ""), agent = agentOf(s.agent)
    list.push({ id: id, state: String(s.state || "idle"), cwd: cwd, agent: agent,
                name: cwd.replace(/\/+$/, "").split("/").pop() || cwd || agentName(agent),
                tool: String(s.tool || ""), detail: String(s.detail || ""),
                prompt: String(s.prompt || ""), reply: String(s.reply || ""), error: s.error === true, errorText: String(s.error_text || ""),
                running: parseRunning(s.running), last: parseRunning(s.last), orca: s.orca === true,
                // (#403; records from before it have no root: the folder is the project)
                root: String(s.root || cwd).replace(/\/+$/, ""), worktree: s.worktree === true, checkout: String(s.checkout || ""),
                branch: String(s.branch || ""), trail: parseRunning(s.trail), steps: parseSteps(s.steps),
                orca_terminal: String(s.orca_terminal || ""), orca_pane: String(s.orca_pane || ""),
                requests: parseRequests(s.requests), window: String(s.window || ""),
                pid: Number(s.pid || 0), started: Number(s.started || 0), origin: String(s.origin || ""),
                updated: Number(s.updated || 0), since: Number(s.since || 0), waitsSince: Number(s.waits_since || 0) })
  }
  return sortSessions(list, now)
}

// The most urgent first, by the state a session is in right now (a request
// that ran out, a run gone quiet); within a state the one waiting longest.
function sortSessions(list, now) {
  return list.slice().sort(function(a, b) {
    return (stateOrder[stateOf(a, now)] - stateOrder[stateOf(b, now)]) || (a.updated - b.updated)
  })
}

function sameOrder(a, b) {
  if (a.length !== b.length) return false
  for (var i = 0; i < a.length; i++) if (a[i].id !== b[i].id) return false
  return true
}

// kind: "permission" (allow / always / deny), "question" (AskUserQuestion:
// questions with options) or "plan" (ExitPlanMode: full is the plan).
// edits: a file change for the diff (DiffLogic), null for other tools.
function parseRequests(list) {
  if (!Array.isArray(list)) return []
  return list.map(function(r) {
    r = r || {}
    var kind = r.kind === "question" || r.kind === "plan" ? r.kind : "permission"
    return { id: String(r.id || ""), kind: kind, tool: String(r.tool || ""), detail: String(r.detail || ""),
             full: String(r.full || r.detail || ""), always: String(r.always || ""),
             description: String(r.description || ""),
             agent: String(r.agent || ""), until: Number(r.until || 0), wait: Number(r.wait || 30),
             truncated: r.truncated === true,
             edits: kind === "permission" && Array.isArray(r.edits) ? r.edits : null, editsCut: r.edits_cut === true,
             questions: kind === "question" ? parseQuestions(r.questions) : [] }
  })
}

function parseQuestions(list) {
  if (!Array.isArray(list)) return []
  var result = []
  for (var i = 0; i < list.length; i++) {
    var q = list[i] || {}
    if (!q.question) continue
    var options = Array.isArray(q.options) ? q.options : []
    result.push({ question: String(q.question), header: String(q.header || ""), multiSelect: q.multiSelect === true,
                  options: options.filter(function(o) { return o && o.label })
                    .map(function(o) { return { label: String(o.label), description: String(o.description || "") } }) })
  }
  return result
}

// The tools a session runs right now, oldest first (omarchy-buddy-hook keeps
// them from PreToolUse to PostToolUse); timeout: the tool's own, in seconds
// (0: none given).
function parseRunning(list) {
  if (!Array.isArray(list)) return []
  return list.map(function(r) {
    r = r || {}
    return { id: String(r.id || ""), tool: String(r.tool || ""), detail: String(r.detail || ""),
             agent: String(r.agent || ""), aid: String(r.aid || ""), at: Number(r.at || 0), timeout: Number(r.timeout) || 0,
             failed: r.failed === true, live: r.live === true }
  })
}

// The agent's own list of steps as the hook keeps it: how many, how many
// done, the title of the one in progress. null without one.
function parseSteps(v) {
  var total = v ? Math.floor(Number(v.total)) : 0, done = v ? Math.floor(Number(v.done)) : 0
  if (!(total > 0)) return null
  return { total: total, done: Math.max(0, Math.min(total, done || 0)), title: String(v.title || "") }
}

// Requests whose hook still waits; the deadline covers a hook that died
// before it could clean up (--prune removes those for good).
function liveRequests(s, now) {
  return s.requests.filter(function(r) { return r.until > now })
}

// How long a working session may go without a hook event. Before Claude
// Code 2.1.335 Escape fired no hook at all (since then Interrupt, see the
// setup), so silence is the only sign of it there; it also catches a hung
// agent. Claude rarely goes three minutes without one; a
// tool with a longer timeout (Bash up to 10 min) gets its timeout plus a
// minute.
function quietLimit(s) {
  var limit = 180
  for (var i = 0; i < s.running.length; i++) limit = Math.max(limit, s.running[i].timeout + 60)
  return limit
}

// A working session that went quiet was most likely interrupted
// (quietLimit); "fertig" fades to "bereit" after ten minutes. Codex and
// Claude since 2.1.335 say when it was interrupted ("interrupted", until
// the next prompt). "pending": Claude ended its round but background work
// runs on (#549); it stays so until the agent goes on.
// An open request always counts. A terminal prompt with no hook event for
// two minutes was most likely answered there (denied, Escape): it leaves
// the alarm and only stays in the list as "asked".
function stateOf(s, now) {
  if (liveRequests(s, now).length) return "needs"
  if (s.state === "needs" && now - s.updated > 120) return "asked"
  if (s.state === "working" && now - s.updated > quietLimit(s)) return "stale"
  if (s.state === "done" && now - s.updated > 600) return "idle"
  return s.state
}

// Sessions without a hook event for 30 minutes leave the list, and so do
// those the user hid (`hidden`: id → the session's `updated` when they hid it).
// An open request keeps them; the next hook event brings them back.
function shown(s, now, hidden) {
  if (liveRequests(s, now).length > 0) return true
  return now - s.updated <= 1800 && !(hidden && hidden[s.id] === s.updated)
}

// The overview under "Agents" (#403): the sessions that do not wait for the
// user, by project. A project is one repository (its main checkout and the
// worktrees of it, the hook's "root"), else the folder. Projects with a
// working session come first, then by name; inside one the working sessions
// first, the main checkout before the worktrees, then by name. So nothing
// moves while nobody starts or stops.
// A project with two or more sessions gets a heading and its worktrees are
// indented; a single session needs no heading, its row says the project.
// A long list folds: from the 8th row on, the resting ones wait behind
// "+N weitere" (all: every one is shown).
// A resting session whose pull request has red checks counts as
// "braucht dich" in the summary, not as resting (prs: PrLogic.parse, #550).
// → { working, resting, summary, folded, items: [{ kind: "project", key, name, note }
//     | { kind: "row", key, session, working, child, name, role }] }
var foldFrom = 7
function overview(sessions, now, hidden, all, lang, prs) {
  var groups = {}, keys = [], i, j
  for (i = 0; i < sessions.length; i++) {
    var s = sessions[i], st = stateOf(s, now)
    if (st === "needs" || !shown(s, now, hidden)) continue
    var key = s.root || s.cwd || s.id
    if (!groups[key]) { groups[key] = { key: key, name: baseName(key) || s.name, rows: [], working: 0 }; keys.push(key) }
    groups[key].rows.push({ session: s, working: st === "working" })
    if (st === "working") groups[key].working++
  }
  function byName(a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : a < b ? -1 : a > b ? 1 : 0 }
  var list = keys.map(function(k) { return groups[k] }).sort(function(a, b) {
    return ((b.working > 0) - (a.working > 0)) || byName(a.name, b.name) || byName(a.key, b.key)
  })
  var items = [], pos = 0, folded = 0, working = 0, resting = 0, needs = 0
  for (i = 0; i < list.length; i++) {
    var g = list[i], grouped = g.rows.length > 1, head = null
    var trees = g.rows.some(function(r) { return r.session.worktree })
    g.rows.sort(function(a, b) {
      return (b.working - a.working) || (a.session.worktree - b.session.worktree)
        || byName(rowName(a.session, grouped), rowName(b.session, grouped)) || byName(a.session.id, b.session.id)
    })
    for (j = 0; j < g.rows.length; j++) {
      var r = g.rows[j]
      if (r.working) working++; else if (PrLogic.needsYou(PrLogic.find(prs, r.session))) needs++; else resting++
      if (pos++ >= foldFrom && !r.working && !all) { folded++; continue }
      if (grouped && !head) {
        head = { kind: "project", key: "project|" + g.key, name: g.name,
                 note: Strings.tl(lang, "project.note", g.rows.length, g.working ? countText("agents.working", g.working, lang) : Strings.tl(lang, "project.none")) }
        items.push(head)
      }
      items.push({ kind: "row", key: r.session.id, session: r.session, working: r.working, child: grouped && r.session.worktree,
                   name: rowName(r.session, grouped), role: rowRole(r.session, grouped, trees, g.name, lang) })
    }
  }
  var parts = []
  if (working) parts.push(countText("agents.working", working, lang))
  if (needs) parts.push(Strings.tl(lang, "sum.needs", needs))
  if (resting) parts.push(countText("agents.resting", resting, lang))
  return { working: working, resting: resting, summary: parts.join(", "), folded: folded, items: items }
}

function baseName(path) { return String(path || "").replace(/\/+$/, "").split("/").pop() }
function countText(key, n, lang) { return n === 1 ? Strings.tl(lang, key + ".one") : Strings.tl(lang, key + ".many", n) }

// A row's name: the worktree's folder; the main checkout's branch under its
// project's heading ("main"), without a heading the project itself.
function rowName(s, grouped) {
  if (s.worktree) return s.checkout || s.name
  return (grouped && s.branch) || baseName(s.root) || s.name
}

// Small beside the name: the agent, and where it works when the project has
// worktrees ("Claude · Worktree"; alone: "Worktree von companion").
function rowRole(s, grouped, trees, project, lang) {
  var agent = agentName(s.agent)
  if (s.worktree) return agent + " · " + (grouped ? Strings.tl(lang, "role.worktree") : Strings.tl(lang, "role.worktreeOf", project))
  return grouped && trees ? agent + " · " + Strings.tl(lang, "role.main") : agent
}

// Which rows the list shows, as one text: it is only rebuilt when this changes.
function overviewShape(o) {
  return o.items.map(function(it) { return it.kind + "|" + it.key + "|" + (it.working ? 1 : 0) + "|" + (it.note || it.name + "|" + it.role) }).join("\n")
}

// A long task in one line: its first sentence (at least 25 characters, so a
// lead like "Karte #403 (…):" keeps what follows it; "z. B." ends none).
function taskShort(prompt) {
  var text = String(prompt || "").trim(), ends = /[^\s.!?]{3,}[.!?](?=\s)/g, m
  while ((m = ends.exec(text)))
    if (m.index + m[0].length >= 25) return text.slice(0, m.index + m[0].length)
  return text
}

// A working row's lines; "" for one that has nothing to say.
function taskText(s, lang) {
  return s.prompt ? Strings.tl(lang, "ask.task", Strings.tl(lang, "quote", taskShort(s.prompt))) : ""
}

// "Schritt 3 von 5: Titel", from the agent's own list of steps.
function stepText(s, lang) {
  var p = s.steps
  if (!p) return ""
  if (p.done >= p.total) return Strings.tl(lang, "row.steps.done", p.total)
  var text = Strings.tl(lang, "row.step", p.done + 1, p.total)
  return p.title ? text + ": " + p.title : text
}

// "jetzt: …": the main session's newest tool, or that it thinks.
function nowText(s, now, lang) {
  var newest = null
  for (var i = 0; i < s.running.length; i++)
    if (!s.running[i].agent && (!newest || s.running[i].at >= newest.at)) newest = s.running[i]
  return Strings.tl(lang, "row.now", newest ? toolText(newest, lang) : Strings.tl(lang, "work.thinking"))
}

// The session's subagents: one per id with the step it runs, else the one
// it finished last; the running ones first. One that was quiet for subQuiet
// seconds is taken as gone (agents that do not say when a subagent ends);
// a "live" one (Codex said it started, #551) stays until it ends.
var subQuiet = 180
function subagents(s, now) {
  var by = {}, order = []
  function put(x, running) {
    if (!x.agent) return
    var key = x.aid || x.agent
    if (!by[key]) order.push(key)
    by[key] = { name: x.agent, step: x, running: running }
  }
  var i
  for (i = 0; i < (s.last || []).length; i++) if (s.last[i].live || !(s.last[i].at > 0) || now - s.last[i].at <= subQuiet) put(s.last[i], false)
  for (i = 0; i < s.running.length; i++) put(s.running[i], true)
  var list = order.map(function(k) { return by[k] })
  return list.filter(function(x) { return x.running }).concat(list.filter(function(x) { return !x.running }))
}

// "2 Subagents: Explore liest X · Plan sucht Y"; from the third on "+N".
function subagentsText(s, now, lang) {
  var list = subagents(s, now)
  if (!list.length) return ""
  var parts = list.slice(0, 2).map(function(x) { return stepLine(x.step, lang) })
  if (list.length > 2) parts.push(Strings.tl(lang, "ask.more", list.length - 2))
  return list.length === 1 ? Strings.tl(lang, "subs.one", parts[0]) : Strings.tl(lang, "subs.many", list.length, parts.join(" · "))
}

// One step with who did it: "liest a.js", a subagent's "Explore liest a.js";
// one that has just started and runs no tool yet "überlegt …".
function stepLine(step, lang) {
  var text = step.tool ? toolText({ tool: step.tool, detail: step.detail, agent: "" }, lang) : Strings.tl(lang, "work.thinking")
  return step.agent && step.agent !== "Subagent" ? step.agent + " " + text : step.agent ? Strings.tl(lang, "ask.sub") + " " + text : text
}

// The row unfolded: the session's last steps (the hook's ring), newest first;
// a failed one says so in front (a long line is cut at its end).
var trailShown = 5
function trailLines(s, lang) {
  return (s.trail || []).slice(-trailShown).reverse().map(function(x) {
    return x.failed ? Strings.tl(lang, "row.failed", stepLine(x, lang)) : stepLine(x, lang)
  })
}

// Right in a working row's head: since when.
function worksText(s, now, lang) {
  if (!(s.since > 0)) return Strings.tl(lang, "rest.working")
  var min = Math.floor(Math.max(0, now - s.since) / 60)
  return min < 1 ? Strings.tl(lang, "row.works.new") : Strings.tl(lang, "ask.works.min", min)
}

// A resting row's state ("fertig seit 12 min"); error: it ended with one.
function restText(s, now, lang) {
  var st = stateOf(s, now), min = Math.floor(Math.max(0, now - s.updated) / 60)
  if (s.error && (st === "done" || st === "idle")) return { text: s.errorText || Strings.tl(lang, "state.apiError"), error: true }
  var text = st === "done" || (st === "idle" && s.state === "done") ? (min < 1 ? Strings.tl(lang, "rest.done.new") : Strings.tl(lang, "rest.done", min))
    : st === "stale" ? Strings.tl(lang, "rest.stale", min)
    : st === "asked" ? askedText(s, now, lang)
    : Strings.hasIn(lang, "rest." + st) ? Strings.tl(lang, "rest." + st) : st
  return { text: text, error: false }
}

// An open terminal prompt left the alarm after two minutes: it may have been answered there.
// A question (at the round's end, #552, or in the agent's window) waits for sure (#553).
function askedText(s, now, lang) {
  var key = s.tool === "AskUserQuestion" ? "rest.asks" : "rest.asked"
  var min = s.waitsSince > 0 ? Math.floor(Math.max(0, now - s.waitsSince) / 60) : 0
  return min < 1 ? Strings.tl(lang, key) : Strings.tl(lang, key + ".min", min)
}

// A resting row's one line of detail: what it may be asking in its terminal, else
// the agent's last words of its round (#549), else its task.
function restDetail(s, now, lang) {
  if (stateOf(s, now) === "asked") return s.tool === "AskUserQuestion" ? lastQuestion(s.detail) : (s.tool ? s.tool + ": " : "") + s.detail
  if (s.reply) return Strings.tl(lang, "row.reply", s.reply)
  return s.prompt ? Strings.tl(lang, "quote", taskShort(s.prompt)) : ""
}

// The question alone, without the sentence before it the hook keeps for short
// questions (#555): the narrow row would cut the question off. A sentence ends
// after a word of 3+ letters and ".!?" (maybe a closing quote), the next starts
// with a capital; known abbreviations do not end one. In doubt the whole text.
var abbreviations = /^(bzw|usw|inkl|exkl|ggf|evtl|vgl|bspw|zzgl|etc|sog|ca)$/i
function lastQuestion(text) {
  text = text || ""
  if (!/\?[^A-Za-z0-9\u00C0-\u024F]*$/.test(text)) return text
  var re = /([^\s.!?„“”"'»«]{3,})[.!?][“”"'»«]?\s+(?=[„“"'»«(]*(\S))/g, start = 0, m
  while ((m = re.exec(text)))
    if (!abbreviations.test(m[1]) && m[2] !== m[2].toLowerCase()) start = re.lastIndex
  return text.slice(start)
}

// The context window beside it, wherever the island knows it; warn from contextFrom on (as the request card, #399).
function contextNote(usage, s, lang) {
  var u = usage && usage.sessions[s.id], full = u ? u.context : 0
  return { text: full > 0 ? Strings.tl(lang, "usage.context", Math.round(full)) : "", warn: full >= contextFrom }
}

// What a screen reader says for a row: a button that unfolds the last steps.
function rowLabel(row, state, open, lang) {
  return [row.name, row.role, state, Strings.tl(lang, open ? "a11y.unfolded" : "a11y.folded")].join(", ")
}

// The open view's "Für dich" block (#175) holds the sessions waiting for the
// user; the list below it the others. forYou: which of the two.
function forYouPart(sessions, now, forYou) {
  return sessions.filter(function(s) { return (stateOf(s, now) === "needs") === forYou })
}

function shownCount(sessions, now, hidden) {
  return sessions.filter(function(s) { return shown(s, now, hidden) }).length
}

// A session without a window the user can get to: one Claude's background
// service runs (claude --bg), or whose terminal window is gone. windows:
// the addresses Hyprland has now, with or without "0x"; an empty list says
// nothing (Hyprland not read yet). Orca sessions stay reachable, the hook
// brings up Orca and their pane.
function background(s, windows) {
  if (s.origin === "daemon") return true
  if (s.orca || !windows || !windows.length) return false
  var bare = s.window.replace(/^0x/, "")
  for (var i = 0; i < windows.length; i++) if (String(windows[i]).replace(/^0x/, "") === bare) return false
  return true
}

function backgroundCount(sessions, now, windows, hidden) {
  return sessions.filter(function(s) { return shown(s, now, hidden) && background(s, windows) }).length
}

// The user can end a session from the island when nothing else gets them to it.
// (started: the hook ends only a process it can tell from a later one with the same pid, #444)
function canEnd(s, windows) {
  return s.pid > 0 && s.started > 0 && background(s, windows)
}

// The question before the user ends a session from the island.
function endQuestion(s, now, lang) {
  return Strings.tl(lang, stateOf(s, now) === "working" ? "end.questionWorking" : "end.question", s.name, agentName(s.agent))
}

// The user hides a session's row (not one with an open request).
function canHide(s, now) { return liveRequests(s, now).length === 0 }

// The hidden ones that still matter: a session gone from state.json or
// with a newer hook event is shown again and leaves the list.
function hide(hidden, sessions, s) {
  var next = {}
  for (var i = 0; i < sessions.length; i++) {
    var id = sessions[i].id
    if (hidden[id] === sessions[i].updated) next[id] = hidden[id]
  }
  if (s) next[s.id] = s.updated
  return next
}

function count(sessions, state, now) {
  return sessions.filter(function(s) { return stateOf(s, now) === state }).length
}

// Something the island itself can answer (buttons, options): only that
// holds pop-ups back.
function answerable(asks) { return asks.some(function(a) { return !!a.request }) }

function hasRequests(sessions) { return sessions.some(function(s) { return s.requests.length > 0 }) }

// Omarchy's notifications.keyboard while something waits (#193, B10): the
// safe answer of the oldest request in the open view's list (Click.key of
// RequestButtons/QuestionPicker), so Enter never allows by accident.
// "" when no request waits; then the newest notification takes the keys.
function keyboardTarget(asks) {
  for (var i = 0; i < asks.length; i++) {
    var r = asks[i].request
    if (!r) continue
    if (r.kind === "plan") return "list|" + asks[i].key + "|revise"
    if (r.kind === "question") {
      var q = r.questions[0]
      return q && q.options.length ? "list|" + asks[i].key + "|" + q.question + "|" + q.options[0].label : ""
    }
    return "list|" + asks[i].key + "|deny"
  }
  return ""
}

// Everything waiting for the user, as a queue: one entry per open request
// (the island can answer it), oldest first, then one per session that asks
// in its terminal (request null).
function asks(sessions, now) {
  var list = [], terminal = []
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i]
    if (stateOf(s, now) !== "needs") continue
    var live = liveRequests(s, now)
    if (!live.length) terminal.push({ key: s.id, session: s, request: null })
    for (var j = 0; j < live.length; j++) list.push({ key: s.id + "/" + live[j].id, session: s, request: live[j] })
  }
  list.sort(function(a, b) { return (a.request.until - a.request.wait) - (b.request.until - b.request.wait) })
  return list.concat(terminal)
}

// The ask the island keeps showing until it is done (or the user pages):
// a new event or request never makes it jump. A terminal question gives way
// to one the island can answer.
function shownKey(list, key) {
  for (var i = 0; i < list.length; i++)
    if (list[i].key === key && (list[i].request || !answerable(list))) return key
  return list.length ? list[0].key : ""
}

function askPos(list, key) {
  for (var i = 0; i < list.length; i++) if (list[i].key === key) return i
  return 0
}

// The ask `step` places further (wraps around), as its key.
function pagedKey(list, key, step) {
  if (list.length < 2) return key
  return list[(askPos(list, key) + step + list.length) % list.length].key
}

// The stack of requests (#398): everything that waits and everything done
// since the stack was last empty, as [{ key, session, agent, label, done }].
// The header counts progress in it: "Rückfrage 2 von 3" is one done, three
// in all; a new request makes the total grow, and once nothing waits the
// stack starts anew. Whatever leaves the queue counts as done, however it
// left (answered here or in the terminal, run out, its session ended): it
// no longer waits for the user, and so the count never runs backwards. One
// exception: a request that ran out goes on in its session's terminal, and
// that is the same question, not a done one plus a new one.
function stackNext(stack, list) {
  if (!list.length) return []
  var open = {}, waits = {}, i
  for (i = 0; i < stack.length; i++) if (!stack[i].done) waits[stack[i].key] = true
  for (i = 0; i < list.length; i++) open[list[i].key] = true
  var moved = {}  // sessions that ask in their terminal only now
  for (i = 0; i < list.length; i++) if (!list[i].request && !waits[list[i].key]) moved[list[i].key] = true
  var next = [], slots = []
  for (i = 0; i < stack.length; i++) {
    var it = stack[i], goesOn = !it.done && it.key !== it.session && moved[it.session]
    if (goesOn) delete moved[it.session]
    if (!it.done && (open[it.key] || goesOn)) { slots.push(next.length); next.push(null) }
    else next.push(it.done ? it : { key: it.key, session: it.session, agent: it.agent, label: it.label, done: true })
  }
  // The open ones keep the queue's order (oldest first), the done ones their place.
  for (i = 0; i < list.length; i++) {
    var item = { key: list[i].key, session: list[i].session.id, agent: list[i].session.agent, label: chipLabel(list[i]), done: false }
    if (i < slots.length) next[slots[i]] = item
    else next.push(item)
  }
  return next
}

// "Rückfrage 2 von 3"; "" while the stack only ever held one. The number is
// the shown request's place in the stack, the done ones counted (#399): it
// says what the highlighted chip says. Answered in turn that is 1, 2, 3;
// paged to the third without an answer it is "3 von 3".
function stackHeader(stack, key, lang) {
  if (stack.length < 2) return ""
  var shown = -1, first = -1  // the shown one is gone for a moment: the first that still waits
  for (var i = 0; i < stack.length; i++) {
    if (stack[i].done) continue
    if (first < 0) first = i
    if (stack[i].key === key) shown = i
  }
  return Strings.tl(lang, "ask.count", (shown < 0 ? first : shown) + 1, stack.length)
}

// A request's chip: project and worktree where the folders say so (Orca:
// …/workspaces/PROJECT/WORKTREE), else the session's name; a subagent's
// request names the subagent, so two chips of one session differ.
function chipLabel(ask) {
  var s = ask.session, parts = String(s.cwd || "").replace(/\/+$/, "").split("/")
  var n = parts.length
  if (ask.request && ask.request.agent) return s.name + " · " + ask.request.agent
  return n > 3 && parts[n - 3] === "workspaces" ? parts[n - 2] + " · " + parts[n - 1] : s.name
}

// The chips under the header: all of them up to `max`, else one fewer
// around the shown one (the "+3" needs room too), with how many hide on each side and the
// nearest one there that still waits ("" if none: the "+3" does nothing).
function chips(stack, key, max) {
  var cur = 0, i, n = stack.length <= max ? stack.length : max - 1
  for (i = 0; i < stack.length; i++) if (stack[i].key === key && !stack[i].done) cur = i
  var from = Math.max(0, Math.min(stack.length - n, cur - Math.floor((n - 1) / 2)))
  var to = from + n, beforeKey = "", afterKey = ""
  for (i = from - 1; i >= 0 && !beforeKey; i--) if (!stack[i].done) beforeKey = stack[i].key
  for (i = to; i < stack.length && !afterKey; i++) if (!stack[i].done) afterKey = stack[i].key
  return { before: from, beforeKey: beforeKey, after: stack.length - to, afterKey: afterKey,
           chips: stack.slice(from, to).map(function(it) {
             return { key: it.key, agent: it.agent, label: it.label, done: it.done, current: !it.done && it.key === key }
           }) }
}

// The chips' widths in one line of `room`: each at most what its text needs;
// when that is too much, the short ones keep theirs and the long ones share
// what is left (their labels are cut in the middle).
function chipWidths(needs, room) {
  var order = needs.map(function(w, i) { return i }).sort(function(a, b) { return needs[a] - needs[b] })
  var out = [], left = Math.max(0, room)
  for (var k = 0; k < order.length; k++) {
    out[order[k]] = Math.min(needs[order[k]], left / (order.length - k))
    left -= out[order[k]]
  }
  return out
}

// What a screen reader says for a chip: whose request, and its state.
function chipName(chip, lang) {
  var name = agentName(chip.agent) + ", " + chip.label
  return chip.done ? Strings.tl(lang, "a11y.chipDone", name) : chip.current ? Strings.tl(lang, "a11y.chipCurrent", name) : Strings.tl(lang, "a11y.chip", name)
}

// Which way the card slides to another request: +1 the next one comes from
// the right, -1 the previous one from the left. A click on a chip goes the
// way the chips lie; a request that is gone (answered) always leaves forward.
function slideDir(stack, fromKey, toKey) {
  var from = -1, to = -1
  for (var i = 0; i < stack.length; i++) {
    if (stack[i].done) continue
    if (stack[i].key === fromKey) from = i
    if (stack[i].key === toKey) to = i
  }
  return from !== -1 && to !== -1 && to < from ? -1 : 1
}

// The card's three context lines (#398); "" for one that has nothing to say.
// Who asks: the agent, its main session or a subagent, and since when it
// waits (#547: its request, else since the session began to wait; records
// from before it: its last hook event). Terminal prompts do not say who in
// the session asks.
// In three pieces (#399), so a line too long cuts the name and not what
// follows: who, since when, and how full the session's context is (always,
// where the island knows it; `warn` from where the row under "Agents" starts
// to show it).
function askWho(ask, now, lang, usage) {
  var s = ask.session, r = ask.request, who = [agentName(s.agent)], since = ""
  if (r) who.push(!r.agent ? Strings.tl(lang, "ask.main") : r.agent === "Subagent" ? Strings.tl(lang, "ask.sub") : Strings.tl(lang, "ask.subNamed", r.agent))
  var from = r ? r.until - r.wait : s.waitsSince || s.updated
  if (from > 0) {
    var d = Math.max(0, Math.floor(now - from))
    since = " · " + (d < 60 ? Strings.tl(lang, "ask.waits", d) : Strings.tl(lang, "ask.waits.min", Math.floor(d / 60)))
  }
  var u = usage && usage.sessions[s.id], full = u ? u.context : 0
  return { who: who.join(" · "), since: since, warn: full >= contextFrom,
           context: full > 0 ? " · " + Strings.tl(lang, "usage.context", Math.round(full)) : "" }
}

// The task: what the user last typed in this session.
function askTask(ask, lang) {
  var prompt = ask.session.prompt || ""
  return prompt ? Strings.tl(lang, "ask.task", Strings.tl(lang, "quote", prompt)) : ""
}

// The last step before the request: the tool that agent finished last (the
// hook's "last", one entry per agent of the session); for a prompt in the
// terminal the session's newest.
function askLast(ask, lang) {
  var list = ask.session.last || [], r = ask.request, step = null
  for (var i = 0; i < list.length; i++) if (list[i].tool && (!r || list[i].agent === r.agent)) step = list[i]
  return step ? Strings.tl(lang, "ask.last", toolText({ tool: step.tool, detail: step.detail, agent: "" }, lang)) : ""
}

// The word on the card right after an answer ("Erlaubt"), as a text key.
function confirmKey(kind, decision) {
  if (kind === "question") return "done.answer"
  if (kind === "plan") return decision === "revise" ? "done.revise" : "done.approve"
  return decision === "always" ? "done.always" : decision === "deny" ? "done.deny" : decision === "stop" ? "done.stop" : "done.allow"
}

// Deny with the user's words, or deny and stop the turn (#548): Claude takes
// both in its PermissionRequest answer; Codex fails closed on them.
function denyWithWords(s, r) { return !!r && r.kind === "permission" && s.agent === "claude" }

// A sideways swipe on the touchpad pages (#398). Wheel events come in many
// small steps: they add up while they point sideways and the same way, and
// past swipeAt the card pages once; then it rests until the fingers have
// paused for swipeRest ms, so one long swipe is one page. Up and down
// belongs to the question's own scrolling. state: { acc, at, rest } (ms);
// dx < 0 scrolls to the right: the next request.
var swipeAt = 120, swipeRest = 400
function swipe(state, dx, dy, t) {
  if (Math.abs(dx) <= Math.abs(dy)) return { acc: 0, at: t, rest: state.rest, step: 0 }
  if (t < state.rest) return { acc: 0, at: t, rest: t + swipeRest, step: 0 }
  var turned = state.acc !== 0 && (state.acc < 0) !== (dx < 0)
  var acc = t - state.at > swipeRest || turned ? dx : state.acc + dx
  if (Math.abs(acc) < swipeAt) return { acc: acc, at: t, rest: state.rest, step: 0 }
  return { acc: 0, at: t, rest: t + swipeRest, step: acc < 0 ? 1 : -1 }
}

// The short text of an ask: the request's command (the question, the
// plan's title), or what the session asks in its terminal.
function askText(ask, lang) {
  var r = ask && ask.request ? ask.request : null
  if (r && r.kind === "question") return r.detail
  if (r && r.kind === "plan") return Strings.tl(lang, "ask.plan", r.detail)
  if (r) return (r.tool ? r.tool + ": " : "") + r.detail
  var s = ask && ask.session
  if (asksQuestion(ask)) return s.detail
  return s && s.detail ? (s.tool ? s.tool + ": " : "") + s.detail : ""
}

// States that changed between two reads, and which sessions just finished.
function transitions(before, sessions) {
  var changed = false, finished = []
  for (var i = 0; i < sessions.length; i++) {
    var was = before[sessions[i].id]
    if (was === undefined || was === sessions[i].state) continue
    changed = true
    if (was !== "done" && sessions[i].state === "done") finished.push(sessions[i].id)
  }
  return { changed: changed, finished: finished }
}

function statesOf(sessions) {
  var states = {}
  for (var i = 0; i < sessions.length; i++) states[sessions[i].id] = sessions[i].state
  return states
}

// A question asked in the agent's window, not here: Codex's (#551), or
// Claude's while the island was not running.
function asksQuestion(ask) {
  return !!ask && !ask.request && !!ask.session && ask.session.tool === "AskUserQuestion"
}

// What the needs view says next to the session's name.
function askLabel(ask, lang) {
  var kind = ask && ask.request ? ask.request.kind : asksQuestion(ask) ? "question" : ""
  return Strings.tl(lang, kind === "question" ? "ask.question" : kind === "plan" ? "ask.planLabel" : "ask.needs")
}

// Answers to a question request, as chosen in the island so far:
// { "question text": ["label", …] }. A free text answer is a label of its own.
function chosen(sel, question, label) {
  var list = (sel || {})[question] || []
  return list.indexOf(label) !== -1
}

function toggleOption(sel, q, label) {
  var next = {}
  for (var k in sel || {}) next[k] = sel[k].slice()
  var list = next[q.question] || []
  if (!q.multiSelect) list = [label]
  else if (list.indexOf(label) !== -1) list = list.filter(function(l) { return l !== label })
  else list = list.concat([label])
  next[q.question] = list
  return next
}

// The user's own text instead of (or, with several allowed, next to) the options.
function setOwnAnswer(sel, q, text) {
  text = String(text || "").replace(/\s+/g, " ").trim()
  var labels = q.options.map(function(o) { return o.label })
  var next = toggleOption(sel, { question: q.question, multiSelect: true }, "")
  var kept = q.multiSelect ? (next[q.question] || []).filter(function(l) { return l && labels.indexOf(l) !== -1 }) : []
  next[q.question] = text ? kept.concat([text]) : kept
  return next
}

// The text the user typed for this question (an answer that is no option).
function ownAnswer(sel, q) {
  var labels = q.options.map(function(o) { return o.label })
  var list = (sel || {})[q.question] || []
  for (var i = 0; i < list.length; i++) if (labels.indexOf(list[i]) === -1) return list[i]
  return ""
}

// Whether an option row of question q shows its mark; label "" is the
// "Eigene Antwort" row. While its field is open (typingOwn) it is marked,
// and with one choice only the options it would replace are not.
function marked(sel, q, label, typingOwn) {
  if (label === "") return typingOwn || ownAnswer(sel, q) !== ""
  return chosen(sel, q.question, label) && !(typingOwn && !q.multiSelect)
}

function answersComplete(questions, sel) {
  if (!questions.length) return false
  for (var i = 0; i < questions.length; i++)
    if (!((sel || {})[questions[i].question] || []).length) return false
  return true
}

// Next to a greyed-out "Antworten": how many questions still lack an answer.
function openText(questions, sel, lang) {
  var open = 0
  for (var i = 0; i < questions.length; i++)
    if (!((sel || {})[questions[i].question] || []).length) open++
  return open === 0 ? "" : open === 1 ? Strings.tl(lang, "question.open.one") : Strings.tl(lang, "question.open.many", open)
}

// Markdown links in a plan as HTML links in the theme's color: Qt's markdown
// reader paints [text](url) in its own fixed blue, inline HTML keeps a color.
// Every image (inline, with title, reference style) becomes a link and the
// plan's own HTML tags plain text, so showing a plan never loads anything
// from the net. What looks like code (spans, fences) keeps its look, but a
// zero-width space after every "!" before "[" and every "<" before a tag:
// where Qt's reader sees no code (unequal backtick runs, fences that do not
// close), that is no image and no tag either (#226).
function planLinks(text, color) {
  function esc(t) { return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") }
  function inert(t) { return t.replace(/!\[/g, "!\u200b[").replace(/<(?=[A-Za-z\/!?])/g, "<\u200b") }
  function prose(t) {
    return t.replace(/!\[/g, "[").replace(/\[([^\]\n]*)\]\(([^)\s]+)\)|<(?=[A-Za-z\/!?])/g, function(all, label, url) {
      if (all === "<") return "&lt;"
      return '<a href="' + esc(url) + '" style="color:' + esc(String(color)) + '">' + esc(label || url) + "</a>"
    })
  }
  var fence = false
  return String(text || "").split("\n").map(function(line) {
    if (/^\s{0,3}(```|~~~)/.test(line)) { fence = !fence; return inert(line) }
    return fence ? inert(line) : line.split(/(`+[^`]*`+)/).map(function(part, i) { return i % 2 ? inert(part) : prose(part) }).join("")
  }).join("\n")
}

// One question with one choice: a click on an option answers right away.
function answersAtOnce(questions) {
  return questions.length === 1 && !questions[0].multiSelect
}

// What the hook hands to Claude: per question the labels in the options'
// order, the user's own text last, joined with ", " (as Claude's own dialog).
function answerPayload(questions, sel) {
  var payload = {}
  for (var i = 0; i < questions.length; i++) {
    var q = questions[i], list = (sel || {})[q.question] || []
    var labels = q.options.map(function(o) { return o.label })
    var ordered = labels.filter(function(l) { return list.indexOf(l) !== -1 })
      .concat(list.filter(function(l) { return labels.indexOf(l) === -1 }))
    if (ordered.length) payload[q.question] = ordered.join(", ")
  }
  return payload
}

// Ticker: what a working session does right now, in a few words.
// (the text key for each tool: Strings "tool.…"; Bash only shows "$ ";
// Codex's apply_patch: the hook writes its files)
var toolVerb = { Read: "Read", Edit: "Edit", MultiEdit: "Edit", Write: "Write", NotebookEdit: "Edit",
                 Grep: "Grep", Glob: "Grep", WebFetch: "WebFetch", WebSearch: "WebSearch",
                 Agent: "Agent", Task: "Agent", Skill: "Skill", apply_patch: "Edit" }

function verb(tool, lang) {
  return tool === "Bash" ? "$ " : toolVerb[tool] ? Strings.tl(lang, "tool." + toolVerb[tool]) : ""
}
var fileTools = { Read: true, Edit: true, MultiEdit: true, Write: true, NotebookEdit: true }

function toolText(r, lang) {
  if (!r) return ""
  var detail = r.detail
  if (fileTools[r.tool]) detail = detail.replace(/\/+$/, "").split("/").pop()
  var text
  if (verb(r.tool, lang) && detail) text = verb(r.tool, lang) + detail
  else if (/^mcp__/.test(r.tool)) text = r.tool.replace(/^mcp__/, "").replace(/__/, ": ") + (detail ? " " + detail : "")
  else text = r.tool + (detail ? ": " + detail : "")
  return text + (r.agent ? " (" + r.agent + ")" : "")  // the subagent after it, no "·" chain (#194)
}

// The newest tool a working session runs, or null.
function currentTool(s, now) {
  if (stateOf(s, now) !== "working" || !s.running.length) return null
  var newest = s.running[0]
  for (var i = 1; i < s.running.length; i++) if (s.running[i].at >= newest.at) newest = s.running[i]
  return newest
}

// The ticker's line for one session: its tool, or that it thinks.
function workText(s, now, lang) {
  var r = currentTool(s, now)
  return r ? toolText(r, lang) : Strings.tl(lang, "work.thinking")
}

// The ticker in pill and peek: the most recently busy working session,
// with its name when several work. "" when none works.
function ticker(sessions, now, hidden, lang) {
  var working = sessions.filter(function(s) { return stateOf(s, now) === "working" && shown(s, now, hidden) })
  if (!working.length) return ""
  var best = working[0], bestAt = -1
  for (var i = 0; i < working.length; i++) {
    var r = currentTool(working[i], now)
    var at = r ? r.at : working[i].updated
    if (at > bestAt) { best = working[i]; bestAt = at }
  }
  return (working.length > 1 ? best.name + ": " : "") + workText(best, now, lang)
}

// The mark for "braucht dich" in the pill: the agent of the ask shown first.
function needsMark(sessions, now) {
  var list = asks(sessions, now)
  return agentMark(list.length ? list[0].session.agent : "claude")
}

// The one working session's agent (summary "Codex arbeitet"); Claude when none or several.
function workingAgent(sessions, now) {
  var working = sessions.filter(function(s) { return stateOf(s, now) === "working" })
  return working.length === 1 ? working[0].agent : "claude"
}

// From here on a session's context window is worth a look.
var contextFrom = 60

// usage.json from omarchy-buddy-statusline: each session's context window.
// (The limits stay out of the island, Omarchy's Agents panel shows them.)
function parseUsage(raw) {
  var data = {}
  try { data = JSON.parse(String(raw || "{}")) } catch (e) { data = {} }
  if (!data || typeof data !== "object") data = {}
  var sessions = {}
  for (var id in data.sessions || {}) sessions[id] = { context: Number((data.sessions[id] || {}).context || 0) }
  return { sessions: sessions }
}

// How long the island can still answer a request: seconds under a minute,
// whole minutes from there on ("noch 5 min" for 302 s).
function countdownText(remaining, lang) {
  var s = Math.ceil(remaining)
  return s < 60 ? Strings.tl(lang, "countdown", s) : Strings.tl(lang, "countdown.min", Math.round(s / 60))
}

// A plan for the island's small text: headings become bold lines of their
// own (two trailing spaces break the line); as markdown headings they would
// be far bigger than everything else. The empty line before one ends a list
// (otherwise the heading would join its last item).
function planMarkdown(text) {
  return String(text || "").split("\n").map(function(line, i) {
    var m = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    return m ? (i > 0 ? "\n" : "") + "**" + m[1] + "**  " : line
  }).join("\n")
}
