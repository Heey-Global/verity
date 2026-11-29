"""QA role mockups: project session list, QA issues, QA flow, Home inbox and Home quality.
Reuses the agents_gen component set (design-system tokens). UI copy English, captions German."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from agents_gen import (P, C, M, CW, Svg, tint, tile, button, text_button, tag, dot_word,
                        spinner_word, card, filter_chips, composer, phone, nav_back, agent_header)
from viz import sparkline

W, H = P(390), P(844)


def row_chevron(s, L, ry):
    s.icon("chevron-right", L + CW - P(30), ry, P(16), "textFaint")


def stepper(s, x, y, w, steps, current):
    n = len(steps)
    gap = w / (n - 1)
    for i in range(n - 1):
        s.line(x + i * gap, y, x + (i + 1) * gap, y, "success" if i < current else "border", 2)
    for i, lab in enumerate(steps):
        cx = x + i * gap
        if i < current:
            s.circle(cx, y, P(6), fill="success")
        elif i == current:
            s.circle(cx, y, P(7), fill=tint("action", "fill"), stroke="action", sw=2)
        else:
            s.circle(cx, y, P(5), fill="surface", stroke="border", sw=2)
        anchor = "start" if i == 0 else "end" if i == n - 1 else "middle"
        s.t(cx, y + P(22), lab, "caption", "text" if i == current else "textMuted", anchor)


def qa_header(s, x, y, selected):
    L = x + M
    nav_back(s, L, y + P(72), "website")
    agent_header(s, L, y + P(88), "shield", "QA", "Role in website · repair within mandate")
    filter_chips(s, L, y + P(144), ["Issues · 3", "Flow", "Chat"], selected)


# ---------- 1 project ----------
def project(s, x, y):
    phone(s, x, y, "1 · Projekt", "QA als feste Rolle oben, Sessions darunter")
    L = x + M
    nav_back(s, L, y + P(72), "Projects")
    s.t(L, y + P(112), "website", "display")
    s.t(L, y + P(148), "Roles", "label")
    gy = y + P(158)
    card(s, L, gy, CW, P(2 * 64))
    roles = [("user", "Project agent", "Plans work, starts sessions", None),
             ("shield", "QA", "3 open · 1 repair running", ("NEEDS YOU", "attention"))]
    for i, (ic, name, sub, tg) in enumerate(roles):
        ry = gy + i * P(64)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(16), ic)
        s.t(L + P(60), ry + P(30), name, "row")
        s.t(L + P(60), ry + P(49), sub, "subtitle")
        if tg:
            tag(s, L + CW - P(40), ry + P(22), tg[0], tg[1], "end")
        row_chevron(s, L, ry + P(24))
    filter_chips(s, L, y + P(310), ["All", "Running", "From QA", "Done"])
    s.t(L, y + P(370), "Sessions", "label")
    py = y + P(380)
    rows = [("Fix Renovate typecheck", "From QA · issue “Renovate PR #2188”", "spin", "Working"),
            ("Login flow rework", "Started by you", "neutral", "Idle"),
            ("Nightly e2e flake", "From QA · root cause analysis", "spin", "Analyzing"),
            ("Contact form", "From Project agent", "success", "Mergeable")]
    card(s, L, py, CW, P(len(rows) * 62))
    for j, (title, ctx, st, word) in enumerate(rows):
        ry = py + j * P(62)
        if j:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(26), title, "row")
        if ctx.startswith("From QA"):
            s.icon("shield", L + P(16), ry + P(34), P(13), "actionLabel")
            s.t(L + P(34), ry + P(46), ctx, "subtitle", "actionLabel")
        else:
            s.icon("corner", L + P(16), ry + P(34), P(13), "textFaint")
            s.t(L + P(34), ry + P(46), ctx, "subtitle")
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(26), word)
        else:
            dot_word(s, L + CW - P(16), ry + P(26), word, st, "end")
    s.t(L, py + P(len(rows) * 62) + P(28), "Sessions from QA stay normal sessions;", "footnote")
    s.t(L, py + P(len(rows) * 62) + P(46), "they end with a PR and are linked to an issue.", "footnote")


# ---------- 2 QA issues ----------
def qa_issues(s, x, y):
    phone(s, x, y, "2 · QA · Vorgänge", "Ruhige Arbeitsliste, kein Eingabefeld")
    qa_header(s, x, y, 0)
    L = x + M
    # needs you
    iy = y + P(192)
    card(s, L, iy, CW, P(176))
    s.t(L + P(16), iy + P(28), "Vulnerable image parser", "row")
    s.t(L + P(16), iy + P(46), "Dependency · high · affects upload", "subtitle")
    tag(s, L + CW - P(16), iy + P(14), "NEEDS YOU", "attention", "end")
    s.line(L + P(16), iy + P(62), L + CW - P(16), iy + P(62))
    s.lines(L + P(16), iy + P(86), ["Fix needs a major update (v3 → v4);", "2 files use the changed API."],
            "bodySmall", "textMuted")
    button(s, L + P(16), iy + P(124), P(150), "Approve repair", "primary", "compact")
    button(s, L + P(176), iy + P(124), P(150), "Details", "secondary", "compact")
    # working with stepper
    iy2 = iy + P(184)
    card(s, L, iy2, CW, P(186))
    s.t(L + P(16), iy2 + P(28), "Renovate PR #2188 failed", "row")
    s.t(L + P(16), iy2 + P(46), "CI · typecheck · opened by Renovate", "subtitle")
    s.line(L + P(16), iy2 + P(62), L + CW - P(16), iy2 + P(62))
    stepper(s, L + P(24), iy2 + P(86), CW - P(48), ["Detected", "Assigned", "Repair", "Review", "Done"], 2)
    s.t(L + P(16), iy2 + P(138), "“Fix Renovate typecheck” · attempt 1 of 2", "bodySmall", "textMuted")
    text_button(s, L + P(16), iy2 + P(168), "Open session")
    # analyzing
    iy3 = iy2 + P(194)
    card(s, L, iy3, CW, P(72))
    s.t(L + P(16), iy3 + P(28), "Nightly e2e on main", "row")
    s.t(L + P(16), iy3 + P(48), "3 failures in 7 days · likely flaky", "subtitle")
    spinner_word(s, L + CW - P(16), iy3 + P(28), "Analyzing")
    # resolved
    iy4 = iy3 + P(80)
    card(s, L, iy4, CW, P(52))
    s.icon("check", L + P(16), iy4 + P(16), P(18), "success")
    s.t(L + P(44), iy4 + P(32), "4 resolved this week", "bodySmall", "textMuted")
    row_chevron(s, L, iy4 + P(18))


# ---------- 3 QA flow ----------
def qa_flow(s, x, y):
    phone(s, x, y, "3 · QA · Ablauf", "Durchlaufzeiten, Reibung, Vorschläge")
    qa_header(s, x, y, 1)
    L = x + M
    # PR checks
    cy = y + P(192)
    card(s, L, cy, CW, P(150))
    s.t(L + P(16), cy + P(26), "PR checks · 14 days", "label")
    s.t(L + P(16), cy + P(58), "8 min", "title")
    s.t(L + P(90), cy + P(58), "median", "subtitle")
    s.t(L + P(150), cy + P(58), "21 min", "title")
    s.t(L + P(244), cy + P(58), "slowest 10 %", "subtitle")
    sparkline(s, L + P(16), cy + P(74), CW - P(32), P(56),
              [11, 12, 10, 13, 12, 14, 13, 15, 14, 17, 16, 18, 20, 21])
    # release breakdown
    ry = cy + P(158)
    card(s, L, ry, CW, P(186))
    s.t(L + P(16), ry + P(26), "Release · last 5 runs", "label")
    s.t(L + P(16), ry + P(56), "24 min", "title")
    s.t(L + P(100), ry + P(56), "was 15 min a month ago", "subtitle")
    stages = [("Build", 6, False), ("Test", 5, False), ("Packaging", 11, True), ("Publish", 2, False)]
    for i, (lab, v, hot) in enumerate(stages):
        by = ry + P(76) + i * P(26)
        s.t(L + P(16), by + P(13), lab, "bodySmall", "textMuted")
        bw = (CW - P(200)) * v / 11
        s.rect(L + P(110), by, bw, P(16), 4, fill="attention" if hot else tint("action", "border"))
        s.t(L + P(118) + bw, by + P(13), f"{v} min" + ("  +8" if hot else ""), "footnote",
            "attention" if hot else "textFaint")
    # session friction + suggestion
    sy = ry + P(194)
    card(s, L, sy, CW, P(170))
    s.t(L + P(16), sy + P(26), "Suggestion", "eyebrow")
    s.t(L + P(16), sy + P(52), "Run typecheck before push", "row")
    s.lines(L + P(16), sy + P(76), ["6 sessions found type errors only in CI,", "≈ 40 min rework in total."],
            "bodySmall", "textMuted")
    button(s, L + P(16), sy + P(114), P(150), "Create task", "primary", "compact")
    button(s, L + P(176), sy + P(114), P(150), "Dismiss", "secondary", "compact")


# ---------- 4 home inbox ----------
def home_inbox(s, x, y):
    phone(s, x, y, "4 · Home · Inbox", "Nur Entscheidungen, mit Absender QA")
    L = x + M
    s.t(L, y + P(100), "Home", "display")
    filter_chips(s, L, y + P(120), ["Inbox · 3", "Quality", "Projects"], 0)
    items = [
        ("QA · website", "DECISION", "attention", "Approve image parser update",
         ["v3 → v4 fixes a high vulnerability;", "2 files use the changed API."], ("Approve", "Ask QA")),
        ("Project agent · org/verity", "QUESTION", "neutral", "Which onboarding variant ships?",
         ["A keeps the current flow, B adds", "the guided tour."], ("Choose", "Discuss")),
    ]
    iy = y + P(172)
    for sender, tg, tone, title, body, (b1, b2) in items:
        card(s, L, iy, CW, P(192))
        tile(s, L + P(16), iy + P(14), "shield" if sender.startswith("QA") else "user", size=24)
        s.t(L + P(50), iy + P(31), sender, "subtitle")
        tag(s, L + CW - P(16), iy + P(16), tg, tone, "end")
        s.t(L + P(16), iy + P(70), title, "row")
        s.lines(L + P(16), iy + P(96), body, "bodySmall", "textMuted")
        button(s, L + P(16), iy + P(140), P(150), b1, "primary", "compact")
        button(s, L + P(176), iy + P(140), P(150), b2, "secondary", "compact")
        iy += P(200)
    card(s, L, iy, CW, P(72))
    tile(s, L + P(16), iy + P(14), "V", size=24)
    s.t(L + P(50), iy + P(31), "Verity", "subtitle")
    s.t(L + P(16), iy + P(58), "Reply draft to Jonas is ready", "row")
    s.t(L, iy + P(110), "Routine QA findings stay in Quality;", "footnote")
    s.t(L, iy + P(128), "approvals and security always land here.", "footnote")


# ---------- 5 home quality ----------
def home_quality(s, x, y):
    phone(s, x, y, "5 · Home · Quality", "Neuer Tab: alle Projekte auf einen Blick")
    L = x + M
    s.t(L, y + P(100), "Home", "display")
    filter_chips(s, L, y + P(120), ["Inbox · 3", "Quality", "Projects"], 1)
    by = y + P(172)
    card(s, L, by, CW, P(64))
    s.t(L + P(16), by + P(26), "Across 3 projects", "label")
    s.t(L + P(16), by + P(50), "5 open · 2 repairing · 1 needs you", "bodySmall")
    projs = [
        ("W", "website", ("NEEDS YOU", "attention"), [
            ("Vulnerable image parser", "neutral", "Waiting for you"),
            ("Renovate PR #2188", "spin", "Repairing"),
            ("Nightly e2e on main", "spin", "Analyzing")]),
        ("V", "org/verity", None, [
            ("Main CI 12 % slower", "neutral", "Trend"),
            ("Deploy workflow failed", "spin", "Repairing")]),
    ]
    py = by + P(72)
    for ini, name, tg, rows in projs:
        h = P(56 + len(rows) * 46)
        card(s, L, py, CW, h)
        s.rect(L + P(16), py + P(12), P(32), P(32), 10, fill=tint("action", "fill"))
        s.t(L + P(32), py + P(34), ini, "row", "action", "middle")
        s.t(L + P(60), py + P(34), name, "row")
        if tg:
            tag(s, L + CW - P(16), py + P(18), tg[0], tg[1], "end")
        for j, (t, st, word) in enumerate(rows):
            ry = py + P(56) + j * P(46)
            s.line(L + P(16), ry, L + CW - P(16), ry)
            s.t(L + P(16), ry + P(28), t, "bodySmall")
            if st == "spin":
                spinner_word(s, L + CW - P(16), ry + P(28), word)
            else:
                dot_word(s, L + CW - P(16), ry + P(28), word, "attention" if "you" in word else st, "end")
        py += h + P(8)
    card(s, L, py, CW, P(56))
    s.rect(L + P(16), py + P(12), P(32), P(32), 10, fill=tint("action", "fill"))
    s.t(L + P(32), py + P(34), "A", "row", "action", "middle")
    s.t(L + P(60), py + P(34), "app", "row")
    dot_word(s, L + CW - P(16), py + P(34), "All clear", "success", "end")


def bubble(s, x, y, rows):
    w = max(len(r) for r in rows) * P(8.0) + P(24)
    h = P(20) + len(rows) * P(20)
    bx = x + CW - w
    s.rect(bx, y, w, h, 16, fill="surfaceAlt", stroke="border")
    s.lines(bx + P(12), y + P(24), rows, "bodySmall")
    return y + h


def ref_card(s, L, y, title, word):
    card(s, L, y, CW, P(52))
    tile(s, L + P(12), y + P(12), "shield", tappable=False, size=28)
    s.t(L + P(50), y + P(31), title, "bodySmall")
    spinner_word(s, L + CW - P(36), y + P(31), word)
    s.icon("chevron-right", L + CW - P(28), y + P(18), P(16), "textFaint")


def qa_chat(s, x, y):
    phone(s, x, y, "6 · QA · Chat", "Gespräch mit Verweisen auf Vorgänge")
    qa_header(s, x, y, 2)
    L = x + M
    s.t(x + W / 2, y + P(206), "Today 08:10", "footnote", None, "middle")
    yy = bubble(s, L, y + P(218), ["Why does the nightly keep failing?"])
    s.lines(L, yy + P(28), ["Three failures in 7 days, all in the", "payment step of checkout.spec. The same",
                            "commit passed on retry, so it looks flaky.", "I am analyzing it here:"], "bodySmall")
    ref_card(s, L, yy + P(108), "Nightly e2e on main", "Analyzing")
    yy = bubble(s, L, yy + P(180), ["Please take care of the Renovate", "update as well."])
    s.icon("check", L, yy + P(16), P(14), "success")
    s.t(L + P(20), yy + P(28), "QA created an issue · 08:14", "footnote")
    s.t(L, yy + P(54), "Done. A repair session has started:", "bodySmall")
    ref_card(s, L, yy + P(66), "Renovate PR #2188", "Repairing")
    composer(s, L, y + H - P(76), CW, "Message QA")


def issue_detail(s, x, y):
    phone(s, x, y, "7 · Vorgang · Detail", "Nachweise und Rückfragen zu genau diesem Thema")
    L = x + M
    nav_back(s, L, y + P(72), "Issues")
    s.t(L, y + P(108), "Renovate PR #2188 failed", "title")
    s.t(L, y + P(128), "website · CI · typecheck · opened by Renovate", "subtitle")
    cy = y + P(144)
    card(s, L, cy, CW, P(64))
    stepper(s, L + P(24), cy + P(24), CW - P(48), ["Detected", "Assigned", "Repair", "Review", "Done"], 2)
    ey = cy + P(72)
    rows = [("Failing check", "typecheck · 3 errors"), ("Revision", "4f2c1a9 · head of PR"),
            ("Session", "Fix Renovate typecheck"), ("Attempts", "1 of 2 allowed")]
    card(s, L, ey, CW, P(len(rows) * 40))
    for i, (k, v) in enumerate(rows):
        ry = ey + i * P(40)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(26), k, "bodySmall", "textMuted")
        s.t(L + P(130), ry + P(26), v, "bodySmall", "actionLabel" if k == "Session" else "text")
    dy = ey + P(len(rows) * 40) + P(30)
    s.t(L, dy, "Discuss", "label")
    s.lines(L, dy + P(26), ["Cause: uuid v14 removed the default", "export; 3 imports need updating."], "bodySmall")
    yy = bubble(s, L, dy + P(66), ["Does the mobile app need this too?"])
    s.lines(L, yy + P(28), ["Mobile still uses uuid v13. I will add a", "follow-up once this repair is verified."],
            "bodySmall")
    composer(s, L, y + H - P(76), CW, "Ask about this issue")


s = Svg(int(5 * W + 6 * 60), int(H + 200))
for i, f in enumerate([project, qa_issues, qa_flow, home_inbox, home_quality]):
    f(s, 60 + i * (W + 60), 130)
s.save("qa-role-concept.svg")

s = Svg(int(3 * W + 4 * 60), int(H + 200))
for i, f in enumerate([qa_issues, qa_chat, issue_detail]):
    f(s, 60 + i * (W + 60), 130)
s.save("qa-role-chat.svg")
