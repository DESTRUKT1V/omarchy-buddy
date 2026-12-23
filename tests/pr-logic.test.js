"use strict"
// PrLogic.js (#550): which branches are asked about, the helper's output
// read safely, the checks summed up and what a row says.
const test = require("node:test")
const assert = require("node:assert/strict")
const P = require("./lib/load").load("PrLogic.js")

test("Checks: rot schlägt alles, sonst laufend, sonst grün, ohne keine", () => {
  assert.equal(P.checks(["SUCCESS", "FAILURE", "IN_PROGRESS"]), "fail")
  assert.equal(P.checks(["SUCCESS", "TIMED_OUT"]), "fail")
  assert.equal(P.checks(["SUCCESS", "ERROR"]), "fail", "ein Status (StatusContext) mit Fehler")
  assert.equal(P.checks(["SUCCESS", "IN_PROGRESS"]), "pending")
  assert.equal(P.checks(["SUCCESS", "PENDING"]), "pending")
  assert.equal(P.checks(["SUCCESS", "SKIPPED", "NEUTRAL"]), "pass")
  assert.equal(P.checks([]), "")
})

test("Zweige: nur gezeigte mit Zweig, ohne main/master, jeder einmal", () => {
  const s = (root, branch) => ({ root: root, branch: branch })
  assert.deepEqual(P.targets([s("/p/a", "karte-2"), s("/p/a", "main"), s("/p/a", ""), s("/p/b", "master"),
                              s("/p/a", "karte-2"), s("", "x"), s("/p/a", "karte-1")]),
                   [{ key: "/p/a\nkarte-1", root: "/p/a", branch: "karte-1" }, { key: "/p/a\nkarte-2", root: "/p/a", branch: "karte-2" }])
})

test("Ausgabe des Helfers: nur offene und gemergte PRs mit github.com-Link", () => {
  const raw = JSON.stringify({
    a: { number: 12, state: "OPEN", url: "https://github.com/o/r/pull/12", checks: ["FAILURE"] },
    b: { number: 13, state: "MERGED", url: "https://github.com/o/r/pull/13", checks: ["FAILURE"] },
    c: { number: 14, state: "CLOSED", url: "https://github.com/o/r/pull/14", checks: [] },
    d: { number: 15, state: "OPEN", url: "javascript:alert(1)", checks: [] },
    e: { number: 16, state: "OPEN", url: "https://github.com/o/r/pull/16 --x", checks: [] },
    f: { number: 0, state: "OPEN", url: "https://github.com/o/r/pull/0", checks: [] },
    g: "kaputt",
  })
  assert.deepEqual(P.parse(raw), {
    a: { number: 12, url: "https://github.com/o/r/pull/12", state: "open", checks: "fail" },
    b: { number: 13, url: "https://github.com/o/r/pull/13", state: "merged", checks: "" },
  })
  assert.deepEqual(P.parse("nicht json"), {})
  assert.deepEqual(P.parse("[1]"), {})
  assert.deepEqual(P.parse(""), {})
})

test("Zeile: Text, Farbe, „braucht dich“ nur bei offen und rot", () => {
  const pr = (state, checks) => ({ number: 7, url: "", state: state, checks: checks })
  assert.deepEqual(P.note(pr("open", "fail"), "de"), { text: "#7 rot", long: "Pull Request #7, Checks rot", tone: "fail" })
  assert.deepEqual(P.note(pr("open", "pending"), "en"), { text: "#7 running", long: "Pull request #7, checks running", tone: "pending" })
  assert.deepEqual(P.note(pr("open", ""), "de"), { text: "#7", long: "Pull Request #7", tone: "" })
  assert.deepEqual(P.note(pr("merged", ""), "de"), { text: "#7 gemergt", long: "Pull Request #7, gemergt", tone: "merged" })
  assert.deepEqual(P.note(null, "de"), { text: "", long: "", tone: "" })
  assert.equal(P.needsYou(pr("open", "fail")), true)
  assert.equal(P.needsYou(pr("open", "pending")), false)
  assert.equal(P.needsYou(null), false)
  const prs = { "/p/a\nk": pr("open", "pass") }
  assert.equal(P.find(prs, { root: "/p/a", branch: "k" }).checks, "pass")
  assert.equal(P.find(prs, { root: "/p/a", branch: "" }), null)
  assert.equal(P.find(undefined, { root: "/p/a", branch: "k" }), null)
})
