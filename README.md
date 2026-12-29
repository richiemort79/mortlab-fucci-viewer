# Fucci track viewer

**[▶ Open the track viewer](https://richiemort79.github.io/mortlab-fucci-viewer/)**: it runs in your browser, with nothing to install. Your files are read locally and never uploaded.

Shows each tracked cell in its movie, beside its [Fucci_Tools](https://github.com/richiemort79/fucci_tools) trace, to check tracking and phase calls by eye.

> **Research software: use at your own risk.**

It needs:
- the movie, as an uncompressed multichannel TIFF from ImageJ, not cropped or resized since tracking
- its Fucci_Tools results table
- optionally, the *Calls CSV* from the [analysis page](https://richiemort79.github.io/mortlab-fucci-analysis/), to show the phases

The analysis page can also send it the tracks and phases directly (*Open in the track viewer*).

The page measures intensities at the tracked points and says whether the table and movie belong together.

It outlines the nucleus in each frame (for display only), and makes montages of a cell, merged or with a row per channel, to export as PNG.

## Example data

Twelve hand-tracked Arl13b-Fucci(SA) NIH 3T3 cells from one movie, as 60 µm crops around each cell. The crops are JPEG-compressed, for looking at rather than measuring. `tools/make_example.py` makes them from the movie.

## Code

- `viewer.js`: reading and drawing one cell from a movie, the nucleus outline and the match check. It does not depend on the page, so it can be used in the analysis page.
- `tiff.js`: the TIFF reader, from the [lineage page](https://github.com/richiemort79/mortlab-fucci-lineages), with a function to read part of a plane.
- `example.js`: reads the example's crops in place of a movie.
- `plot.js`: plotting helpers shared with the other pages.
- `app.js`: this page.

## Licence

MIT
