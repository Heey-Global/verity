#!/usr/bin/env python3
"""Rich visual pass of the confirmed "Inbox + Projects" model: graphics carry what was text.

Inside the design system: preview thumbnails on result and project cards (stand-ins for real
screenshots), a flow graphic in the Verity pane (where your idea is right now), progress rings
on role tiles, a single-series 24 h activity sparkline per project, a budget meter, results as
image tiles. New components (ring, sparkline, meter, flow) need a design-system entry (§1 "One
of each") before implementation.

Run from the repository root: python3 -B docs/design-sketches/ia_v3_visual_rich_gen.py
"""
import agents_gen as g
import ia_v3_gen as v3
import ia_v3_visual_gen as vis
from ia_v3_visual_all_gen import visual_style
import viz
from agents_gen import Svg, P, M, CW, C, tint, tile, button, tag, card, phone
from ia_v2_gen import PW, PH, chip, monogram, screen_title

THUMB = {"website": viz.thumb_landing, "org/verity": viz.thumb_code, "docs-site": viz.thumb_docs}


def flow(s, x, y, w, nodes):
    """Where the work is: nodes (icon, label, tone); tone success = done, action = now, None = pending."""
    n = len(nodes)
    step = w / (n - 1)
    cy = y + P(18)
    for i in range(n - 1):
        x1, x2 = x + i * step + P(17), x + (i + 1) * step - P(17)
        tone = nodes[i + 1][2]
        col = C[tone] if tone else C["border"]
        dash = ' stroke-dasharray="4 6"' if tone is None else ""
        s.add(f'<line x1="{x1}" y1="{cy}" x2="{x2}" y2="{cy}" stroke="{col}" stroke-width="{2 * 1.5}" stroke-linecap="round"{dash}/>')
    for i, (ic, label, tone) in enumerate(nodes):
        cx = x + i * step
        if ic == "V":
            s.circle(cx, cy, P(16), fill=tint("text", "neutral"))
            vis.vmark_halo(s, cx, cy, P(11))
        else:
            fill = tint(tone, "fill") if tone else tint("text", "neutral")
            s.circle(cx, cy, P(16), fill=fill, stroke=tint(tone, "border") if tone else "border")
            s.icon(ic, cx - P(8), cy - P(8), P(16), tone or "textFaint")
        if tone == "action":
            s.add(f'<circle cx="{cx}" cy="{cy}" r="{P(17)}" fill="none" stroke="{C["action"]}" stroke-width="3" stroke-opacity="0.6" filter="url(#blur4)"/>')
        s.t(cx, cy + P(34), label, "caption", "textMuted", "middle")


def result_card(s, x, y, title, ctx, thumb, suggest, actions, newest=False, kind=("RESULT", "success")):
    h = P(62) + P(104) + P(26) + P(52)
    if newest:
        vis.glow_rect(s, x, y, CW, h, 16, "signature", 0.14, "blur12")
        s.rect(x, y, CW, h, 16, fill="surface", stroke="signature")
    else:
        card(s, x, y, CW, h)
    tile(s, x + P(16), y + P(14), "briefcase")
    s.t(x + P(60), y + P(30), title, "row")
    s.t(x + P(60), y + P(48), ctx, "subtitle")
    tag(s, x + CW - P(16), y + P(20), kind[0], kind[1], "end")
    thumb(s, x + P(16), y + P(62), CW - P(32), P(104))
    vis.vmark_halo(s, x + P(24), y + P(182), P(7))
    s.t(x + P(36), y + P(187), suggest, "footnote", "textMuted")
    ax = x + P(16)
    for i, a in enumerate(actions):
        ax = chip(s, ax, y + P(196), a, primary=(i == 0))
    return y + h + P(10)


# ---------- Home ----------

def home(s, x, y):
    phone(s, x, y, "Home", "Wo deine Idee gerade ist; Ergebnis als Bild")
    L = x + M
    py, ph = y + P(64), P(272)
    vis.presence_pane(s, L, py, CW, ph)
    vis.vmark_halo(s, L + P(36), py + P(36), P(22))
    s.t(L + P(64), py + P(42), "Verity", "title")
    s.t(L + CW - P(16), py + P(42), "Mon 08:04", "subtitle", "textFaint", "end")
    s.t(L + P(16), py + P(86), "Good morning.", "display", size=P(26))
    s.t(L + P(16), py + P(112), "2 results · 1 question · 1 proposal", "display", "signature", size=P(16))
    s.t(L + P(16), py + P(134), "Your idea from 08:12 · website", "caption", "textFaint")
    flow(s, L + P(30), py + P(140), CW - P(60),
         [("mic", "You", "success"), ("V", "Verity", "success"), ("briefcase", "Lead", "success"),
          ("layers", "3 sessions", "action"), ("shield", "Quality", "action"), ("check", "You", None)])
    fy = py + ph - P(16) - P(44)
    s.rect(L + P(16), fy, CW - P(32) - P(52), P(44), 12, fill="surfaceAlt", stroke="border")
    vis.vmark_halo(s, L + P(16) + P(22), fy + P(22), P(10))
    s.t(L + P(16) + P(44), fy + P(27), "Tell Verity…", "body", "textFaint")
    s.rect(L + CW - P(16) - P(44), fy, P(44), P(44), 12, fill=tint("action", "fill"), stroke=tint("action", "border"))
    s.icon("mic", L + CW - P(16) - P(32), fy + P(12), P(20), "action")
    cy = py + ph + P(28)
    s.t(L, cy, "For you", "label")
    s.t(L + CW, cy, "4", "label", "textMuted", "end")
    cy += P(12)
    cy = result_card(s, L, cy, "Landing page rebuilt", "website · Lead · 20 min", viz.thumb_landing,
                     "Verity: approve; Quality verified, pricing as decided", ["Approve", "Changes", "Open preview"], newest=True)
    h2 = P(118)
    card(s, L, cy, CW, h2)
    tile(s, L + P(16), cy + P(14), "shield")
    s.t(L + P(60), cy + P(30), "Validation library?", "row")
    s.t(L + P(60), cy + P(48), "website · Quality · 2 min", "subtitle")
    tag(s, L + CW - P(16), cy + P(20), "QUESTION", "attention", "end")
    ax = L + P(16)
    for i, a in enumerate(["Zod", "Valibot", "Own answer"]):
        ax = chip(s, ax, cy + P(66), a, primary=(i == 0))
    v3.tab_bar2(s, x, y, 0, badge=(0, 4))


# ---------- Projects ----------

def projects(s, x, y):
    phone(s, x, y, "Projects", "Eigenes Vorschaubild je Projekt, Aktivität 24 h, Rollenringe")
    L = x + M
    screen_title(s, x, y, "Projects", "plus")
    s.t(L, y + P(120), "3 projects", "subtitle")
    py = y + P(132)
    data = [("website", "2 repos · site · mail", [1, 2, 1, 3, 5, 4, 6, 5, 7, 6, 8, 9], "3 vulnerabilities", "attention",
             "3 FOR YOU", [("briefcase", 0.75, "action"), ("shield", 0.66, "action")]),
            ("org/verity", "1 repo · v4.74.0", [3, 2, 4, 3, 2, 5, 4, 3, 2, 3, 4, 3], "Healthy", "success",
             "1 FOR YOU", [("briefcase", 1.0, "success"), ("shield", 1.0, "success")]),
            ("docs-site", "1 repo", [0] * 12, "Sleeping", None, "", [])]
    for name, meta, act, health, tone, open_, roles in data:
        h = P(150)
        card(s, L, py, CW, h)
        THUMB[name](s, L + P(16), py + P(16), P(96), P(64))
        s.t(L + P(124), py + P(32), name, "row")
        s.t(L + P(124), py + P(50), meta, "subtitle")
        if tone:
            vis.glow_dot(s, L + P(128), py + P(68), tone, P(3.5))
            s.t(L + P(140), py + P(72), health, "footnote", "textMuted")
        else:
            s.t(L + P(124), py + P(72), health, "footnote", "textFaint")
        if open_:
            tag(s, L + CW - P(16), py + P(22), open_, "neutral", "end")
        s.line(L + P(16), py + P(92), L + CW - P(16), py + P(92))
        # bottom strip: sparkline left, roles right
        viz.sparkline(s, L + P(16), py + P(102), P(150), P(22), act, "action" if any(act) else "textFaint")
        s.t(L + P(16), py + P(144), "Activity 24 h", "caption", "textFaint")
        rx = L + CW - P(16)
        for ic, frac, col in reversed(roles):
            rx -= P(44)
            tile(s, rx, py + P(98), ic, size=28)
            viz.ring(s, rx + P(14), py + P(112), P(18), frac, col)
        if roles:
            s.t(L + CW - P(16), py + P(144), "Lead · Quality", "caption", "textFaint", "end")
        py += h + P(8)
    s.t(L, py + P(16), "Shared", "label")
    py += P(26)
    card(s, L, py, CW, P(2 * 56))
    for i, (ic, t_) in enumerate([("globe", "Global knowledge"), ("settings", "Verity Control")]):
        ry = py + i * P(56)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(16), ry + P(12), ic)
        s.t(L + P(60), ry + P(34), t_, "row")
        s.icon("chevron-right", L + CW - P(30), ry + P(20), P(16), "textFaint")
    v3.tab_bar2(s, x, y, 1, badge=(0, 4))


# ---------- Project overview ----------

def overview(s, x, y):
    phone(s, x, y, "Project · Overview", "Rollen mit Ring, Budget-Meter, Ergebnisse als Kacheln")
    L = x + M
    cy = v3.project_header(s, x, y, "website", "2 repos · site · mail", 0)
    s.t(L, cy, "Team at work", "label")
    cy += P(12)
    card(s, L, cy, CW, P(2 * 72) + P(44))
    rows = [("briefcase", "Lead", "Pricing page · step 3 of 4", 0.75, "action", "Working"),
            ("shield", "Quality", "PR #2028 · 2 of 3 checks", 0.66, "action", "Working")]
    for i, (ic, name, doing, frac, col, word) in enumerate(rows):
        ry = cy + i * P(72)
        if i:
            s.line(L + P(16), ry, L + CW - P(16), ry)
        tile(s, L + P(20), ry + P(16), ic, size=40)
        viz.ring(s, L + P(40), ry + P(36), P(25), frac, col)
        s.t(L + P(76), ry + P(32), name, "row")
        s.t(L + P(76), ry + P(50), doing, "subtitle")
        g.spinner_word(s, L + CW - P(16), ry + P(32), word)
    by = cy + 2 * P(72)
    s.line(L + P(16), by, L + CW - P(16), by)
    s.t(L + P(16), by + P(20), "Budget today", "caption", "textFaint")
    s.t(L + CW - P(16), by + P(20), "41 % used", "caption", "textMuted", "end")
    viz.meter(s, L + P(16), by + P(28), CW - P(32), 0.41)
    cy += P(2 * 72) + P(44) + P(28)
    s.t(L, cy, "Delivered today", "label")
    cy += P(12)
    tw = (CW - P(8)) / 2
    for i, (title, sub, tone, word, thumb) in enumerate([("Landing page", "awaiting you", "attention", "Approve", viz.thumb_landing),
                                                        ("Fix login", "merged", "success", "Done", viz.thumb_code)]):
        tx = L + i * (tw + P(8))
        card(s, tx, cy, tw, P(150))
        thumb(s, tx + P(12), cy + P(12), tw - P(24), P(70))
        s.t(tx + P(12), cy + P(104), title, "bodySmall", "text")
        vis.glow_dot(s, tx + P(16), cy + P(120), tone, P(3.5))
        s.t(tx + P(28), cy + P(124), f"{word} · {sub}", "footnote", "textMuted")
    cy += P(150) + P(28)
    s.t(L, cy, "Health", "label")
    cy += P(12)
    card(s, L, cy, CW, P(60))
    tile(s, L + P(16), cy + P(14), "alert", intent="attention")
    s.t(L + P(60), cy + P(28), "3 vulnerabilities", "bodySmall", "text")
    s.t(L + P(60), cy + P(46), "Scan 1 h ago · fix proposed", "footnote")
    chip(s, L + CW - P(16) - P(88), cy + P(12), "Repair")
    v3.tab_bar2(s, x, y, 1)


# ---------- Result approval with preview ----------

def result(s, x, y):
    phone(s, x, y, "Result · approval", "Vorschau zuerst, dann was und warum, Belege, Freigabe")
    L = x + M
    g.nav_back(s, L, y + P(74), "Home")
    tile(s, x + PW - M - P(32), y + P(58), "more", over="background")
    tag(s, L, y + P(96), "RESULT", "success")
    s.t(L, y + P(138), "Landing page rebuilt", "display", size=P(24))
    s.t(L, y + P(160), "website · Lead · 20 min · from your idea 08:12", "subtitle")
    viz.thumb_landing(s, L, y + P(176), CW, P(150))
    s.t(L + CW, y + P(344), "Open preview ↗", "bodySmall", "action", "end")
    cy = y + P(360)
    card(s, L, cy, CW, P(118))
    s.t(L + P(16), cy + P(26), "What changed", "label")
    s.lines(L + P(16), cy + P(48), ["Hero with the new claim, three pricing tiers,",
                                    "contact form with Zod validation. Teaser removed.",
                                    "Why: your idea this morning; pricing as decided."], "bodySmall", "text")
    cy += P(118) + P(24)
    s.t(L, cy, "Evidence", "label")
    cy += P(10)
    cy = v3.list_rows(s, L, cy, [("git-pr", "PR #2040 · website-app", "Checks green · Quality verified · no conflicts"),
                                  ("check-square", "Pricing: three tiers, no free plan", "Decision applied · current")])
    s.t(L, cy + P(22), "Approving merges PR #2040 and publishes the site.", "footnote")
    button(s, L, y + PH - P(84) - P(120), CW, "Approve and publish")
    button(s, L, y + PH - P(84) - P(64), CW, "Request changes", "secondary")
    v3.tab_bar2(s, x, y, 0, badge=(0, 4))


@visual_style()
def sheet_rich():
    s = Svg(int(3 * PW + 4 * 60), int(PH + 200))
    s.add(f"<defs>{viz.DEFS}</defs>")
    home(s, 60, 130)
    projects(s, 60 + PW + 60, 130)
    overview(s, 60 + 2 * (PW + 60), 130)
    s.save("ia-v3-visual-rich.svg")


@visual_style()
def sheet_rich2():
    s = Svg(int(3 * PW + 4 * 60), int(PH + 200))
    s.add(f"<defs>{viz.DEFS}</defs>")
    v3.work(s, 60, 130)
    v3.knowledge(s, 60 + PW + 60, 130)
    result(s, 60 + 2 * (PW + 60), 130)
    s.save("ia-v3-visual-rich-2.svg")


if __name__ == "__main__":
    sheet_rich()
    sheet_rich2()
