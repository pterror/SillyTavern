A preset is a settings level that only applies where something switches it on. This
feature manages the list: `PresetList` is the Presets page (`page/`, on the kit), which creates, renames, deletes,
imports, exports and edits presets, and switches one on or off at the top of the tab's range (`settings.switch`), or, if
the range ends on a preset, at the level applying that one. Switching one on removes that level's own statements of the
settings it and the presets it switches on state, so their values take effect. A
preset is edited as the level it is: its detail draws the settings it states as settings controls writing at its level,
and a picker adds one (the settings feature's `LevelSettings`, given by the composition root). The level range has a stop
for each applied preset, on a settings page only for those about its settings, where it is edited like any level.
`PagePresets` switches on the presets a
settings page offers.

`presets.all.switchOn` switches a preset on first at the top of the tab's range; that level's own statements still
win. The NovelAI model's default preset is switched on this way. `presets.upstream.import` switches its preset on the
same way, and also removes that level's statements of the preset's settings so the imported values take effect.

`presets.upstream.import` and `presets.upstream.export` read and write upstream's files: its formatting files, text
completion preset and theme. An import writes the file's values into the preset of the same name, then applies it. An
export holds each kind's settings as the tab's range resolves them, named after the first preset in the range that
sets them.

