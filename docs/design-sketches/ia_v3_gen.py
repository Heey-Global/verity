#!/usr/bin/env python3
"""Mockups for the "Inbox + Projects" model from the target-picture workshop (2026-11-02).

Home is an inbox of items across projects (questions from roles, results to approve,
proposals, permissions); projects are the second level and the project page is a hub
(Overview, Work, Knowledge, Settings). Reuses the helpers of agents_gen.py / ia_v2_gen.py.

Run from the repository root: python3 -B docs/design-sketches/ia_v3_gen.py
"""
import agents_gen as g
from agents_gen import (Svg, P, M, CW, tint, tile, button, tag, dot_word, spinner_word,
                        card, filter_chips, text_field, composer, phone, watch)
from ia_v2_gen import chip, monogram, inbox_card, screen_title, PW, PH

g.ICONS.update({
    "briefcase": '<rect x="2" y="7" width="20" height="14" rx="2" ry="2"/>'
                 '<path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
    "settings": '<circle cx="12" cy="12" r="3"/>'
                '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    "external": '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'
                '<polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
    "lightbulb": '<path d="M9 18h6"/><path d="M10 22h4"/>'
                 '<path d="M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14"/>',
})


def tab_bar2(s, x, y, selected, badge=None):
    """Two tabs only: Home (the inbox) and Projects."""
    by = y + PH - P(84)
    s.rect(x + 2, by, PW - 4, P(84) - 2, 0, fill="surface")
    s.line(x + 2, by, x + PW - 2, by)
    tabs = [("inbox", "Home"), ("layers", "Projects")]
    cw = PW / 2
    for i, (ic, lab) in enumerate(tabs):
        cx = x + cw * i + cw / 2
        c = "action" if i == selected else "textFaint"
        s.icon(ic, cx - P(11), by + P(12), P(22), c)
        s.t(cx, by + P(50), lab, "caption", c, "middle")
        if badge and badge[0] == i:
            s.circle(cx + P(14), by + P(13), P(8), fill="attention")
            s.t(cx + P(14), by + P(17), str(badge[1]), "caption", "text", "middle")


def segmented(s, x, y, labels, selected):
    """Segmented control for the project hub tabs."""
    w = CW
    s.rect(x, y, w, P(36), 10, fill="surfaceAlt", stroke="border")
    cw = w / len(labels)
    for i, lab in enumerate(labels):
        if i == selected:
            s.rect(x + i * cw + P(3), y + P(3), cw - P(6), P(30), 8, fill=tint("action", "fill", "surfaceAlt"))
        s.t(x + i * cw + cw / 2, y + P(23), lab, "bodySmall", "actionLabel" if i == selected else "textMuted", "middle")


def project_header(s, x, y, name, meta, tab):
    g.nav_back(s, x + M, y + P(74), "Projects")
    tile(s, x + PW - M - P(32), y + P(58), "settings", over="background")
    monogram(s, x + M, y + P(92), name[0].upper(), size=40, over="background")
    s.t(x + M + P(52), y + P(112), name, "display", size=P(24))
    s.t(x + M + P(52), y + P(130), meta, "subtitle")
    segmented(s, x + M, y + P(150), ["Overview", "Work", "Knowledge"], tab)
    return y + P(204)


def list_rows(s, x, y, rows, rh=P(54)):
    """Rows of (icon, title, subtitle) inside one card; returns y after the card."""
    card(s, x, y, CW, rh * len(rows))
    for i, (ic, t, sub) in enumerate(rows):
        yy = y + i * rh
        if i:
            s.line(x + P(16), yy, x + CW - P(16), yy)
        s.icon(ic, x + P(16), yy + P(17), P(16), "textMuted")
        s.t(x + P(44), yy + P(24), t, "bodySmall", "text")
        s.t(x + P(44), yy + P(42), sub, "footnote")
    return y + rh * len(rows)


# ---------- sheet 1: Home (inbox) + Projects ----------

def home(s, x, y):
    phone(s, x, y, "Home · Inbox", "Einträge über alle Projekte, Eingabe oben")
    screen_title(s, x, y, "Home", "search")
    composer(s, x + M, y + P(112), CW, "Tell Verity… idea, mail, appointment")
    s.t(x + M, y + P(186), "5 for you · newest first", "subtitle")
    cy = y + P(198)
    cy = inbox_card(s, x + M, cy, "W", ("RESULT", "success"), "Landing page rebuilt", "website · Lead · 20 min",
                    ["Hero, pricing and contact form are live", "on the preview. Quality verified."], ["Approve", "Changes", "Preview"])
    cy = inbox_card(s, x + M, cy, "shield", ("QUESTION", "attention"), "Validation library?", "website · Quality · 2 min",
                    ["Zod or Valibot for the contact form."], ["Zod", "Valibot", "Own answer"])
    cy = inbox_card(s, x + M, cy, "verity", ("PROPOSAL", "neutral"), "Follow-up for Anna", "Verity · after Weekly sync",
                    ["Send a summary and the pricing draft."], ["Draft mail", "Dismiss"])
    s.t(x + M + CW / 2, cy + P(20), "1 permission · 1 proposal below", "footnote", "textFaint", "middle")
    tab_bar2(s, x, y, 0, badge=(0, 4))


def projects(s, x, y):
    phone(s, x, y, "Projects", "Projekte mit Gesundheit und offenen Einträgen")
    screen_title(s, x, y, "Projects", "plus")
    L = x + M
    s.t(L, y + P(120), "3 projects", "subtitle")
    py = y + P(132)
    ventures = [("W", "website", "2 repos · site · mail · analytics", "3 vulnerabilities", "attention", "3 for you", "● 2 working"),
                ("V", "org/verity", "1 repo · v4.74.0 · ↗ :3000", "Healthy", "success", "1 for you", "● 1 working"),
                ("D", "docs-site", "1 repo", "Sleeping", "neutral", "", "")]
    for mg, name, meta, health, tone, open_, run in ventures:
        card(s, L, py, CW, P(92))
        monogram(s, L + P(16), py + P(14), mg, size=40)
        s.t(L + P(68), py + P(32), name, "row")
        s.t(L + P(68), py + P(50), meta, "subtitle")
        s.t(L + CW - P(16), py + P(32), health, "subtitle", tone if tone != "neutral" else "textMuted", "end")
        if open_:
            s.t(L + P(68), py + P(72), open_ + " · " + run, "footnote", "text")
        else:
            s.t(L + P(68), py + P(72), "No activity · 2 sessions", "footnote")
        s.icon("chevron-right", L + CW - P(30), py + P(42), P(16), "textFaint")
        py += P(92) + P(8)
    s.t(L, py + P(24), "Shared", "label")
    py += P(34)
    card(s, L, py, CW, P(2 * 60))
    rows = [("globe", "Global knowledge", "Across all projects · 12 insights"),
            ("settings", "Verity Control", "Administration · assistant, QA, backups")]
    for i, (ic, t, sub) in enumerate(rows):
        ry = py + i * P(60)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(14), ic)
        s.t(L + P(60), ry + P(28), t, "row")
        s.t(L + P(60), ry + P(46), sub, "subtitle")
        s.icon("chevron-right", L + CW - P(30), ry + P(22), P(16), "textFaint")
    tab_bar2(s, x, y, 1, badge=(0, 4))


def sheet_home():
    s = Svg(int(2 * PW + 3 * 60), int(PH + 200))
    home(s, 60, 130)
    projects(s, 60 + PW + 60, 130)
    s.save("ia-v3-home.svg")


# ---------- sheet 2: project Overview + Work ----------

def overview(s, x, y):
    phone(s, x, y, "Project · Overview", "Lead, Rollen, offene Einträge, Inhalt")
    L = x + M
    cy = project_header(s, x, y, "website", "2 repos · site · mail", 0)
    s.t(L, cy, "Team", "label")
    cy += P(10)
    card(s, L, cy, CW, P(2 * 76))
    team = [("briefcase", "Lead", "Project lead · plans, delegates", ("1 RESULT", "success"), "Today: 2 results, 1 question for you"),
            ("shield", "Quality", "Role · PRs, CI, Renovate", ("OK", "neutral"), "1 incident fixed and verified")]
    for i, (ic, name, sub, tg, last) in enumerate(team):
        ry = cy + i * P(76)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(14), ic)
        s.t(L + P(60), ry + P(28), name, "row")
        s.t(L + P(60), ry + P(46), sub, "subtitle")
        s.t(L + P(60), ry + P(64), last, "footnote")
        tag(s, L + CW - P(16), ry + P(20), tg[0], tg[1], "end")
    cy += P(2 * 76) + P(24)
    s.t(L, cy, "For you in this project", "label")
    s.t(L + CW, cy, "3", "label", "attention", "end")
    cy += P(10)
    cy = list_rows(s, L, cy, [("check", "Landing page rebuilt", "Result · Lead · 20 min · Approve"),
                               ("message", "Which validation library?", "Question · Quality · 2 min"),
                               ("alert", "3 vulnerabilities", "Health · scan 1 h ago · Repair")])
    cy += P(24)
    s.t(L, cy, "Content", "label")
    cy += P(10)
    cy = list_rows(s, L, cy, [("git-pr", "Repositories", "website-app · website-api · 2 open PRs"),
                               ("globe", "Website", "↗ preview · published 2 d ago"),
                               ("mail", "Mail and calendar", "hello@site.example · 3 unread handled by Verity")])
    tab_bar2(s, x, y, 1)


def work(s, x, y):
    phone(s, x, y, "Project · Work", "Sessions als Diagnose-Ansicht, Herkunft pro Zeile")
    L = x + M
    cy = project_header(s, x, y, "website", "2 repos · site · mail", 1)
    filter_chips(s, L, cy - P(4), ["All", "Running", "Done", "Favorites"], 0)
    cy += P(44)
    s.t(L, cy, "website-app", "label")
    cy += P(10)
    rows = [("★ Contact form", "From Lead · your idea 08:12 · #1987", "attention", "Needs you"),
            ("Fix login", "From Quality · PR #2028 · CI red", "spin", "Working"),
            ("Landing page", "From Lead · PR #2040 · verified", "success", "Done"),
            ("Renovate uuid v14", "From Quality · PR #2031", "success", "Merge ready")]
    card(s, L, cy, CW, P(58 * len(rows)))
    for j, (title, ctx, st, word) in enumerate(rows):
        ry = cy + j * P(58)
        if j:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(24), title, "row")
        s.t(L + P(16), ry + P(43), ctx, "subtitle")
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(24), word)
        else:
            dot_word(s, L + CW - P(16), ry + P(24), word, st, "end")
    cy += P(58 * len(rows)) + P(24)
    s.t(L, cy, "website-api", "label")
    cy += P(10)
    rows = [("Rate limits", "From Lead · PR #88 · 1 h", "spin", "Working"),
            ("Blog layout", "You · 3 h", "neutral", "Idle")]
    card(s, L, cy, CW, P(58 * len(rows)))
    for j, (title, ctx, st, word) in enumerate(rows):
        ry = cy + j * P(58)
        if j:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        s.t(L + P(16), ry + P(24), title, "row")
        s.t(L + P(16), ry + P(43), ctx, "subtitle")
        if st == "spin":
            spinner_word(s, L + CW - P(16), ry + P(24), word)
        else:
            dot_word(s, L + CW - P(16), ry + P(24), word, st, "end")
    tab_bar2(s, x, y, 1)


def sheet_project(name="ia-v3-project.svg"):
    s = Svg(int(2 * PW + 3 * 60), int(PH + 200))
    overview(s, 60, 130)
    work(s, 60 + PW + 60, 130)
    s.save(name)


# ---------- sheet 3: project Knowledge + result approval ----------

def knowledge(s, x, y):
    phone(s, x, y, "Project · Knowledge", "Fragen oben, darunter prüfen und korrigieren")
    L = x + M
    cy = project_header(s, x, y, "website", "2 repos · site · mail", 2)
    composer(s, L, cy - P(4), CW, "Ask about this project…")
    cy += P(60)
    s.t(L, cy, "Needs a look", "label")
    cy += P(10)
    card(s, L, cy, CW, P(60))
    tile(s, L + P(16), cy + P(14), "alert", intent="attention")
    s.t(L + P(60), cy + P(28), "2 conflicts · 1 decision without source", "bodySmall", "text")
    s.t(L + P(60), cy + P(46), "Filed by Lead from Weekly sync 2026-10-30", "footnote")
    s.icon("chevron-right", L + CW - P(30), cy + P(22), P(16), "textFaint")
    cy += P(60) + P(24)
    s.t(L, cy, "Recently changed", "label")
    cy += P(10)
    cy = list_rows(s, L, cy, [("check-square", "Pricing: three tiers, no free plan", "Decision · Lead · from Weekly sync · 2 d"),
                               ("file-text", "Customer interview notes", "Insight · Verity · from meeting Anna · 3 d"),
                               ("mic", "Weekly sync 2026-10-30", "Source · meeting · 2 decisions, 3 to-dos")])
    cy += P(24)
    s.t(L, cy, "Browse", "label")
    cy += P(10)
    card(s, L, cy, CW, P(3 * 54))
    rows = [("check-square", "Decisions", "6 current · 1 superseded"),
            ("file-text", "Insights", "41"),
            ("folder", "Sources", "12 documents · 9 meetings · Matrix")]
    for i, (ic, t, sub) in enumerate(rows):
        yy = cy + i * P(54)
        if i:
            s.line(L + P(16), yy, L + CW - P(16), yy)
        s.icon(ic, L + P(16), yy + P(17), P(16), "textMuted")
        s.t(L + P(44), yy + P(24), t, "bodySmall", "text")
        s.t(L + P(44), yy + P(42), sub, "footnote")
        s.icon("chevron-right", L + CW - P(30), yy + P(19), P(16), "textFaint")
    tab_bar2(s, x, y, 1)


def result(s, x, y):
    phone(s, x, y, "Result · approval", "Was, warum, Belege, Freigabe; kein Transkript")
    L = x + M
    g.nav_back(s, L, y + P(74), "Home")
    tile(s, x + PW - M - P(32), y + P(58), "more", over="background")
    tag(s, L, y + P(96), "RESULT", "success")
    s.t(L, y + P(140), "Landing page rebuilt", "display", size=P(24))
    s.t(L, y + P(162), "website · Lead · 20 min · from your idea 08:12", "subtitle")
    cy = y + P(184)
    card(s, L, cy, CW, P(150))
    s.t(L + P(16), cy + P(26), "What changed", "label")
    s.lines(L + P(16), cy + P(48), ["Hero with the new claim, pricing with three tiers",
                                    "(decision of 2026-10-30), contact form with Zod",
                                    "validation. Old blog teaser removed.", "",
                                    "Why: your idea this morning; pricing follows the", "Weekly sync decision."],
            "bodySmall", "text")
    cy += P(150) + P(24)
    s.t(L, cy, "Evidence", "label")
    cy += P(10)
    cy = list_rows(s, L, cy, [("git-pr", "PR #2040 · website-app", "Checks green · Quality verified · no conflicts"),
                               ("external", "Preview", "Local network · open on iPad for layout"),
                               ("check-square", "Pricing: three tiers, no free plan", "Decision applied · current")])
    cy += P(24)
    s.t(L, cy, "Approving merges PR #2040 and publishes the site.", "footnote")
    button(s, L, y + PH - P(84) - P(120), CW, "Approve and publish")
    button(s, L, y + PH - P(84) - P(64), CW, "Request changes", "secondary")
    tab_bar2(s, x, y, 0, badge=(0, 4))


def sheet_knowledge(name="ia-v3-knowledge-result.svg"):
    s = Svg(int(2 * PW + 3 * 60), int(PH + 200))
    knowledge(s, 60, 130)
    result(s, 60 + PW + 60, 130)
    s.save(name)


# ---------- sheet 4: watch ----------

def watch_item(s, x, y, title, sub, kind, label, msg, actions):
    watch(s, x, y, title, sub)
    W = P(200)
    s.t(x + P(14), y + P(34), kind, "eyebrow", "signature" if kind == "QUESTION" else "success")
    s.t(x + P(14), y + P(58), label, "row", "text")
    s.t(x + P(14), y + P(80), msg, "subtitle")
    by = y + P(96)
    for a in actions:
        button(s, x + P(14), by, W - P(28), a[0], a[1], "small")
        by += P(44)


def sheet_watch(name="ia-v3-watch.svg"):
    s = Svg(int(3 * P(200) + 4 * 60), int(P(244) + 200))
    watch_item(s, 60, 130, "Watch · Frage", "Antwort per Tap oder Stimme",
               "QUESTION", "Contact form", "Zod or Valibot?", [("Zod", "primary"), ("Valibot", "secondary"), ("Voice", "text")])
    watch_item(s, 60 + P(200) + 60, 130, "Watch · Ergebnis", "Freigeben oder Später",
               "RESULT", "Landing page", "website · Quality verified", [("Approve", "primary"), ("Later", "secondary")])
    x = 60 + 2 * (P(200) + 60)
    watch(s, x, 130, "Watch · Idee", "Ziel Verity, Projekt wählt sie")
    s.t(x + P(14), 130 + P(34), "TELL VERITY", "eyebrow")
    g.level_bars(s, x + P(28), 130 + P(100), 24)
    s.t(x + P(100), 130 + P(150), "0:07", "title", "text", "middle")
    button(s, x + P(14), 130 + P(176), P(172), "Send", "primary", "small")
    s.save(name)


if __name__ == "__main__":
    sheet_home()
    sheet_project()
    sheet_knowledge()
    sheet_watch()
