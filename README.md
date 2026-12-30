# Team tasks

A static page for one shared section of a [Quick Notes](https://github.com/jaroslawjakubowski) note:
a Markdown file on Google Drive (`# tag`, tasks, `## subtag` sections) that a teammate can view and
edit from a phone. It signs in with Google (`drive.file` scope: only the file the user picks with
the Google Picker), reads and writes that file through the Drive API, and talks to nobody but Google.

The source lives in the Quick Notes repository (`team-page/`); this repository only hosts it on
GitHub Pages. The identifiers in `CONFIG` (OAuth client ID, API key restricted to this site,
project number) are public by design.
