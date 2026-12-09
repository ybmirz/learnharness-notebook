# Notebook (local LearnHarness plugin)

An Obsidian-style notebook inside LearnHarness, for writing your own notes while you learn.

Notes are Markdown files in `~/.config/LearnHarness/data/notes/`, so they are part of The Learning Space repo. Every saved version is kept in its git history.

## Turn it on

Go to **Settings → Community plugins**, click **Refresh**, and enable **Notebook**.

## Use it

- **Open the notebook.** Click **Notebook** in the sidebar, or press Ctrl+Shift+O.
  - **Left:** your notes grouped by folder, a full-text search, and a box for creating a note. Type `Folder/Name` to put it in a folder.
  - **Centre:** the editor. Switch between Write, Split and Read. Notes save automatically.
  - **Right:** two tabs, Backlinks and History.
- **Links between notes.** Write `[[Note name]]` to link a note; typing `[[` suggests existing notes. **Backlinks** shows which notes link to the open note. Clicking a link to a note that doesn't exist offers to create it. When you rename a note, links to it in other notes are updated.
- **Source links.** Write `[[src:Electrodynamics/ED-19.pdf#p3]]`, or press **Cite source**, to link a file in your notes library. Clicking the link opens Notes Reader at that page.
- **Quick note** (Ctrl+Shift+N, or the session top bar). Captures a thought while you learn, and appends it to `Sessions/<session title>` with a timestamp. If you select text first, such as the teacher's words, it is quoted in the note.
- **Versions.** A version is saved after 90 seconds without edits, when you switch notes, or when you press **Save version** (Ctrl+S).
  - **History** shows a timeline: green bars are lines added and red bars are lines removed in each version.
  - Click a version to compare it line by line with the current text. **Restore this version** brings it back; the text you replace stays in history.
  - The heatmap in the left column shows how many versions you saved each day over the last six months.
- **Deleting** a note moves it to `notes/.trash/`, which is not synced. Its earlier versions remain in git history.

## How it works with the tutors

The teacher and practice agents get read-only access to your notes through the `learner_notes` tool, so they can build on what you wrote and in your notation. They never write your notes for you; when something is worth keeping, they ask you to write it. Teach then Practice also asks you to note each topic in your own words, unless you turn that off in its settings.

## Build

Edit `src/`, run `node build.mjs`, then restart the app.

## License

MIT, see [LICENSE](LICENSE).
