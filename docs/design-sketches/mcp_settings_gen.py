#!/usr/bin/env python3
"""Mockup of the MCP settings after the design-system pass.

Three phone screens built from the same components the app uses
(docs/design-system.md): the MCP connections list (stacked cards with a status
tag and compact actions), the Add MCP connection form (one pinned primary
action, sections instead of nested cards) and the project Tools section
(grouped toggle rows). App copy is English like the app; captions are German.

Run from the repository root: python3 -B docs/design-sketches/mcp_settings_gen.py
"""
from agents_gen import C, ICONS, P, M, Svg, tile, button, tag, phone, nav_back, tint

ICONS["plus"] = '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'

W, H = P(390), P(844)
CW = W - 2 * M
GAP = P(64)


def destructive(s, x, y, w, label):
    s.rect(x, y, w, P(36), 12, fill="surface", stroke=tint("attention", "border", "surface"))
    s.t(x + w / 2, y + P(23), label, "button", "attention", "middle")


def toggle(s, x, y, on, switching=False):
    s.rect(x, y, P(51), P(31), 999, fill="action" if on else "textFaint")
    kx = x + (P(35) if on else P(16))
    s.circle(kx, y + P(15.5), P(13.5), fill="#ffffff", stroke="background")
    if switching:
        s.circle(kx, y + P(15.5), P(6), stroke="textMuted", sw=1.5)
        s.rect(kx, y + P(8), P(7), P(7), 0, fill="#ffffff")


def section(s, x, y, title, desc=()):
    s.t(x, y, title, "label")
    for i, row in enumerate(desc):
        s.t(x, y + P(20) + i * P(18), row, "subtitle")
    return y + P(12) + (P(10) + len(desc) * P(18) if desc else 0)


def header(s, x, y, back, title):
    nav_back(s, x + M, y + P(76), back)
    s.t(x + W / 2, y + P(76), title, "row", "text", "middle", size=P(17))


def field(s, x, y, label, value=None, placeholder="", secret=False):
    s.t(x, y, label, "subtitle")
    s.rect(x, y + P(8), CW, P(48), 12, fill="surfaceAlt", stroke="border")
    if value:
        s.t(x + P(14), y + P(38), value, "body")
    else:
        s.t(x + P(14), y + P(38), placeholder, "body", "textFaint")
    if secret:
        s.t(x + CW - P(14), y + P(38), "Show", "subtitle", "action", "end")
    return y + P(56) + P(28)


def conn_card(s, x, y, name, url, status, actions):
    h = P(128) if actions else P(84)
    s.rect(x, y, CW, h, 16, fill="surface", stroke="border")
    s.t(x + M, y + P(30), name, "row")
    s.t(x + M, y + P(50), url, "subtitle")
    if status:
        tone, word = status
        tag(s, x + CW - M, y + P(16), word, tone, anchor="end")
    bx = x + M
    for variant, label in actions:
        w = len(label) * P(9.4) + P(28)
        if variant == "destructive":
            destructive(s, bx, y + P(72), w, label)
        else:
            button(s, bx, y + P(72), w, label, variant, "compact")
        bx += w + P(12)
    return y + h + P(8)


def screen_list(s, x, y):
    phone(s, x, y, "MCP connections", "Karten mit Status-Tag, kompakte Aktionen")
    header(s, x, y, "Services", "MCP connections")
    cx, cy = x + M, y + P(128)
    cy = section(s, cx, cy, "Connectors",
                 ["Configure remote HTTP MCP servers once, then",
                  "enable them per project. Credentials stay on",
                  "the Verity server."])
    cy += P(8)
    cy = conn_card(s, cx, cy, "github-tools", "https://mcp.github.example/mcp",
                   ("success", "Authorized"),
                   [("secondary", "Reconnect OAuth"), ("destructive", "Remove")])
    cy = conn_card(s, cx, cy, "gmail", "https://gmail.mcp.example/mcp",
                   ("attention", "Not authorized"),
                   [("secondary", "Connect OAuth"), ("destructive", "Remove")])
    cy = conn_card(s, cx, cy, "internal-search", "https://search.example.org/mcp", None,
                   [("destructive", "Remove")])
    cy += P(8)
    s.rect(cx, cy, CW, P(56), 16, fill="surface", stroke="border")
    tile(s, cx + P(12), cy + P(12), "plus")
    s.t(cx + P(56), cy + P(33), "Add connection", "row")
    s.icon("chevron-right", cx + CW - P(30), cy + P(18), P(20), "textFaint")


def screen_new(s, x, y):
    phone(s, x, y, "Add MCP connection", "Abschnitte statt verschachtelter Karten, eine Primäraktion")
    header(s, x, y, "Back", "Add MCP connection")
    cx, cy = x + M, y + P(128)
    cy = section(s, cx, cy, "Server")
    cy = field(s, cx, cy + P(16), "Connection name", "gmail")
    cy = field(s, cx, cy, "Remote HTTPS MCP URL", "https://gmail.mcp.example/mcp")
    cy = section(s, cx, cy + P(8), "Authentication") + P(4)
    s.rect(cx, cy, CW, P(56), 16, fill="surface", stroke="border")
    s.t(cx + M, cy + P(33), "Use OAuth 2.0", "row")
    toggle(s, cx + CW - M - P(51), cy + P(12), True)
    cy += P(64)
    s.rect(cx, cy, CW, P(124), 16, fill="surface", stroke="border")
    s.t(cx + M, cy + P(30), "Provider", "row")
    s.t(cx + M, cy + P(50), "OAuth detected. Verity can register a", "subtitle")
    s.t(cx + M, cy + P(68), "client automatically.", "subtitle")
    button(s, cx + M, cy + P(76), P(220), "Detect OAuth settings", "secondary", "compact")
    cy += P(140)
    cy = field(s, cx, cy + P(12), "OAuth client ID", placeholder="Leave empty for automatic …")
    cy = field(s, cx, cy, "OAuth client secret (optional)", placeholder="", secret=True)
    # pinned footer
    fy = y + H - P(96)
    s.rect(x + P(2), fy, W - P(4), P(60), 0, fill="background")
    s.line(x + P(2), fy, x + W - P(2), fy)
    button(s, cx, fy + P(16), CW, "Add connection", "primary", "large", over="background")
    s.rect(x + W / 2 - P(67), y + H - P(14), P(134), P(5), 3, fill="text")


def screen_new_more(s, x, y):
    phone(s, x, y, "Add MCP connection (gescrollt)", "Callback-URL in Monospace, Fehler als Hint-Box")
    header(s, x, y, "Back", "Add MCP connection")
    cx, cy = x + M, y + P(128)
    cy = section(s, cx, cy, "Callback",
                 ["When using your own OAuth app, register this",
                  "exact callback URL with the provider.",
                  "Automatic registration configures it for you."])
    cy += P(8)
    s.rect(cx, cy, CW, P(112), 16, fill="surface", stroke="border")
    s.add(f'<text x="{cx + M}" y="{cy + P(32)}" font-family="DejaVu Sans Mono" '
          f'font-size="{P(13)}" fill="{C["text"]}">https://verity.example.ts.net/app/</text>')
    s.add(f'<text x="{cx + M}" y="{cy + P(50)}" font-family="DejaVu Sans Mono" '
          f'font-size="{P(13)}" fill="{C["text"]}">mcp/oauth/callback</text>')
    button(s, cx + M, cy + P(62), P(190), "Copy callback URL", "secondary", "compact")
    cy += P(136)
    cy = section(s, cx, cy, "Advanced") + P(4)
    s.rect(cx, cy, CW, P(68), 16, fill="surface", stroke="border")
    s.t(cx + M, cy + P(28), "Advanced OAuth settings", "row")
    s.t(cx + M, cy + P(48), "Enter endpoints and client auth yourself", "subtitle")
    toggle(s, cx + CW - M - P(51), cy + P(18), True)
    cy += P(76)
    s.rect(cx, cy, CW, P(156), 16, fill="surface", stroke="border")
    for i, (label, sel) in enumerate([("Client secret in request body", True),
                                      ("Client secret via HTTP Basic", False),
                                      ("Public client (PKCE only)", False)]):
        ry = cy + i * P(52)
        if i:
            s.line(cx, ry, cx + CW, ry)
        s.t(cx + M, ry + P(32), label, "row")
        if sel:
            s.icon("check", cx + CW - P(36), ry + P(16), P(20), "action")
    cy += P(172)
    # error hint box
    s.rect(cx, cy, CW, P(80), 12, fill=tint("attention", "fill", "background"),
           stroke=tint("attention", "border", "background"))
    s.circle(cx + P(22), cy + P(24), P(8), stroke="attention", sw=1.5)
    s.line(cx + P(22), cy + P(20), cx + P(22), cy + P(25), stroke="attention", sw=1.5)
    s.circle(cx + P(22), cy + P(28.5), P(0.9), fill="attention")
    s.t(cx + P(40), cy + P(29), "OAuth not detected", "row", size=P(15))
    s.t(cx + P(40), cy + P(49), "Check the URL or enter the provider", "subtitle", "text")
    s.t(cx + P(40), cy + P(67), "settings under Advanced.", "subtitle", "text")
    fy = y + H - P(96)
    s.rect(x + P(2), fy, W - P(4), P(60), 0, fill="background")
    s.line(x + P(2), fy, x + W - P(2), fy)
    button(s, cx, fy + P(16), CW, "Add connection", "primary", "large", over="background")
    s.rect(x + W / 2 - P(67), y + H - P(14), P(134), P(5), 3, fill="text")


def screen_project(s, x, y):
    phone(s, x, y, "Projekt › Tools", "Gruppierte Liste mit Schaltern, Spinner im Knopf")
    header(s, x, y, "Project", "Connected services")
    cx, cy = x + M, y + P(128)
    cy = section(s, cx, cy, "Tools",
                 ["Enable only the MCP connections this project",
                  "may use. Authorization stays on the Verity",
                  "server."])
    cy += P(8)
    rows = [("github-tools", "https://mcp.github.example/mcp", True, False),
            ("gmail", "https://gmail.mcp.example/mcp", False, True),
            ("internal-search", "https://search.example.org/mcp", False, False)]
    s.rect(cx, cy, CW, P(68) * len(rows), 16, fill="surface", stroke="border")
    for i, (name, url, on, sw) in enumerate(rows):
        ry = cy + i * P(68)
        if i:
            s.line(cx, ry, cx + CW, ry)
        s.t(cx + M, ry + P(28), name, "row")
        s.t(cx + M, ry + P(48), url, "subtitle")
        toggle(s, cx + CW - M - P(51), ry + P(18), on, sw)
    cy += P(68) * len(rows) + P(16)
    s.t(cx, cy + P(4), "Files", "label")
    s.rect(cx, cy + P(16), CW, P(56), 16, fill="surface", stroke="border")
    tile(s, cx + P(12), cy + P(28), "folder")
    s.t(cx + P(56), cy + P(49), "Google Drive folders", "row")
    s.icon("chevron-right", cx + CW - P(30), cy + P(34), P(20), "textFaint")


def main():
    sw = 4 * W + 5 * GAP
    sh = H + P(150)
    s = Svg(sw, sh)
    top = P(110)
    screen_list(s, GAP, top)
    screen_new(s, 2 * GAP + W, top)
    screen_new_more(s, 3 * GAP + 2 * W, top)
    screen_project(s, 4 * GAP + 3 * W, top)
    s.save("mcp-settings.svg")


if __name__ == "__main__":
    main()
