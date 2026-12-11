# Ninja Program — notes for Claude

Read [CHANGING.md](CHANGING.md) for the code map and recipes.

## Keep the user guide up to date (required)
Whenever a change affects what staff see or do (a page, tab, button, form field, message, or how a feature behaves):
1. Update `help/guide.md` in the same change — add, rename or correct the topic that describes it, in plain words for staff (not code).
2. Run `npm run guide:pdf` to rebuild `help/Ninja-Program-Guide.pdf`.
3. Run `npm test`. `tests/test_help_guide.mjs` fails if anything clickable in `index.html` isn't mentioned in the guide or the saved PDF is stale.

The in-app **Help** page and its **Download PDF** button read `help/guide.md` directly, so they update as soon as the site is published.
