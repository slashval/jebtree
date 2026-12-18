# JebTree — Dialog Writer for Supernatural: Chrome Lamented

A simple, writer-friendly flowchart dialog editor for **Supernatural: Chrome Lamented** (`slashval/cl`), designed to work identically on **desktop/laptop** and **mobile** — directly on **GitHub Pages** (`https://slashval.github.io/jebtree/`) with zero setup.

## Using JebTree (GitHub Pages)

1. Open **`https://slashval.github.io/jebtree/`** on your laptop or phone.
2. Pick how you want to start:
   - **Load Supernatural Dialogs** — loads the latest `.clproj` scenes and `dialog.tlk` straight from `slashval/cl` on GitHub in one click.
   - **Open Project Folder** — pick your local `cl/projects` folder (on Chrome/Edge, **Save** writes directly back to `.dlg` and `dialog.tlk` on disk).
   - **Open `.dlg` / `.tlk` / `.d` Files** — open individual files from your phone or computer.
   - **+ Start a Blank Scene** — create a new `.dlg` scene immediately.
3. Click any **Character Line** or **Player Choice** card to write dialogue, click **`+ Add Choice`** or **`+ Next Line`** to branch, and click **Test** to play through your conversation.
4. Click **Save** to write back to your project folder or download a portable `.d` script / binary `.dlg` + `dialog.tlk`.

## Optional Local Server

You can also run JebTree locally with direct read/write access to `/home/mem/Desktop/cl`:

```bash
./jebtree
```

## Enabling GitHub Pages

In this repository's **Settings → Pages**:
- **Source**: `Deploy from a branch`
- **Branch**: `main` / `/ (root)`
- Click **Save** — your live editor will be available at `https://slashval.github.io/jebtree/`.
