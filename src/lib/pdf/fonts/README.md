# PDF fonts

The fonts every PDF Signal 90 makes is drawn in (src/lib/pdf/tagged/fonts.ts). They are embedded in each PDF, as
PDF/UA requires. Arimo matches Helvetica's letter widths and Cousine matches Courier's, so lines break where they did
with the built-in fonts.

| File                | Font            | Version | Source                     |
|---------------------|-----------------|---------|----------------------------|
| Arimo-Regular.ttf   | Arimo Regular   | 1.33    | googlefonts/arimo 4a6255f  |
| Arimo-Bold.ttf      | Arimo Bold      | 1.33    | googlefonts/arimo 4a6255f  |
| Cousine-Regular.ttf | Cousine Regular | 1.241   | googlefonts/cousine v1.241 |

Source URLs:

- https://github.com/googlefonts/arimo/blob/4a6255f269916ae7ad3fc2706b0935e7621396b8/fonts/ttf/Arimo-Regular.ttf
- https://github.com/googlefonts/arimo/blob/4a6255f269916ae7ad3fc2706b0935e7621396b8/fonts/ttf/Arimo-Bold.ttf
- https://github.com/googlefonts/cousine/releases/download/v1.241/cousine-v1.241.zip (fonts/ttf/Cousine-Regular.ttf)

Notes:

- Arimo has no GitHub release. Commit 4a6255f is the one Google Fonts ships Arimo from (google/fonts
  `ofl/arimo/METADATA.pb`); the static instances are in its `fonts/ttf` folder.
- The files are unchanged from the source: full character sets (Latin, Latin Extended, Greek, Cyrillic, Vietnamese),
  not the Latin-only web cuts.
- Licence: SIL Open Font License 1.1, in OFL.txt (both projects' copyright lines, then the licence text).
