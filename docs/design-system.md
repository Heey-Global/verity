# Verity Design System

Status: appearance decided, not yet implemented; behavior in effect · Owner of: appearance,
components, screen patterns, status intents, interaction and wording

This document is the single source of truth for how Verity looks and behaves.

- **Part I — Appearance:** color roles, typography, spacing, shape and elevation tokens, the
  shared components with their states, and the screen patterns built from them.
- **Part II — Behavior and wording:** the status intents and their words, the auto-save
  model, navigation, the confirmation policy, the wording glossary and the credential
  patterns.
- **Part III — Implementation:** how the appearance moves into the app.

Every screen in the mobile app — and, where practical, the web surfaces that ship with
Verity — follows what is specified here. Surface specs reference sections of this document
and restate nothing; if one disagrees with it, this document wins.

# Part I — Appearance

## 1. Principles

1. **One visual language.** The app, the public preview PIN page and the website share one
   palette, one typeface and one set of shapes. No screen keeps its own palette.
2. **Dark is the designed theme.** Every decision is made for the dark theme first. The light
   theme is derived from the same roles and must be clean and readable, but receives no
   separate visual polish: no tuned gradients and no glow (see Elevation).
3. **Roles, not values.** Components use named roles (`action`, `surface`, `attention`…),
   never raw hex values or ad-hoc transparencies.
4. **Calm by default.** Little text, quiet actions, color only where it carries meaning.
   Glow is reserved for a few defined uses (see Elevation).
5. **One of each.** Every component exists once, with all its states. A new screen is
   assembled from existing components; a genuinely new component is added here first.

## 2. Color

### Palette and roles

| Role           | Token         | Dark               | Light                 | Use                                                                                    |
| -------------- | ------------- | ------------------ | --------------------- | -------------------------------------------------------------------------------------- |
| Background     | `background`  | `#07080d`          | `#f6f7fa`             | Screen background                                                                      |
| Surface        | `surface`     | `#0c0e17`          | `#ffffff`             | Cards, grouped lists, sheets                                                           |
| Raised surface | `surfaceAlt`  | `#111422`          | `#eef0f5`             | Inputs, secondary buttons, toggle track (off)                                          |
| Border         | `border`      | `#22263a`          | `#dde1ea`             | 1 px outline of cards and fields, dividers                                             |
| Text           | `text`        | `#f5f5f8`          | `#0d0f17`             | Titles and body                                                                        |
| Muted text     | `textMuted`   | `#a5a8b8`          | `#4a4f62`             | Subtitles, values, labels, section headers in lists, icons outside tappable rows       |
| Faint text     | `textFaint`   | `#80849a`          | `#62677c`             | Placeholders, footnotes, chevrons, inactive                                            |
| Action         | `action`      | `#18c8f5`          | `#056485`             | Everything that can be tapped: buttons, links, focus, toggle (on), tappable row icons  |
| Action label   | `actionLabel` | `#6fdcf8`          | `#055a78`             | Label of the tonal primary button                                                      |
| Signature      | `signature`   | `#ff18b7`          | `#b0107d`             | Brand only: the brand eyebrow above a display headline, Premium icon, success moment. **Never an action** |
| Success        | `success`     | `#2ee6a6`          | `#0e6845`             | Connected, active, done                                                                |
| Attention      | `attention`   | `#ff5c8a`          | `#d84f74`             | Errors, rejected states, outline of destructive buttons                                |
| Scrim          | `scrim`       | `rgba(3,4,8,0.72)` | `rgba(10,12,20,0.40)` | The single backdrop behind sheets and dialogs                                          |

### Rules

- **Action is cyan, signature is pink.** Pink never marks something tappable; cyan never
  decorates.
- **Red means a problem, nothing else.** Errors, rejected states and destructive actions use
  `attention` (red). There is no orange/amber, and red is never used for decoration.
- **Transparencies are derived from roles** with a fixed set of strengths:
  - 6 % for neutral tints (icon tiles, pressed rows)
  - 14 % for tonal fills (primary button, tags)
  - 35 % for tonal borders
- **Icons are thin line icons** (Feather, the app's existing set). No emoji, no multicolored
  icons. The icon of a row that can be tapped is `action` on a 14 % `action` tile, so settings
  and navigation lists carry color without decorating; icons that do not act stay `textMuted`.
  The Premium mark is `signature` wherever it appears.

## 3. Typography

Typeface: **Inter** (variable, bundled with the app; already used by the website). Code and
keys use the platform monospace font. All sizes scale with the in-app font-zoom factor.

| Style     | Size | Weight | Tracking | Line height | Color       | Use                                           |
| --------- | ---- | ------ | -------- | ----------- | ----------- | --------------------------------------------- |
| Display   | 28   | 750    | −0.035em | 1.15        | `text`      | Large headline at the top of a content screen |
| Title     | 20   | 700    | −0.02em  | 1.25        | `text`      | Sheet, dialog and section titles              |
| Row       | 16   | 600    | 0        | 1.3         | `text`      | Titles in cards and list rows                 |
| Body      | 15   | 400    | 0        | 1.5         | `text`      | Running text, explanations, chat              |
| BodySmall | 14   | 400    | 0        | 1.43        | `text`      | Dense lists and panels: session rows, tasks   |
| Button    | 15   | 700    | 0        | 1           | per variant | Button and link labels                        |
| Subtitle  | 13   | 400    | 0        | 1.4         | `textMuted` | Second line under titles                      |
| Footnote  | 12   | 400    | 0        | 1.4         | `textFaint` | Versions, timestamps, hints                   |
| Caption   | 10   | 400    | 0        | 1.3         | `textMuted` | Meters, counters and badges in dense bars     |
| Eyebrow   | 11   | 800    | 0.18em   | 1.2         | `signature` | Uppercase brand line above a display headline |
| Label     | 11   | 700    | 0.14em   | 1.2         | `textMuted` | Uppercase section headers in lists, tags      |
| Code      | 14   | 400    | 0        | 1.4         | `text`      | Branches, commands, keys (monospace)          |

- Weights in use: 400, 600, 700, plus 750 for Display and 800 for Eyebrow only.
- **Section headers:** always `Label` style (grey), on every screen: settings, lists and
  content screens alike (`SectionHeader` has no other variant). `Eyebrow` (pink) is never a
  section header; it is only the brand line above a display headline (“Verity” on the web
  connect screen).

## 4. Spacing, shape and elevation

**Spacing scale:** `2 · 4 · 8 · 12 · 16 · 24 · 32 · 48`. No other values.

| Value | Typical use                    |
| ----- | ------------------------------ |
| 2     | Title to subtitle              |
| 4     | Icon to text inside one line   |
| 8     | Between cards of one group     |
| 12    | Padding of small elements      |
| 16    | Card padding, screen margin    |
| 24    | Between groups                 |
| 32    | Between large sections         |
| 48    | Space above a Display headline |

**Radii:**

| Token     | Value | Use                                     |
| --------- | ----- | --------------------------------------- |
| `card`    | 16    | Cards, grouped lists, sheet top corners |
| `control` | 12    | Buttons, fields, icon buttons           |
| `tile`    | 10    | Icon tiles inside rows                  |
| `tag`     | 6     | Status tags                             |
| `round`   | 999   | Toggles, dots                           |

**Elevation:**

| Level    | Look                                                    | Use                                                                                                                                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flat     | 1 px `border`, no shadow                                | Cards and lists — the default                                                                                                                                                                                                                                                                                                            |
| Floating | Soft dark shadow downward (`0 18px 50px` black at 60 %) | Sheets, menus, dialogs                                                                                                                                                                                                                                                                                                                   |
| Glow     | Colored halo                                            | Four uses only: brand moments in `signature` (success check), Verity's presence in a live meeting or on Home in `signature` (§ 5.8), the selected card in `action`, and success and attention status dots in their tone. Buttons never glow. Dark theme only — in light, the selected card keeps its plain border and dots have no halo. |

**Website.** `docs/website/site/index.html` uses the same roles, Inter, the
`control` radius for buttons and the tonal primary button. It has two brand moments
the app does not: the hero headline's second phrase runs from `signature` through a
violet midpoint to `action` as a text gradient, and a faint `signature` halo sits
behind the hero. Neither appears anywhere else on the page, and neither marks
something clickable. Product images on the page are rendered from the app itself
(`npm run render:app-screens`, see `docs/mobile-demo.md`), never mocked up.

## 5. Components

Each component is implemented once in a shared module and covers every state listed.
Disabled is always 40 % opacity; pressed is always a slight darkening.

### 5.1 Button

| Variant     | Look                                                          | Use                                                |
| ----------- | ------------------------------------------------------------- | -------------------------------------------------- |
| Primary     | Tonal: `action` at 14 % fill, 35 % border, `actionLabel` text | The single main action of a screen                 |
| Secondary   | `surfaceAlt` fill, `border` outline, `text` label             | Further actions, Cancel                            |
| Answer      | `surfaceAlt` fill, `action` outline (35 %), `action` label    | A list row's in-place answers (§ 5.2 Row)          |
| Text        | No container, `action` label                                  | Quiet actions inside cards ("Replace")             |
| Destructive | No fill, `attention` outline and label                        | Remove, delete — always preceded by a confirmation |

- Sizes: **large 48** (full width, pinned at the bottom of a flow), **compact 36** (inside
  cards and rows, as wide as its label), **small 32** (a row's answers, 13 semibold),
  **icon 40** (square, one symbol).
- States: default, pressed, disabled, loading. Loading keeps the label, adds a spinner in
  front and keeps the width; the button is locked while loading.
- At most one primary button per screen. Labels are verbs ("Activate", "Copy", "Remove key"),
  never "OK" or "Yes".

### 5.2 Card and list row

- **Grouped list:** several rows of the same kind share one surface with 1 px dividers
  (settings navigation, diagnostics).
- **Card:** a single item with its own state or control stands alone (subscription,
  each feature switch). Cards of one group are 8 apart.
- **Sectioned card:** a stacked card about one thing whose head (`CardHead`: title,
  subtitle, status) is followed by blocks that belong to it — a server and its pending
  update. `divided` separates the sections with the same 1 px divider as a grouped list,
  so a block can never be mistaken for a separate item. A card the operator may set
  aside passes `onDismiss`: the head then ends in an X `IconButton` (label "Dismiss")
  after the status, the only icon there, so dismissing never looks like an answer.
- **Hero head:** a sectioned card that is the whole page's subject may open with
  `CardHero` instead of `CardHead`: a 64 px round badge with a 28 px icon, the subject's
  state of being in one word in `Title`, one sentence in `BodySmall` and its `StatusTag`,
  all centered. The badge is `success` on its 6 % tint while that word holds and
  `textMuted` when it does not, so the badge never claims more than the status or a warning listed below it. A page
  has at most one. The Sandbox page uses it: a lock, "Protected", and the running state,
  followed by one row per problem, a pending update and the sandbox's actions as
  equal-width buttons. A problem is one row that opens a sheet with its figures; the
  server's message sits there under a "Technical details" disclosure, never on the page.
  One problem replaces the hero: when the server's firewall kept the sandbox from
  starting, the card says so, its one row leads to the firewall's settings and its one
  action tries again, because nothing on this page can repair it.
- **Row anatomy** (minimum height 52):
  - **Leading (optional):** icon tile 32 (radius 10, icon 16) or a status dot. In a row that can be
    tapped the tile is a 14 % `action` fill with the icon in `action`; otherwise a 6 % neutral
    tint with the icon in `textMuted`. The Premium row uses `signature` instead of `action`. A status-bearing icon may use
    `leading.intent`: `needsSetup` uses attention and `ready` uses success, both with
    the shared fill tint. Vulnerability finding rows use this to retain their severity
    while still allowing navigation. `transient` uses the `action` tile for something in
    motion, and `quiet` keeps the neutral tile in a row that can be tapped when the icon
    states a fact rather than an action.
  - **Tile marks (optional):** a 12 px filled disc (`TileMark`) on the tile's right corners,
    with a 1.5 px ring in `surface` and its glyph cut out in `background`. The top corner
    carries the subject's own state, the bottom corner a verdict; both corners use the same
    mark, so a tile with two reads as one pair. Session rows in a project's Work list put the
    agent's state on top (pulsing `signature` while working, `action` for a new answer,
    `attention` with "?" while it waits) and an open pull request's checks below. In
    "Needs you" every entry keeps that tile — a row as well as a permission card, whose
    `CardHead` takes the same leading and indents its content to the title — and the top
    corner takes the tone of the entry's tag unless the agent asks ("?"). A loose status
    dot is never used there.
  - **Center:** title in `Row`, at most one subtitle in `Subtitle`. Never more than two lines.
  - **Trailing:** exactly one of value (muted), status, toggle or compact button. A trailing
    value is short ("On", "2"); a long one such as an address goes in the subtitle, so the
    title never wraps to make room. The trailing side takes at most 45 % of the row; a
    status longer than that truncates, so the title is never squeezed. The chevron `›`
    appears only when the row navigates. An inbox row ("Needs you") puts its status tag
    at the start of the subtitle line instead (`tag`), so the title keeps the full width
    beside the chevron. A subtitle that does not fit beside the tag continues on the next
    line at the full width rather than wrapping into a narrow column next to it.
  - **Action (optional):** a row that opens its subject may still offer one icon button at
    its end (`action`), drawn beside the pressable area rather than inside it, so
    VoiceOver reaches both. It takes the place of the trailing element. The hand-over to
    Verity on a task or issue row is the one use today.
  - **Answers (optional):** a row that waits on a decision the operator can make in place
    (a question's options, a repair) shows those answers as small answer buttons (an
    `action` outline and label without the primary's tonal fill, so they read as
    tappable) in a strip under it, aligned with the title. None is primary: a list holds many such rows,
    and a primary in each would leave the screen without a single main action. Sending one
    answer locks only that row's answers; the other rows stay answerable. Up to three answers
    of at most 24 characters show as buttons; otherwise the strip holds one "N answers"
    button that opens a sheet listing every answer in full under the question, since a
    sentence cut or wrapped into a pill is nothing to decide from. A row's answers move
    together, never half in place and half in the sheet. The strip sits outside the
    row's pressable area, so VoiceOver reaches each button; the row itself still opens
    its subject. Rows without such a decision never carry one.
- States: default, pressed (slightly darker surface), disabled (40 %), settled (60 %),
  selected (`action` border with glow). Settled marks a row whose subject is finished and
  only kept around — a session whose pull request merged — so it recedes while staying
  fully usable.
- A row that opens something may keep its secondary actions (rename, favorite, delete)
  behind a long press (`onLongPress`), never behind a second button in the row. The
  `accessibilityHint` names them, since a long press is invisible.
- **Swipe actions** (`SwipeableSessionRow`): rows of things the operator keeps — sessions,
  tasks — swipe like an iOS list. Left reveals Edit and Delete; right reveals the leading
  action, which is the favorite star on a session and Done (or Reopen) on a task. A long
  swipe fires the outermost action; a browser's right-click opens the same actions as a
  menu. With a screen reader on, a task row shows its actions as answers under it, since
  a swipe is out of reach.

### 5.2a Log list

For chronological records that are read as a stream (the Logs screen), not as
settings. A grouped list would turn every record into a card row with a bold
title; a log list keeps them dense and scannable.

- **Surface:** no card. Rows sit directly on `background`, edge to edge within the
  screen, separated by 1 px `border` dividers (also above the first row). No radius.
- **Day groups:** `Label` section headers ("Today", "Yesterday", a date) above each run of
  rows; records without a timestamp go into a final "Time not recorded" group.
- **Row anatomy** (minimum height 52, padding 8 vertical, 16 leading, 12 trailing):
  - **Meta line** in `Footnote`: time in the monospace font, then source, then the
    severity word. Errors, failures and exit codes use `attention`; every other
    severity stays `textMuted` (there is no amber). Severity is always a word, never color
    alone. An optional neutral tag (`Label` on a 6 % tint, radius `tag`) marks extra
    content such as captured build output.
  - **Message** in `BodySmall`, `text`, wrapping freely — the message is the content.
  - **Context (optional)** in `Subtitle`, e.g. the project.
  - **Trailing:** the chevron `›` when tapping opens details; nothing else.
- **States:** default, pressed (6 % neutral tint).
- **Source problems** do not sit in the list: a `HintBox` above it names the
  unavailable source with a "Details" action; with every source available there is
  no status text, only a header icon button for source details.

### 5.3 Text field

- Label above the field in `Subtitle` style (13, muted).
- Field: height 48, radius 12, `surfaceAlt` fill, 1 px `border`, value in `Body`.
- Focus: `action` border plus a 3 px `action` ring at 20 %.
- Help: an optional sentence below the field in `Footnote` style (muted) saying what the field
  is for ("Shown in the model picker, so you can tell providers apart"). Screen readers hear it
  as the field's hint; an error replaces it.
- Error: subtle `attention` border and a **hint box** below the field — red tint, a short
  bold title ("Key not recognized") and one explanatory sentence. The entered text stays in the
  field so it can be corrected, but nothing is saved until it is valid (see
  [§ 9](#errors-and-validation)). No dialog.
- Variants:
  - **Single line**
  - **Secret:** masked, with a reveal control, never offered to the password manager
  - **Multiline:** grows up to six lines
  - **In place** (`InlineEdit`): text that is edited where it stands, such as the project's
    name and description. At rest it reads as the surrounding text; a tap turns it into a slim
    field in the same typography — no box, an `action` underline and a small check beside it.
    Leaving the field, Return and the check save; Escape restores the old text. A failed save
    keeps the typed text, turns the underline `attention` and names the reason in one line
    below. Someone who may not change the text sees it plain.

### 5.4 Status

- **Tag** — the state of a single element: uppercase `Label` text on a 14 % tint of its
  tone, radius 6. Tones: action (`action`) for normal review requests, success (`success`), attention (`attention`) and neutral
  (`textMuted` label on a 6 % `text` tint). Examples: `ACTIVE`, `SOON`, `UPDATE`.
  A tag beside a row whose icon and subtitle already carry the tone (e.g. `2 NEED YOU` on
  the Repositories row) is drawn neutral; its spoken label keeps the intent.
- **Dot and word** — rows in pure status lists: an 8 px dot in its tone (`textFaint` when
  neutral) followed by a muted word. Example: `● Connected`.
- **Home tab count** — how many items wait for the person: the number in `Label` on
  a 14 % `attention` tint. Its spoken label names what is counted.
- Bordered pills are retired. A state is never shown by color alone — a word is always
  present.
- **Project cards** follow the session rows (§ 5.2): the initial's tile is the project
  itself and its top corner is the agents. The tile has three states only — `action`
  tint while the project runs, the neutral tile with a `textFaint` initial while it does
  not (paused, asleep, starting) and `attention` tint on an error. Work Verity does on a
  running sandbox in the background (an update, a rebuild) leaves the tile alone. The
  corner carries the most urgent mark of the project's sessions with the rows' priority
  and drawing: `attention` "?" while something waits for the person, the pulsing
  `signature` mark while a session works, `action` when an idle session has something
  unread. Everything else is said in the subtitle: "N waiting for you" first in
  `attention`, then what runs and what is new, then a short state note ("Starting…",
  "asleep", "Runs as root", "Needs repair · Container stopped"; `attention` when there
  is something to do). Nothing sits before the chevron — no count, no tag.
- Mapping from the status intents in [§ 8](#8-status-intents):

  | Intent       | Tag                                                      | Dot and word         |
  | ------------ | -------------------------------------------------------- | -------------------- |
  | `action`     | action tone                                              | static action dot    |
  | `ready`      | success tone                                             | success dot          |
  | `needsSetup` | attention tone                                           | attention dot        |
  | `optional`   | muted word; neutral tag only for `Soon` on feature cards | faint dot            |
  | `transient`  | spinner + muted word                                     | spinner + muted word |
  | `unknown`    | neutral tag                                              | faint dot            |

### 5.5 Toggle

- Filled track: off = `textFaint` track, white knob; on = `action` track, white knob. Both
  tracks reach at least 3 : 1 against `surface`. The white knob has a 1 px `background`
  outline, keeping its position distinguishable against either track at at least 3 : 1.
- States: on, off, disabled, switching (spinner in the knob until the server confirms).
- The whole row is tappable, not just the toggle. Switching something off that has
  consequences (e.g. revoking public links) asks first.

### 5.5a Filter chips

- A single-choice row above a list (`FilterChips`). The selected chip takes the tonal
  `action` fill of the primary button; the others are bordered and muted.
- A chip may show a symbol instead of a word when the symbol is unmistakable, such as the
  favorites star. Its label is still required and becomes the spoken name.
- An action next to the chips (starting something new) is an icon button, not a labelled
  button, so the row fits a phone without scrolling.

### 5.5b Usage ring

- One quota window as a small ring (`UsageRing`): the arc is the share used, filling
  clockwise from 12 o'clock, a short line across the ring in `textMuted` marks how much
  of the window has passed (where usage would sit now at an even pace), and the window's
  name (`5h`, `W`) sits inside in `Caption`.
- The arc is the reading, so it is the brightest mark: `text` while there is room and
  `attention` once the window is spent. Both ends are round and inset by half a stroke,
  so the arc starts exactly at 12 o'clock and ends exactly at the used share; a full ring
  and a sliver shorter than the stroke have straight ends instead. The pace
  line cuts a gap in `surface` through the arc so it stays readable on top of it. A spent
  window has no pace left to keep and draws no line.
- A meter is a state, never an action or brand moment. The reset time stands beside the
  ring. A figure appears only from 90 % (`93%`) or as `Limit` in `attention`; below that
  the ring and pace line carry the reading.
- A window a provider does not report is left out, not drawn empty. Provider marks are
  monochrome in `text`.
- The ring is decoration for the text beside it; the group around it carries the spoken
  label with figure, reset and pace for every window.

### 5.5c Resource meter

- One measured resource of a machine (`ResourceMeter`): a `textMuted` icon and a
  `BodySmall` label naming the resource and its size (`RAM · 5.0 / 15.5 GB`), the current
  share right-aligned in `Row` with tabular figures (`46%`).
- Under it, something that moves from minute to minute (CPU, memory) shows its recent
  readings as a strip of thin bars, oldest left; something that grows over days (a disk)
  shows one rounded fill bar on a `neutral` tint of `text`.
- A meter is a state, never an action: earlier bars are `textMuted`, the current bar and
  the fill `text`, and any reading from 90 % `attention` — the figure too. Every slot is a
  full-height column in a `neutral` tint of `text`, so the strip shows its 0–100 % scale
  and its full width from the first reading.
- Collapsed, a set of meters is one row naming the machine, with one `ResourceFigure` per
  resource (icon and share in `BodySmall`) and a chevron; tapping it opens the meters
  below the row, and the history keeps being collected while it is closed.

### 5.5d Phase bar

- Where something stands among a short, fixed run of phases (`PhaseBar`), such as a QA
  case going from `Failed` through `Repairing` and `Checking` to `Green`: one thin
  segment per phase across the full width, its name in `Footnote` below.
- Phases passed are `textMuted`, the current one `action` with its name in `text`, and
  phases ahead a `border` line with `faint` names. It is a state, never an action, and is
  announced as "Phase 2 of 4: Repairing".
- In a list it sits in the row's `answers` slot, under title and subtitle; keep the
  phase names to one short word each so four fit beside each other on a phone.

### 5.5e Metric tile and week line

- One measured number of a week (`MetricTile`), such as QA's CI duration: its name in
  `Label`, the value in `Display`, what it stands on in `Footnote` (`Median of 48 PR
  revisions`), the change against last week as a `StatusDot` and the recent weeks as a
  `WeekLine`. Tiles sit side by side in `MetricTiles` and wrap at 150 points each, so a
  phone shows two to a row. A tile that opens the number's own page is one button announcing name,
  value, basis and change; pressed, it takes the 6 % neutral tint.
- The change is `ready` when it is an improvement, `needsSetup` when it is not, and
  `unknown` when it carries no verdict (`First week`, `Too few runs`, `No change`). A
  number with nothing to measure shows `–` and says why in its basis, never a zero. A
  rare number, such as a release, shows its last value with its week in the basis
  (`Last release · week of Nov 23`) and no change line.
- A `WeekLine` draws weekly values oldest first as an `action` line over a faint
  `action` wash, scaled between its lowest and highest week; the current week is a
  `text` dot at its end. A week without data breaks the line; a week alone between such
  gaps is an `action` dot. On a number's own page it
  is the full chart: `border` guide lines with their values in `Footnote`, a dot per
  week, and the first and last week named below.
- `ShareBar` shows a share of a whole as one thin `textMuted` fill on a `neutral` tint of
  `text`, in a row's `answers` slot.

### 5.6 Sheet

- One bottom-sheet component for every overlay that slides up.
- Single `scrim`, grab handle, top corners 16, `Floating` elevation.
- Header: `Title` on the left, close control on the right. Confirmations ([§ 5.7](#57-confirmation))
  omit the close control; Cancel and dismissal cover it.
- Content uses the same components as screens. At most one primary button, full width, at
  the bottom. Dismissal by dragging down, tapping the scrim or the close control.

### 5.7 Confirmation

Confirmations use a compact Verity sheet instead of the platform alert:

- The question is the title ("Turn off Online sharing?"), followed by one sentence about the
  consequence.
- Two buttons: Cancel (secondary) and the action as a verb (destructive variant when
  destructive).
- Dragging down, tapping the scrim or going back always cancels; nothing is ever executed by
  dismissal.
- VoiceOver announces the question on open and keeps focus inside the sheet until it closes.
- While the action runs, its button shows a spinner and is locked.
- Only for decisions. Information without a decision belongs in the screen as a row or hint
  box.

### 5.8 Verity presence

Verity has its own visual presence in the wide (iPad) meeting layout and on Home.
It identifies Verity as the source of a contribution or briefing, rather than styling
every item in a list as an assistant message. Home reuses the visual vocabulary of
Meeting and Premium; it does not introduce a separate palette or set of effects.

#### Meeting pane

- **Pane:** a `surface` panel with a 2 px edge running from `signature` to `action` and a
  `signature` glow. It is the one surface on the screen with a gradient; everything around
  it stays flat, and the edge never marks something tappable.
- **Header:** the Verity V mark on a `signature` halo, followed by `Verity` in `Title`. No
  status line: what Verity is doing is shown on its cards.
- **Cards:** the meeting card (`components/meeting/MeetingUI.tsx`). The title says what the
  card is about, followed by who it responds to and the time of day, then a close control.
  A card still in progress shows a spinner with what Verity is doing and pulsing placeholder
  lines (still when Reduce Motion is on). The newest answer has a `signature` border. A
  source is one `action` link; actions are text buttons.
- **Ask field:** a text field with the V mark, the model meeting answers use as a muted
  chip, and a tonal send button. The model picked here applies to that meeting only.
- People and notes beside the pane use no `signature`, so pink stays Verity's.

#### Home presence

- **Entry:** Home has no Verity header and no field of its own. The floating V is the
  one way to Verity on every layout, so Home starts with the work sections. A quiet
  "Shared knowledge" row ends the list: the reference pages every project reads,
  opened directly. Personal Instructions and Memory are settings and stay there.
- **Briefing pane:** when a briefing needs its own panel, reuse the meeting pane's
  `surface`, 2 px `signature`-to-`action` edge and `signature` glow. At most one such
  surface appears on Home. A compact header does not require a surrounding pane.
  In light theme use a plain border and no glow or gradient.
- **Capture:** her panel uses `Composer` (`components/composer/Composer.tsx`), the
  same component as the session chat: full-width text above a row with the plus
  button on the left and circular microphone and send controls on the right, with
  picked attachments previewed above the text. Idle controls use `surface` with a
  border and muted icons; enabled send uses `action` with an `onAction` arrow. While
  dictating, the microphone shows a check to finish dictation and keep the text, as
  in a session. Her panel leaves out the engine chip, Stop and the activity line;
  Verity chooses her engine herself. Listening is said once, in the field.
- **Mark:** `VerityMark` is her V on its `signature` halo — with glow where she appears
  as herself, flat on the floating V, in her panel's header and before her
  answers there.
- **Floating V:** a whole circle on `surface`, a little in from the screen edge, never
  half outside it. It stays on Home too, where it is the only way to her.
- **Hand-over:** her flat V in the square icon button (40, `control` corners, the default
  border) at the end of a task or issue row hands the item to her; a tap starts the work
  at once, with no confirmation. This and the floating V are the only places her
  `signature` mark is tappable. Its label names the action and the item ("Let Verity
  start: …"). Once a session has the item, the button gives way: the row's tile carries
  the session's state mark and the row opens the session.
- **Attribution:** a small V mark may identify Verity's recommendation inside an inbox
  item. Keep the originating project and role visible. Meeting-specific newest-answer
  borders do not automatically apply to inbox cards.
- **Restraint:** surrounding inbox items stay flat. Reuse these elements where they
  communicate identity, hierarchy or interaction, not as a checklist of effects.
  Premium branding does not imply that the Home assistant is a paid feature.
  Buttons never glow; existing typography, motion and accessibility rules still apply.

### 5.9 System notice

A line Verity writes into a session chat itself, rather than the agent or the
operator: preparation, interruptions, failures and bookkeeping. Every such line
uses one component, `SystemNotice` (`components/ui/SystemNotice.tsx`); a chat
row never styles its own.

- **Indicator:** the § 5.4 mark for its intent in a 20 px leading slot —
  `transient` a spinner (in progress), `needsSetup` the attention dot (failed or
  needs the operator), `unknown` the faint dot (neutral bookkeeping).
- **Headline:** what happened, in `Subtitle` size and `text` color; semibold when
  an explanation or actions follow, regular for a one-line note. It is always
  present, so the state never depends on color.
- **Explanation:** optional `Subtitle` in `textMuted`, indented under the
  headline. It says what it means for the operator — for example that a message
  was not sent — never a raw error.
- **Actions:** compact buttons under the explanation. A failure the operator can
  recover from offers `Try again` (secondary, `rotate-cw`); sign-in uses the
  primary button. Technical output stays behind a `Details` text button, shown in
  a `CodeBlock` on `surface`.
- **Link:** a notice that opens something (`Agent planned 3 steps · Tasks ›`) is
  pressable as a whole and ends with its target word.
- **Message status:** a message's own `Sending…` or `Not sent` uses the same
  indicator and `Subtitle` word under the bubble.
- No bubble, card or `signature`: a system notice is not Verity speaking.

### 5.10 Connection status

Whether the server can be reached is said once for the whole app, by
`ConnectionStatusBar` (`components/ConnectionStatusBar.tsx`) under the header of
every screen. Screens do not repeat a server update or a lost route as their own
error; they hide such errors while the bar shows them and reload by themselves
when the server answers again.

- **Frame:** the session bar (`SessionBar`): `surfaceAlt` with the default
  border, inset from the screen edge. No tinted band and no colored border; color
  is only on the status mark.
- **Server is updating** (`transient`): a muted spinner in place of the dot,
  `Reconnecting automatically · 1:24`. Nothing to tap but the bar itself.
- **Can't reach your server** (`needsSetup`): the attention dot, `Retrying in
  8 s`, and a compact secondary `Try now` (`rotate-cw`).
- **Connected** (`ready`): the success dot for a moment after either state ends,
  then the bar disappears.
- **Details:** tapping the bar while the server is away opens a sheet named
  `Connection`: the server and when it was last reached, each failed route in
  words with a status dot, the next attempt, and the raw output last inside a
  `Disclosure` (`Technical details`) with `Copy`. The sheet's single primary
  button is `Try now`. Raw transport output never appears outside it.

### 5.11 Approval card

Every request a person decides — a tool approval, a secret, network access, a
plan, a QA mandate, a project request — is drawn by `ApprovalCard`
(`components/ui/ApprovalCard.tsx`). A card does not draw its own head or button
row; `__tests__/approval-card-guard.test.ts` enforces this for every component
named `…ApprovalCard`, `…ApprovalPrompt`, `PinnedPlan` or `…InquiryCards`.

- **Head:** `CardHead` with the subject's icon (`approvalLeading(tool)`, the
  neutral `tool` icon for anything unknown) and the request's state as the
  tile's bottom mark — `?` while it waits, a check once allowed, an `x` once
  denied, the same marks as the firewall's (`verdictLeading`). The title is the
  question in plain words, taken from `permissionSummary` so Home and the
  session never word one request differently. One line under it says what or
  where (`Web request · api.example.com`, `Read only · 14 Dec, 22:25–22:33`).
  The status tag sits right: `Approval required`, or `Ready for review` for a
  plan.
- **Content:** what moves where as an `ApprovalFlow`, the request's fields as
  readable fields (labels in words, `Yes`/`No`, local times, numbered lists,
  indented groups, commands in code type), one `ApprovalNote` on what approving
  does or leaves alone, and `Show all details` for every field behind a
  summary. Never JSON, not even as a fallback.
- **Decisions:** one row, right-aligned, the main action last and primary
  (`Allow once`, `Share`, `Implement`); `Deny` first with an `x`. A warning
  that belongs next to its button, or the error of the last decision, goes in
  the footer, which stays outside the scrolling part.
- **Access requests** (secrets, Docker and every other request that lets the
  agent use something) pass `access` instead of their own buttons, and the
  card draws the same three answers everywhere: `Deny` (x) and `Allow once`
  (check, primary) in the first row, `Allow for this session` (check-circle,
  accent outline) alone in the second. Deny answers this request only; Allow
  once covers one use; Allow for this session covers the same access for the
  requesting session until it ends. Standing project rules ("Always allow",
  "30 days") live in the project's settings. The one exception is access that
  only exists project-wide, such as a network target: that card passes
  `access.wider: 'project'`, and the third answer reads `Allow for this project`,
  a permanent rule on the exact target. The history shows `Denied`, `Allowed
  once`, `Allowed this session` or `Allowed for this project` (`ACCESS_OUTCOMES`).
- **Dev-server start cards** use the same bar: Allow once covers starts in the
  next five minutes, Allow for this session covers starts and restarts until
  the session ends or the command changes (with Face ID for at most 12 hours).
  A row on the card says so; the Face ID card adds "Both answers to allow ask
  for Face ID." and, for placeholders, that they stop working after Allow once.
  A Server without `allowOnce` keeps the earlier Cancel and Start buttons.
- **Pinned above the composer:** at most 60 % of the session column (the plan
  card measures the window above the keyboard instead); the content scrolls
  inside, head and decisions stay in view. A tap on the head folds the card to
  head, footer and decisions, with a chevron that shows which way it opens.

## 6. Patterns

### 6.1 Settings screen

System navigation title, then sections: a grey `Label` header followed by a grouped list.
State on the right as a tag (`UPDATE`, `ACTIVE`), plain values muted ("On").

### 6.2 Step flow

For anything that is set up: **explain → enter → success**.

- **Explain:** Display headline (second line may use `signature`), one lead sentence, a few
  cards describing what the step unlocks.
- **Enter:** the field(s) of the step. Errors stay in place as hint boxes.
- **Success:** the brand moment — a pink check tile with glow, short confetti, success
  haptic; then continue.
- The primary action is pinned at the bottom of the screen, always in the same place. On the
  success step it becomes secondary ("Continue").

### 6.3 Status list

For diagnostics and overviews:

- **Order:** state first (what is), then actions (tests), then everything else.
- **State rows:** they use dot and word.
- **Reasons:** they appear only when something deviates ("Switched off in Verity Premium").
- **Refresh:** status loads when the screen opens and after a test; it does not poll.

## 7. Accessibility

- Every text role (`text`, `textMuted`, `textFaint`, `action`, `actionLabel`, `signature`,
  `success`, `attention`) meets at least 4.5 : 1 on `background`, `surface` and `surfaceAlt` in
  both themes; colored text also meets it on its own 14 % tint. This is why the light theme
  uses darker variants.
- Every interactive element is at least 44 × 44 pt (rows 56, buttons 48 or 36 with padded
  hit area).
- Non-text controls and their states (toggle tracks, field borders on focus, selected card
  borders) reach at least 3 : 1 against their background.
- State is always expressed in words as well as color.
- All type scales with the in-app font zoom and the platform text size.
- Focus order follows reading order. Sheets and confirmations trap focus while open.

# Part II — Behavior and wording

## 8. Status intents

Every status shown anywhere in the app is one of **six intents**. The intent decides the
meaning and the words; [§ 5.4 Status](#54-status) decides how each intent is drawn (tag or
dot and word) and in which color.

### The status intents

| Intent       | Meaning                                 | Example labels                                                                      |
| ------------ | --------------------------------------- | ----------------------------------------------------------------------------------- |
| `action`     | Waiting for a normal user action         | Review mockups |
| `ready`      | Works, nothing to do                    | Connected, Configured, Active, Running, Minted, Signing ready, Unlocked, Up to date |
| `needsSetup` | Something required is missing or failed | Needs setup, Update available, Rejected, Error                                      |
| `optional`   | Optional and empty — not a to-do        | Optional, Not configured, Off                                                       |
| `transient`  | In motion                               | Saving…, Checking, Starting, Stopping, Bound, Reprovisioning X/N                    |
| `unknown`    | Done, but its outcome was not seen      | Unknown                                                                             |

### Status rules

- An `optional` state is never counted as a to-do and never uses the `needsSetup`
  appearance.
- The word **`Not configured`** is reserved for `optional`. A _required_ thing that is
  missing says **`Needs setup`** (`needsSetup`), never `Not configured`.
- `transient` covers every in-flight state, including `Bound` (the in-progress Doppler
  step) and `Reprovisioning X/N`. It always shows a spinner next to its word.
- `unknown` is for an action whose result was never recorded, for example a build
  interrupted by a Server restart. It is neither a failure (`needsSetup`) nor an empty
  option (`optional`), and it is never drawn in a problem color.
- Meaning is never conveyed by color alone: every status renders its word.

### Status accessibility

- Every status sets `accessibilityRole` and `accessibilityState`. The accessible label
  reads the **word plus its intent** (e.g. "Connected, ready").
- `transient → settled` transitions are announced through a **live region** so a state
  change is perceivable without sight of the spinner.
- A tappable status has a minimum interactive height of **44 pt**.

## 9. Saving and interaction

Settings auto-save. There is **no Save button and no Reset button anywhere**, and the
`n/6` / `n/8` progress counters are retired.

### When each control saves

| Control type                                        | When it saves                                            | Feedback                                      |
| --------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------- |
| Toggle                                              | immediately on flip                                      | spinner in the knob until the server confirms |
| Text (name, email, paths, command, ports, branch)   | on blur, debounced; **invalid values are not persisted** | per-field `saving… → saved ✓`                 |
| Secret paste (SSH key, Doppler token)               | on blur; write-only, never echoed back                   | per-field `saving… → saved ✓`                 |
| Selection / picker (default model, Doppler binding) | on selection commit                                      | per-field `saving… → saved ✓`                 |

### Aggregate save signal

The aggregate signal is **identical on both surfaces**: a subtle global `Saving…` /
`✓ All changes saved` line, plus a `Last saved HH:MM` footer. This appears on the server
Settings screen **and** on the project settings sub-screen — the sub-screen must not drop
it.

### Errors and validation

- Errors are **per-field and inline**, shown as the hint box from [§ 5.3](#53-text-field) —
  never a toast, never a floating bar.
- **Invalid values are not saved.** The entered text stays visible with the inline hint box
  so it can be corrected; the stored value remains the last valid one. Leaving the screen
  without correcting it discards the invalid text.
- **Sealed secret store:** a `503` from a sealed store on _any_ secret field — the server
  SSH signing key **and** the project Doppler token — shows `Unlock the secret store first`
  under that field and reverts the value. The project Doppler-token field inherits this
  sealed-store gating verbatim.

### Applying config to a running container

Persisting a setting and applying it are two different things:

- **Persisting** a setting is silent.
- **Applying** a persisted setting to a running container is a deliberate, confirmed
  **Reprovision** (see [§ 11 Wording](#11-wording)).
- Both screens surface a **"changes pending since provisioned"** affordance. On the
  project, editing the dev-server command/ports or the Doppler binding on the Configure
  sub-screen raises a **"Config changed — Reprovision to apply"** banner on the overview
  Container card, mirroring the server's non-sticky Reprovision card. A silent edit on one
  screen followed by a manual tap on another, with no banner, is not acceptable.

### Destructive-action confirmation (one policy)

- **Any container recreation is confirmed** with the confirmation sheet from
  [§ 5.7](#57-confirmation): server Reprovision, project Reprovision, and Update sandbox.
- **Purge and Delete** keep their existing, stronger confirmation flows; this sheet does not
  replace them.
- **Token refresh** and **dev-server start / stop / restart** are _not_ destructive and
  need **no** confirmation.

## 10. Navigation model

The two surfaces have **deliberately different shapes**. This asymmetry is a decision, not
an omission, and both specs state it explicitly.

- **Server = one screen.** A single scrolling screen with a tappable **required-setup
  checklist header** whose rows scroll to their card.
- **Project = overview + sub-screen.** An Operate-first **overview** plus a **Project
  settings** sub-screen. The `Project settings ›` row is the deliberate replacement for the
  server's scroll-to deep links.

The **required-setup checklist header is server-only by design.** A project's required
setup is surfaced by its **per-card status** and the **changes-pending banner**, not by a
header count. Both specs state this so the difference reads as intentional.

## 11. Wording

### Glossary

One decision per contested term. These labels are used **verbatim** everywhere.

| Term                        | Meaning                                                                                                                                                                | Use for                                                                                                                       | Do not confuse with                                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Sandbox image**           | The per-project container image _version_ (e.g. `v1.19.7`) and its up-to-date status                                                                                   | Project Container card: `Sandbox v1.19.7 · Up to date`, and the manual **Update sandbox** action                              | Sandbox update stuck (the fault report)                                                                          |
| **Sandbox update stuck**    | Nothing is going to move this sandbox onto the current image on its own — Verity's repair has failed repeatedly, or the reconciler has looked and has no reason to act | The overview icon and the project Container card, **only** when the repair has stalled — never while it is merely in progress | Sandbox image (the artifact); an ordinary pending update, which needs no report because Verity applies it itself |
| **Reprovision**             | Recreate a container to apply changed config/image, losing container state. The one canonical verb for "recreate this container"                                       | Server: reprovision all active containers. Project: reprovision **this** container (replaces the old label "Repair")          | A GitHub-token refresh, a dev-server restart, or an image-version check                                          |
| **Update sandbox**          | A reprovision that specifically pulls a newer sandbox image                                                                                                            | Project Container card, only when a newer image exists                                                                        | Reprovision-to-apply-config (same mechanism, but this action is scoped to image bumps)                           |
| **Refresh token**           | Re-mint the per-project GitHub token; does **not** recreate the container                                                                                              | Project Container card                                                                                                        | Reprovision / Update sandbox (these recreate the container)                                                      |
| **GitHub connection**       | The authorization that grants Verity repository/API access                                                                                                             | Server GitHub group: clone, push, pull-request access                                                                         | Do not expose "GitHub App" in primary UI; it is an implementation detail                                         |
| **Forgejo connection**      | The server address and token that grant Verity repository/API access on a Forgejo server                                                                               | Connections → Code, next to GitHub with equal weight; one Forgejo server                                                      | "Instance", "Gitea" or "token" as the row title                                                                  |
| **Commit author**           | The personal name and GitHub-verified email written to commits                                                                                                         | Server GitHub group and GitHub commits onboarding                                                                             | "Agent Git identity" or GitHub App identity                                                                      |
| **Verified commits**        | SSH signing that lets GitHub verify Verity-created commits                                                                                                             | Server GitHub group and GitHub commits onboarding                                                                             | Repository access or commit author                                                                               |
| **Ready**                   | `ready` terminal state meaning "this works / nothing to do"                                                                                                            | The intent name in the status system; not a user-facing word by itself                                                        | The literal label `Ready`                                                                                        |
| **Connected**               | `ready` label for "external service link established"                                                                                                                  | GitHub, AI backends, Secret store (`Unlocked`), dev-server-reachable                                                          | `Configured`                                                                                                     |
| **Configured**              | `ready` label for "a value is stored here"                                                                                                                             | Signing key stored, Doppler token pasted, default model set                                                                   | `Connected`                                                                                                      |
| **Active**                  | `ready` label for container liveness                                                                                                                                   | The container lifecycle status (`Active / Failed / Absent` → `ready` / `needsSetup` / `optional`)                             | `Running`                                                                                                        |
| **Running**                 | `ready` label for a _process_ being up                                                                                                                                 | The dev-server process status                                                                                                 | `Active` (container)                                                                                             |
| **Needs setup**             | `needsSetup` state for a **required** thing that is missing                                                                                                            | Signing unconfigured, GitHub unconnected, dev-server `Error` / `Unreachable`, sandbox `Update available`                      | `Not configured` (which is optional / muted)                                                                     |
| **Not configured**          | Muted state for an **optional** thing that is empty                                                                                                                    | Doppler when unset, optional dev-server absence                                                                               | `Needs setup` (required → `needsSetup`). Never render this phrase as `needsSetup`                                |
| **Optional**                | `optional` state, excluded from any to-do count                                                                                                                        | Server Doppler; project Monitors; any configured-but-optional item                                                            | A `ready` status                                                                                                 |
| **Account Doppler token**   | The server-level token that lets projects bind Doppler secrets                                                                                                         | Server Group 3 Doppler card                                                                                                   | Doppler binding (the per-project consumer)                                                                       |
| **Doppler binding**         | The per-project mapping (project → config) that consumes the account token                                                                                             | Project Configure sub-screen                                                                                                  | Account Doppler token (its prerequisite)                                                                         |
| **Minted**                  | `ready`: the Doppler binding has a live minted secret                                                                                                                  | Project Doppler binding, `ready` only                                                                                         | `Bound` (the in-progress step)                                                                                   |
| **Bound**                   | The binding exists but is not yet minted — an **in-progress**, not optional, state                                                                                     | Project Doppler binding, rendered as `transient` (spinner + word), **not** muted                                              | `Minted` (done) / `Optional` (muted)                                                                             |
| **Verity Premium**          | The umbrella for every paid Uplink feature                                                                                                                             | Settings row, hero panel, upsell dialogs and badges                                                                           | "Uplink" as a product name in primary UI (it is the transport)                                                   |
| **Uplink subscription key** | The credential that activates Verity Premium on a server                                                                                                               | The one secret field on the Verity Premium screen                                                                             | "Verity subscription key", "Premium key"                                                                         |
| **Online sharing**          | Public preview links that work over the internet                                                                                                                       | Preview sheet, dev-server rows, Verity Premium feature switch, diagnostics                                                    | "Shared online", "Over the internet", "public sharing"                                                           |
| **Remote access**           | The app reaching Core from outside the local network through Uplink                                                                                                    | Verity Premium feature switch, diagnostics, connection test                                                                   | "Remote Control"                                                                                                 |
| **Soon**                    | `optional`: an announced feature that is not available yet                                                                                                             | Verity Premium feature list (Teams)                                                                                           | `Off` (switched off) / `Not included` (not granted)                                                              |
| **Update**                  | Short `needsSetup` tag for `Update available`, used where the row subtitle names the version                                                                           | Settings row "Server update"                                                                                                  | `Update sandbox` (the action)                                                                                    |
| **Off**                     | Muted state for a feature the operator switched off deliberately                                                                                                       | Verity Premium and diagnostics feature rows, rendered as `optional`                                                           | `Needs setup` (a fault) / `Not included` (Uplink does not grant it)                                              |

### Ready-word convention

Use the right `ready` word for the right kind of "done", and ban ad-hoc synonyms:

- **`Connected`** — an external service link is established.
- **`Configured`** — a value is stored here.
- **`Active`** — a _container_ is live. (Use `Active`, not "running containers", when
  counting container liveness.)
- **`Running`** — a _process_ is up.

### Progressive connection setup

Connected-service onboarding reveals technical follow-up only after authorization. GitHub starts
with one **Connect to GitHub** action; commit-author fields and the public Signing Key appear only
after the browser round-trip. Internal credential types, IDs, and private keys are not presented as
setup choices.

### Doppler two-step lifecycle

Doppler has a two-step lifecycle, and the two steps use different intents:

- **`Bound`** — the binding exists but is not yet minted. `transient` (spinner + word).
- **`Minted`** — the binding has a live minted secret. `ready`.

## 12. Credential and sandbox patterns

There is **one** account-to-project credential-derivation pattern, instantiated twice.
Name it **reciprocally** on both screens so the two ends of each link point at each other:

- **GitHub App → per-project token.** Server: the GitHub App connection. Project: the
  per-project GitHub token derived from it (refreshed with **Refresh token**).
- **Account Doppler token → per-project Doppler binding.** Server: "Account Doppler token
  (lets projects bind Doppler secrets)". Project: "Doppler binding (uses the account token
  from server Settings)".

There is no server-side counterpart for the sandbox image, and deliberately so: Verity
updates its own sandboxes — the relay reconciler rebuilds every one of them onto the
current image after each Server restart, which on a released Server is how the fleet
follows the Server's version. So the project Container card reports only the two states
worth a human's attention: "Verity is rebuilding this sandbox" while that runs, and
"stuck" when it will not happen on its own. There is no policy to link to, and no toggle
to offer, because there is no decision left for anyone to make.

The second state is not only the failure case. The reconciler decides from relay topology,
not from image staleness, so the rebuild is a side effect of the restart rather than a
response to a new image. On a released Server the two move together — a new target image
means a new Server version means a restart — but on a deployment tracking a floating tag
the target can move without one, and then nothing recreates anything. The Server reports
that as "stuck" too, because from the operator's side it is the same fact: this sandbox is
on the old image and will stay there.

## 13. How surface specs use this document

- **[`settings-redesign.md`](./settings-redesign.md)** (server) references this document for
  status intents, the auto-save model, the glossary, and the credential-derivation pattern. It
  owns only what is server-specific: the required-setup checklist header, Group 2/4 layout,
  and reprovision-all copy. Its **Sandbox auto-updates** panel is gone — the toggles it
  described were removed once Verity started repairing its own sandboxes. Its residual
  `amber` references are replaced by `Needs setup` (`needsSetup`) per the [status
  rules](#status-rules).
- **[`project-screen-redesign.md`](./project-screen-redesign.md)** (project) references this
  document for the same four things. It owns only what is project-specific: the overview /
  settings-sub-screen split, the Container card with **Sandbox image** / **Update sandbox** /
  **Refresh token**, the `Config changed — Reprovision to apply` banner, and the `DOPPLER`
  section. Its `§6` muted status rows are re-specified here as `optional` (with `Bound` as
  `transient`), and "Repair" is renamed to **Reprovision**.

When a surface changes a status word, a save behavior, or a lifecycle verb, change it
**here first**, then let the surface specs pick it up by reference. The shared vocabulary
can never drift because there is only one copy of it.

# Part III — Implementation

## 14. Implementation

1. **Theme:** move the roles, type scale, spacing, radii and elevation into
   `apps/mobile/theme/tokens.ts` and bundle Inter. Retire the separate `colors.setup.*`
   palette and the meeting override palette (`components/meeting/meetingPalette.ts`).
   Done: the theme has only the roles of § 2. Data-layer tones (badge, tool and event
   tones) are drawn through `toneColor`: `done` is `success`, `active` is `action`,
   `idle` is `textFaint`, and `attention` and `danger` share `attention`.
2. **Components:** implement section 5 as one shared module. It replaces the duplicated
   building blocks in `components/settings/SettingsChrome.tsx`,
   `components/premium/PremiumChrome.tsx` and the local button, pill, chip, input and sheet
   styles across screens. The shared status component (tag and dot, driven by `intent` and
   `label`) replaces `apps/mobile/components/StatusPill.tsx`; surface specs that name
   `StatusPill.tsx` refer to it.
3. **Catalog:** add a developer screen that renders every component in every state. It
   becomes the visual reference for future work, also on the web.
4. **Enforcement:** `apps/mobile/__tests__/design-system-guard.test.ts` scans `app/` and
   `components/` for raw colors (hex, `rgb()`, alpha suffixes glued onto a role), font sizes
   not taken from `theme.typography` and `fontWeight`. Color names outside the roles no
   longer exist in the theme, so TypeScript rejects them. Code written before the design system
   is recorded per file in `design-system-debt.json`. A file above its count fails, and so
   does one below it until its entry is lowered, so the record only shrinks. The
   contributor rule is in `AGENTS.md`.
5. **Migration:** done area by area, starting with Settings. What remains is recorded in
   `design-system-debt.json`.

The visual workbench used to reach these decisions is
[`design-system/index.html`](./design-system/index.html). It shows every component and pattern
rendered with the decided values.

### Meeting result page

The ended meeting uses shared Card, Text, Button, Row and SectionHeader components.
An editable title and a single date/time/duration/people line replace metric tiles.
Summary, decisions, proposed tasks, open questions and answers form the main column;
notes, people, Transcript and Share form the side column at iPad widths (900 points and up).
Phones stack both columns. Continue in chat appears once in the header.

Working results show a progress indicator and “Verity is summarizing…”. Failed results
offer Retry summary while notes and transcript stay available. Task suggestions use
Add task and Not a task; added suggestions display their confirmation state.
