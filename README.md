# Violin Fingering Player

Opens a MusicXML score, works out a violin fingering, and plays it with a fingerboard and bow animation.
The fingerings are written on the sheet, and you can change, loop and print them.

**Online:** https://alfredplayz.github.io/violin-fingering/ (MusicXML files only; your pieces are saved in your browser)

**On your computer**, to also read photos and PDFs: install [Audiveris](https://github.com/Audiveris/audiveris), then

    python3 server.py

and open http://localhost:8123. Set `AUDIVERIS` if it is not in `~/Applications/Audiveris.app`.

Tests: `node test.js && node test-ornaments.js`

Credits: sheet rendering by [OpenSheetMusicDisplay](https://opensheetmusicdisplay.org) (BSD-3, see `osmd.LICENSE.txt`);
violin samples from the FluidR3 GM soundfont (CC-BY 3.0) via [midi-js-soundfonts](https://github.com/gleitz/midi-js-soundfonts).
