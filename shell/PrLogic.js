.pragma library
.import "Strings.js" as Strings

// The pull request of a branch an agent works on (#550), as
// bin/omarchy-buddy-prs finds it with gh: its number, state and checks,
// keyed by the main checkout and the branch. Pure functions, tested in Node.

// GitHub's results of single checks (a check run's conclusion, else a
// status's state or a run's status).
var failed = { FAILURE: 1, ERROR: 1, CANCELLED: 1, TIMED_OUT: 1, ACTION_REQUIRED: 1, STARTUP_FAILURE: 1 }
var passed = { SUCCESS: 1, NEUTRAL: 1, SKIPPED: 1 }

// All checks of a PR → "fail" once one failed, "pending" while one still
// runs, "pass", "" without any.
function checks(list) {
  var pending = false
  for (var i = 0; i < list.length; i++) {
    var c = String(list[i])
    if (failed[c]) return "fail"
    if (!passed[c]) pending = true
  }
  return pending ? "pending" : list.length ? "pass" : ""
}

function key(root, branch) { return root + "\n" + branch }

// The branches to ask about: those of the sessions shown, without the
// usual main branches (a PR from main is rare, the main checkout common).
// shortcut: main/master by name, the repo's own default branch is not read.
function targets(sessions) {
  var seen = {}, list = []
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i], k = key(s.root, s.branch)
    if (!s.branch || !s.root || s.branch === "main" || s.branch === "master" || seen[k]) continue
    seen[k] = true
    list.push({ key: k, root: s.root, branch: s.branch })
  }
  return list.sort(function(a, b) { return a.key < b.key ? -1 : a.key > b.key ? 1 : 0 })
}

// The helper's output → key → { number, url, state: "open" | "merged",
// checks }. Closed PRs and anything odd are left out; the link only ever
// goes to github.com (the helper builds it, this checks it once more).
function parse(raw) {
  var data
  try { data = JSON.parse(String(raw || "{}")) } catch (e) { return {} }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {}
  var out = {}
  for (var k in data) {
    var p = data[k]
    if (!p || typeof p !== "object") continue
    var n = Math.floor(Number(p.number)), url = String(p.url || "")
    var state = p.state === "OPEN" ? "open" : p.state === "MERGED" ? "merged" : ""
    if (!(n > 0) || !state || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)) continue
    out[k] = { number: n, url: url, state: state, checks: state === "open" && Array.isArray(p.checks) ? checks(p.checks) : "" }
  }
  return out
}

function find(prs, s) { return (s.branch && prs && prs[key(s.root, s.branch)]) || null }

// What a row says about it ("#12 rot", long: for a screen reader) and in
// which colour (tone: "fail", "pending", "pass", "merged", "" for an open one without checks).
function note(pr, lang) {
  if (!pr) return { text: "", long: "", tone: "" }
  var tone = pr.state === "merged" ? "merged" : pr.checks, k = tone || "open"
  return { text: Strings.tl(lang, "pr." + k, pr.number), long: Strings.tl(lang, "pr.long." + k, pr.number), tone: tone }
}

// Red checks on an open PR: the user can do something now.
function needsYou(pr) { return !!pr && pr.state === "open" && pr.checks === "fail" }
