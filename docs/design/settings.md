# Settings

A setting's value is found by the cascade. Which settings exist and where they are shown is open: the settings
redesign is a backlog item. The cascade is content over the store (`core/PLAN.md`).

## The cascade

A setting's value is the first statement found along a path of places, most specific first, else the setting's
default. How statements combine is part of the setting's schema: first wins (the default), merge field by field,
union of lists, a pure function, or every place's rules for the reading module to apply. Where a value comes from is
part of the answer, so the page can always say which place set it.

Default order, closest first:

1. **tab**: the tab's server session (`X-ST-Session`).
2. **chat**
3. **bookmarks**: the pinned bookmarks above this point in the chat, nearest first.
4. **character**: in a group, the speaking character, then the groups it is a member of (the relation "member of").
   A card's own statements are the character level.
5. **world**: the world the chat or entry belongs to. Where a setting's subject is an entry or a world, the relations
   the path names are followed within these levels.
6. **device**: one browser on one machine, for one user.
7. **user**

Then the default: the value when no level states one; it can't be moved or switched off, and nothing is written to it.
There is no level for guests or drafts.

### Statements

A place holds an ordered list of statements, `{ set, aspect, value }`: a value for every setting of a set. `set` is a
predicate over a setting's metadata (its shipped schema and its name, plus what metadata statements give it), stored
as data: `true`, `{ has }`, `{ key, equals }`, `{ key, contains }`, `and`/`or`/`not`; one setting is
`{ key: 'name', equals: <name> }`. `aspect` is what of each setting it gives: `value`, `order` (its order of levels),
`on:<level id>` (a level, or a preset's `preset:<key>`, switched on or off), or `meta:<key>`. Reading walks the levels
in order and each level's statements in order; the first statement covering the setting gives each aspect.

- Editing one setting at a level writes that setting's own statement, first in the level, replacing its earlier one;
  it never changes a statement of several settings. Taking an edit back removes that one statement.
- Storage: every level stores its list as JSON, `Statement[]`. A tab view, a device and a world's book hold it in
  `stmt:settings`, a bookmark in its tree's bookmark settings under `stmt:settings:<bookmark>`, the user's entity and a
  character's or a group's in `stmt:settings` too, a preset's entity in `statements` (beside its `name`). The user's
  statement of the lorebook selection is stored without its names, which are the user's book choices. A chat holds a
  list at its root (`stmt:settings` in its state) and one at each message stating something (`stmt:settings:<message>`),
  which holds at the message and under it, on that branch; the chat level at a message reads each list on its path,
  nearest message first, then the root's (one more read, of the path, when a message on it states something).
- A save from the page holds values only: the user's statements of one setting's value follow it (a changed one goes
  first, an unchanged one stays where it is, one the page no longer holds goes), and every other statement of the
  user's stays where it is.

### Schemas

Every setting the app knows has an entry under its whole, fixed name, with its metadata, any keys and values. It is
declared where code reads it: a plain module `settings.js` next to its main reader exports
`setting('<name>', { ...metadata })` (`packages/areas/settings/setting.js`, which lists the metadata), as the settings
area's `settings.js` declares its groups and places; it imports nothing else. `scripts/settings-index.mjs` writes
`packages/areas/settings/settings-index.js`, which collects every such module (its modules by path, each module's
declarations in its order) into the schema, the groups and the places; the pre-commit hook checks it is current. The
server serves the index and its modules to the page by their paths in the repository, and both read the schema
through `public/scripts/setting-schemas.js`, the settings area's fields through the index. A place shows its settings
in the index's order, so the settings one place shows are declared in one module. A reader names a setting by its
declaration, not by a string: `read(X, values)` reads it from values by setting name (the settings as they resolve, a
change's), `X.name` names it where a call takes names, `X.schema` is its metadata. The pre-commit hook checks too
(`scripts/settings-access.mjs`) that every path of the page's settings code reads is one a declaration holds, and that
every declaration is read outside its module, allowing only what `.settings-access-baseline` lists: the settings read
only through list views' families, the settings panel's fields or the packages' TypeScript. Upstream's maps of the personas (`power_user.personas`, `persona_descriptions`,
`persona_data`) and its list of servers connected to (`power_user.servers`) are its format alone: `assemble` builds them
from the persona and server history entities for backups and snapshots, and the page isn't sent them. The server reads
a persona as its entity holds it (`personaRecordsOf`); the page reads the server history from `/api/settings/servers`
and records a connection with `/api/settings/servers/connected`. A list of a settings object's keys (the
text completion controls', a chat completion preset file's) names each setting by its declaration, its key there
`pageKeyOf(X, container)`. Under test settings are strict (`ST_STRICT_SETTINGS=1`, which the test harnesses set;
`public/scripts/strict-settings.js`): the page's settings objects, and the settings the server resolves by name, throw on
a key no declaration holds: those objects hold settings alone.
No name is built from data: what upstream keeps
per something (a backend's server, the greeting shown for a character) is one setting, stated at that thing's level or
in a preset (each text completion server a preset upstream's settings import as one, stating its type and URL). Groupings are metadata, never part of
a name: `page` (the paths of the page's settings holding it), `sections` (the preset kinds whose files hold it) and `file` (the key holding it there),
`family` (`cc`, `textgen`, `novel`, `kobold`, `worldInfo`), `connection` (which part: `type`, `mode`, `url`, `model`,
`secret` or an `option`) and `pageDefaults` (a page path's own default, a type's model), `regex` (a scope), and what
the settings area shows it for (`sources`, `textgen`, `api`, `samplers`). A place showing a set of settings shows those
a predicate over this metadata matches. A name no entry has is no setting: a key of an imported file naming none is
dropped with a warning, and one the page holds is kept as it came. How the page is shown (a panel open, a list's page
size, its tag filters: `{ selected, excluded }` tag ids and the favorites and groups filters) are settings too, each
an entry with `view: true`, stated where it is edited (`editsAt: 'first'`), the tab unless an order says otherwise;
one without `editsAt` is the user's (`world_info/last_opened`, the key of the world the lorebook editor opened last,
which follows the world's rename there; an import states upstream's `wi_last_editor_book` as it). The page holds no view setting without a `page` path, so a save of the
page's settings leaves the user's statements of those as they are.

An entry's `default` is the setting's one default. The page builds its settings objects from them
(`pageDefaults`), giving only what isn't a setting itself; the theme colors' entries name
the stylesheet's variable they set (`css`), and the server serves their defaults as `css/theme-defaults.css`. A
save states no value the place already gets without stating it: one a preset switched on gives, or the default when
the place didn't state the setting before. An entry with `defaultFrom` has for its default the named setting as it
resolves at the same places: an instruct sequence standing in for another (the system message's, the first and last
messages', the quiet reply's start) is that one unless stated, and stating it empty sends nothing; upstream's template
files, where `''` stood in, `null` was nothing and `system_same_as_user` made the system's the user's, are read
and written in that form.

Each idea is one setting, read by both completion modes, each formatting it its own way: the system prompt (chat
completion's main and post-history prompts are its content and post-history instructions, and its quick edits views
of them), chat start, the example separator, Start Reply With, and one stop-string list (a one-line context
template adds a newline to text completion's stop strings while it is in effect). Text completion always writes the chat through an instruct template: there is no instruct mode, and
the shipped Plain template writes what upstream wrote with instruct mode off.

### Presets

A preset is a level of its own: a named set of setting values, like any place's. Presets aren't of a kind: any preset
can hold any setting. Its level is `preset:<key>`, and it is read only when switched on, as a level is switched
off: a statement `{ set: true, aspect: 'on:preset:<key>', value: true }`, statable at any level, a preset included (or
with a narrower set, for those settings only). A level is on unless switched off, a preset off unless switched on.
Each switch is as the first statement covering the setting has it, so switches stated at several places combine.

- A preset no order places is read after every level, so any level's statement wins over it: the presets switched on
  in the order met, the closest place's first and each place's in the order of its statements.
- A stated order can place it elsewhere: an order may list `preset:<key>`, which does nothing while that preset is off.
- Switching resolves in the same fixed point as the order: the presets switched on are read in the next reading (their
  own order and switches included). A preset that switches itself on adds nothing; one that isn't there does nothing.
- A preset is edited as any level is, by putting the slider's handle on it. The slider lists each preset switched on
  where the cascade reads it, and each one no place switches on broader than those, past the defaults; a range with
  an end on one of those reads it as though it were on. Each preset's position has a checkbox switching it on or off
  at the range's top level (switched on, it goes first among that level's, so it is read before the presets the level
  switched on before); it is checked when a place the tab reads switches the preset on.
- Beside the slider, one list of every preset: each is renamed, deleted (switches naming it then do nothing), or
  exported as a file `{ name, settings }`, which the list imports; a new one is empty or copies what a level of the
  slider states itself.
- Applying a preset switches it on at the range's top level and takes back that level's own statements of the
  settings the preset states, so the preset's values show; a file the master import brings in is applied. Choosing a
  NovelAI model only switches its default preset on, so the level's own values still win.
- Import: each upstream preset, template or theme file becomes a preset holding its values under the settings they
  set (`<section>/<key>`, a text preset's lengths as `amount_gen` and `max_context`; a chat completion preset's
  connection is left out, a connection being a preset of its own), named as its file; upstream's choice of each (per API, per template, the
  theme) is switched on at the user's level, and no setting keeps the choice's name (upstream's older settings kept KoboldAI's choice in a top-level `preset_settings`, read as the newer; KoboldAI's `gui` is no preset but the setting `kobold/gui_settings`: KoboldAI generates with the settings of its own interface, sent no sampler, and the Horde refuses it; on by default, as upstream's, and off with a KoboldAI preset switched on, which states it off). A connection profile becomes a preset switching on the presets it names
  (on statements inside the preset),
  and the templates bound to its model for the kinds it names none of, and stating the settings the rest of it sets:
  the type (and mode), its model and URL (a proxy's address), an endpoint chooser's choice, the secret (a proxy's
  password, kept in the secrets store), the Plain
  template where it had instruct mode off, the system prompt on or off, the tokenizer, stop strings, Start Reply With and prompt post-processing; its regex preset
  is one it switches on. A regex preset becomes a preset stating, per scope, the scripts it turns on (`regex/global`,
  `regex/scoped`, `regex/preset`, by script id); upstream's selected one is switched on at the user's level. Each
  logit bias list (`oai_settings.bias_presets`) becomes a preset stating `chat/logit_bias` alone, its entries
  (`{ id, text, value }`), named as the list (told apart by ` (Logit Bias)` from a preset with the name); the one
  upstream had chosen (`bias_preset_selected`) is switched on there. A chat completion file's choice of one is a switch
  of that preset inside the file's preset (the lists' presets are keyed before the files are read), read after the
  user's own switch, and a file of the preset names it again; a choice naming no list is left out with a warning, and a
  file without the key leaves the preset's choice as it is. The page's logit bias editor lists these presets, shows the one giving the logit bias,
  switches one on (taking back the level's own statement of the logit bias), and stores its edits, a new list or an
  imported file into the preset. The
  profile upstream had selected is switched on there last, so what the user chose since wins. Bindings to a model no profile has are left out with a warning. What reads settings
  for generation and prompt building reads them resolved, presets included, and never a preset's file. A prompt's
  itemization names the presets that gave its settings (any the generation reads but the theme's), in the order read.
- Advanced Formatting's master import and export are upstream's files. A master file, or one of upstream's single
  instruct, context, system prompt, reasoning or text completion files, is imported as above, into the preset with
  the file's name, which is then applied at the range's top level; Start Reply With is written as the setting it is.
  An export holds each kind chosen as the range resolves it, keyed as upstream's file is (a context template with the
  settings upstream keeps beside it, a text completion preset with the lengths), named by the first preset read that
  gives any of it, else by the kind, which the export dialog lets the user change. A theme file is imported
  and exported the same way, from the User Settings.
- Values are held in the app's own forms, and upstream's codes and shapes are read and written only at the import
  and export of upstream's files (`public/scripts/upstream-values.js`): a tokenizer's id, in settings and requests, is its key,
  lowercased (`best_match`, `llama3`); names behavior, the world info character strategy, the story string's position
  and role, the avatar style, the chat style (`flat`, `bubbles`, `document`), send on Enter and tag import are named
  choices; the toast position
  is named without toastr's class (`top_center`); a prompt order is the one order (upstream keeps one per character id
  and reads only the global one, 100001); a prompt's injection position is `relative` or `absolute`. The connection
  types `google_ai_studio` and `text_generation_webui` are upstream's `makersuite` and `ooba`. The world info format
  template marks the entries' place with the macro `{{worldInfo}}`, upstream's `{0}`. The built-in prompts' identifiers
  are snake_case names of what each places: `system_prompt`, `auxiliary_prompt`, `post_history_instructions`,
  `enhance_definitions`, `char_description`, `char_personality`, `scenario`, `persona_description`,
  `world_info_before`, `world_info_after`, `chat_examples`, `chat_examples_raw`, `chat_history`,
  `extension_prompts_before` and `extension_prompts_after` (upstream's `main`, `nsfw`, `jailbreak`, `charDescription`,
  `chatHistory` and so on).
- The connection is settings like any other, under `connection/`, one of each whatever it connects to:
  `connection/type`, the protocol or service (`openai`, `claude`, … the chat completion services; `mancer`, `ollama`,
  `llamacpp`, … the text completion ones; `openrouter` and `openai_compatible`, either, which `connection/mode`,
  `chat` or `text`, picks; `kobold`, KoboldAI or KoboldCpp alike; `novel`; `horde`); `connection/url`, the address
  requests go to (none: the service's own; a server the user runs, its address, KoboldAI's without its `/api`; a
  reverse proxy's, for a chat completion service); `connection/model` (none: the type's default); `connection/secret`;
  and each type's options, `connection/<type>/<option>` (Azure's deployment and API version, Vertex AI's auth mode,
  region and project, Workers AI's account, the endpoint choosers, which a set URL overrides, OpenRouter's provider
  routing, one for chat and text completion, NanoGPT's provider, the OpenAI-compatible body and header overrides,
  Horde's models, a list, and its options), with `connection/bypass_status_check` and
  `connection/prompt_post_processing` any type's. A preset stating them is a connection. The page and upstream hold
  them at upstream's paths, under the pickers they have (main API, chat completion source, text completion type), which
  public/scripts/connection-settings.js maps both ways: the type in use's model and URL at its paths, every other
  type's model its default and URL none, a picker the type doesn't use its default. The server reads only the
  settings by name (src/connection.js, as the request's context resolves them): generating, counting tokens (the OpenAI
  tokenizer routes too: a chat completion connection's model, else the tokenizer the query names),
  Kobold's detection, status checks, a server's properties, credits, TabbyAPI's and Ollama's model downloads, the
  model lists a check keeps, the limits of the chat completion settings (the source's model's; none when the
  connection isn't chat completion), and the settings panel's API in use, the backend neutralizing samplers and a
  sampler select are for (none outside text completion); it doesn't read upstream's paths in the settings it gives
  the page. A request the page makes for a status check, properties, credits or a model download carries its settings changes not yet saved, which the server saves first, as a generation's does. A change the page makes is written
  as the settings it changes, by name; switching type keeps the URL when the new type has no field for one (a
  service's fixed address). Which of KoboldAI's pickers shows follows what the server last answered it is (KoboldCpp's
  `/api/extra/version`), which this server remembers by address while it runs, and which sends a generation by
  KoboldCpp's text completion path or KoboldAI's. A save that picks a KoboldAI server (another picker or address, or
  one not yet reached) notes it as that picker has it, so the settings show the pick from the save on; what the server
  answers when next asked (KoboldAI's status check, a generation reaching a server no save picked) replaces it. Text completion's Hugging Face endpoint is a type too (`huggingface`). The page is
  given the connection as its range resolves it, and keeps only a change of its own it hasn't sent. So are the other settings a preset switched on or
  off changes and the page shows outside the settings panel's fields: the formatting templates, NovelAI's and
  KoboldAI's, the chat and text completion settings (the prompt manager's prompts and order, logit bias) and the
  theme. The secret a request sends is exactly the one
  `connection/secret` names, a stored secret's id, looked up by id whatever key it is stored under; no id, or one
  naming nothing, sends none. No key is "active": secrets' values stay in the secrets store, and one is chosen only by
  the key manager's Select (or pasting its id into a key field), or by typing a new key into the connection's key
  field, which stores it and chooses it; each states `connection/secret` at the range's top level. Importing
  upstream's settings where its connection names no secret chooses the one upstream had active for the type's key. A proxy's
  password is a secret like any other, under its own key (`api_key_proxy`; upstream's passwords are moved there on
  import). What isn't a connection's (the session's CSRF secret, the Hugging Face token tokenizer downloads use)
  reads its key's newest value. A value the presets the user switches on give is the user's statement only when the
  user's is another.
- No two presets have a name. A name files of several kinds have is followed by the kind ("Default (Chat
  Completion)"), and a profile's name a preset has by "(Connection Profile)", once, on import; a number follows if
  that is taken too.
- There are no sections and no pickers of them: a preset holding upstream's text completion preset and one holding a
  connection are presets alike. The response and context lengths are settings like any other: whichever preset read
  first states them gives them. A theme is a preset like any other, switched on at the slider.

- **No level is barred from any setting.** A theme can be stated per chat and per character, presets per device. A schema's order is only that setting's default order.
- **Every level keeps history the same way.** Statements at every level are changes in the version store, a tab's and
  a device's under nodes of their own, so all undo and branch alike. Latest never holds a setting.
- **A statement can be rules**: first-match conditions over where it is read (the card and its tags, the persona, the
  world, the device); if none holds, that place states nothing and the path goes on.

### The order is a setting

The order is an aspect like the value: an `order` statement (a list of levels, closest first) and `on:<level>`
statements (which are on), each statable at any level, for one setting or for any set of settings (`true` for every
setting). "On this phone, my settings win over chats" is a device statement of the order; "never let chats change my
theme" is an `on:chat` statement of `false` for the theme's settings at device or user level. Metadata statements
(`meta:<key>`) give settings metadata that sets then test, a default order (`meta:order`) among it.

- A level switched off keeps its place. A toggle never edits the list, so switching a level on returns it to the same position.
- An id in a stated order that is not a level stays in the list and does nothing, so a level an extension adds later
  takes effect where it was placed. A level the list leaves out goes after the listed ones, in the shipped order.
- The order, the switches and the metadata resolve themselves: start from the shipped order, read them along it, read them again along the
  result, and repeat until the order stops changing. If an order repeats without being a fixed point, stop at the
  first repeat and use that order. The explanation shows the steps and names a cycle.

### Relations

No relation kind is special: "in" is only a name an example world uses. Which relation kinds a value is inherited
along is part of that value's path, data set per world or per setting; the app ships none, so a value applies to
exactly what it is set on until a world opts in. A path can follow several kinds in priority order, and a relation can
have several targets in its own order. Cycles stop at the repeat; an entry reached two ways counts once, at its first
position.

### The message tree

A statement at a message holds for everything under it, on that branch only. Settings stated on a bookmark are
inherited down the tree only from pinned bookmarks on the path (a following bookmark moves to each new message; a
pinned one stays); a following bookmark, or any position, resolves from the nearest pinned bookmarks above it. The
store keeps an index of the bookmarks matching a declared filter, not one per message.

## Tab and device

- A tab's statements stay with its session when a fresh tab takes it over, even on another device, as its chat
  position does. The tab shows what it states ("this tab: preset X") with a reset.
- A device is a random UUID in localStorage (`st:device`), shared by the users of that browser and sent with each
  request; no fingerprinting. Its record holds a name (suggested from the browser, editable), mobile or desktop as last
  seen, and when it was last seen; it is made when the user first states something at device level.
- An unknown UUID (storage cleared, a private window) loses nothing on the server. If the user has device records, a
  non-blocking prompt offers "use the settings of [device, last seen …] / new device / no".
- All tabs of a device share its statements live. User settings list the devices: rename, delete, restore.
- The level picker shows every level, "this tab" and "this device (name)" included. An edit goes to the level
  supplying the value.
- Import lands at user level; upstream's `chat_metadata.custom_background` becomes the chat's background statement;
  upstream's localStorage language becomes a device statement.
- Cost: a constant number of reads per resolved setting (one per place on its order, plus the order's own reads);
  nothing is per device, session or row.

## The level slider

Each panel has one level range slider over the levels its tab has, broadest first: default, then the cascade's order
as the order resolves it, from user to tab, each preset in use at its place in that order (by default just broader than
the level selecting it) and named by the preset's name, in the preset color. There is no single preset position. A chat's owner is a character or a group, one position; a level the
tab lacks (character during a group chat, chat with no chat open) isn't offered. The panel shows the settings resolved
from the levels inside the range; the top handle is where edits go, and an edit the top level can't hold (a
catalog, which only the user's level holds) goes to the next level down in the range that can, refused only when
none can. Each field carries a stripe in the color of the level its value comes from, as theme variables, and the
slider's positions are labeled so color is never the only cue. The colors are Okabe–Ito: default (none), preset (green), you (blue), character (orange) and chat (purple).

## What's wrong with today's settings

Inventory of the four drawers (about 570 controls), as input to the redesign:

- **One idea, several places**: system prompt, after-history instructions, where card/persona/scenario/lore go, chat
  start and example separators, example messages, names in the prompt, stop strings, starting the reply, reasoning,
  streaming, one backend reachable through two API kinds, one sampler parameter under several names, and five
  mechanisms for picking templates automatically.
- **Grouped by API family, not by what it does**: Formatting is hidden under chat completion though its reply
  cleanup, stop strings, Start Reply With and Reasoning apply there; which sampler panel and prompt system shows is
  decided by the API kind, not by the backend the user picks.
- **Generation settings among display settings**: "Show {{char}}:" trims generated text; Prefer Char. Prompt,
  Example Messages Behavior, auto-swipe, auto-continue and others sit in User Settings.
- **Mechanisms shown as settings**: context size (a fact of the model), best-match tokenizer, the derive and bind
  options and bypass status check.
- **Bundles holding the wrong things**: the theme holds behavior toggles; a chat completion preset holds connection
  settings; a context template holds global switches.
- **Hidden or dead**: Advanced Mode hides about 40 settings; several controls have no reader; appearance choices have no preview.

Lab Mode and Zen Sliders are dropped: sampler ranges stay at their normal limits.

## Open questions

- The colors of the levels the color scheme doesn't name (tab, bookmarks, world, device, group).
