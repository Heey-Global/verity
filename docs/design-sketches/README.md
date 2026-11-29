# Design sketches

Python generators for the static concept sheets used in design discussions:
home screen information architecture, the assistant and Quality roles, MCP
settings, QA placement and live meeting intake. They draw SVG sheets against
the roles, type ramp and spacing of [the design system](../design-system.md).
The data on them is illustrative, and DejaVu Sans stands in for Inter.

These are direction studies, not the app. Interactive, token-exact mockups of
real screens live in `apps/mobile/mockups` and render with
`npm run render:mockups`.

## Running a generator

Run a generator from the directory the sheets should go to. It writes its SVG
files into the current directory:

```sh
cd <target directory>
python3 -B <repository>/docs/design-sketches/mcp_settings_gen.py
NODE_PATH=<repository>/node_modules node <repository>/docs/design-sketches/render.cjs mcp-settings.svg
```

`-B` keeps Python from writing a `__pycache__` directory beside the
generators. `render.cjs` converts SVG to PNG with `sharp`, which the server
package already depends on; ImageMagick's built-in SVG renderer drops the
gradients, blur and opacity the sheets use.

`agents_gen.py` holds the shared components (colors, type, tiles, buttons,
tags, phone frames) and `viz.py` small charts; the other generators import
them. The Verity mark comes from `docs/website/site/assets/verity-mark.png`.
