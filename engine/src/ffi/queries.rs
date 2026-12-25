//! Reads a page's queries from request arguments.

use super::wire::{Arg, FromArg, Obj};
use super::args::{
    byte_list, bytes_of, cursor, field_arg, integer, integers, invalid, opt_buffer, opt_integer, req_integer, signed, string,
    Result,
};
use crate::log::format::FieldRef;
use crate::search::Scope;
use crate::search::query::{After, Clause, Filter, Limits, Order, Query};
use crate::store::bin::Thing;
use crate::store::chat::Speaker;
use crate::store::chat_query::Js;
use crate::store::{Reads, Snapshot, StoreResult, library, library_query, library_search, tags};

/// A read of one snapshot. It may run twice: first where it must not wait, then on an engine thread.
pub type TreeQuery = Box<dyn Fn(&Snapshot) -> StoreResult<Js> + Send>;

pub fn tag_query_from_js(q: &Obj) -> Result<tags::Query> {
    let sort = match q.get::<&Arg>("sort")? {
        Some(v) => integer("sort", v)?,
        None => return Err(invalid("tag page sort is missing".into())),
    };
    if sort >= tags::SORTS {
        return Err(invalid(format!("no tag sort {sort}")));
    }
    let text = |name: &str| -> Result<Option<Vec<u8>>> {
        match q.get::<&Arg>(name)? {
            Some(v) => Ok(Some(string(name, v)?)),
            None => Ok(None),
        }
    };
    let num = |name: &str, default: u64| -> Result<u64> {
        match q.get::<&Arg>(name)? {
            Some(v) => integer(name, v),
            None => Ok(default),
        }
    };
    Ok(tags::Query {
        sort,
        folders: q.get::<bool>("folders")?.unwrap_or(false),
        used: q.get::<bool>("used")?.unwrap_or(false),
        folder_type: text("folderType")?,
        search: text("search")?,
        name: text("name")?,
        contains: text("contains")?,
        ids: ids_arg("ids", q.get("ids")?)?,
        after: q
            .get::<&[u8]>("after")?
            .map(|c| c.to_vec())
            .filter(|c| !c.is_empty()),
        limit: num("limit", 50)? as usize,
        cap: num("cap", tags::WORK_CAP)?,
        reverse: q.get::<bool>("reverse")?.unwrap_or(false),
        ordered: q.get::<bool>("ordered")?,
        unstamped: match q.get::<&Arg>("unstamped")? {
            Some(v) => Some(integer("unstamped", v)?),
            None => None,
        },
    })
}

pub fn library_query_from_js(q: &Obj, sorted: bool) -> Result<library_query::Query> {
    use library_query::{Filter, RangeField, Sort};
    let tags = |name: &str| ids_arg(name, q.get(name)?).map(Option::unwrap_or_default);
    let mut ranges = Vec::new();
    for r in q.get::<Vec<&Obj>>("ranges")?.unwrap_or_default() {
        let field = match r.get::<&Arg>("field")? {
            Some(Arg::Text(name)) => {
                match *name {
                    "create_date" => RangeField::Created,
                    "date_last_chat" => RangeField::LastChat,
                    "chat_size" => RangeField::ChatSize,
                    "data_size" => RangeField::Data,
                    "closed_folders" => RangeField::ClosedFolders,
                    other => return Err(invalid(format!("no range field {other}"))),
                }
            }
            Some(v) => RangeField::Tag(integer("field", v)?),
            None => return Err(invalid("range field is missing".into())),
        };
        ranges.push((field, r.get::<f64>("min")?, r.get::<f64>("max")?));
    }
    let world = opt_integer(q, "world")?;
    let filter = Filter {
        characters: q.get::<bool>("characters")?.unwrap_or(false),
        personas: q.get::<bool>("personas")?.unwrap_or(false),
        histories: q.get::<bool>("histories")?.unwrap_or(false),
        fav: q.get::<bool>("fav")?,
        all_tags: tags("allTags")?,
        any_tags: tags("anyTags")?,
        no_tags: tags("noTags")?,
        world,
        ranges,
        ids: ids_arg("ids", q.get("ids")?)?,
        not_ids: tags("notIds")?,
    };
    let s: Option<&Obj> = q.get("sort")?;
    let Some(s) = s.filter(|_| sorted) else {
        if sorted {
            return Err(invalid("library page sort is missing".into()));
        }
        return library_query_rest(
            q,
            filter,
            Sort::Key {
                sort: library::BY_NAME,
                desc: false,
            },
        );
    };
    let desc = s.get::<bool>("desc")?.unwrap_or(false);
    let sort = if let Some(k) = s.get::<&Arg>("key")? {
        let key = integer("key", k)?;
        if key >= library::SORTS {
            return Err(invalid(format!("no sort key {key}")));
        }
        Sort::Key { sort: key, desc }
    } else if s.get::<bool>("fav")?.unwrap_or(false) {
        Sort::Fav { desc }
    } else if let Some(seed) = s.get::<&Arg>("seed")? {
        let seed = match seed {
            Arg::Big(n) => *n,
            _ => <f64 as FromArg>::of("seed", seed)?.trunc() as i64 as u64,
        };
        Sort::Random { seed, desc }
    } else {
        return Err(invalid(
            "sort must be { key }, { fav: true } or { seed }".into(),
        ));
    };
    library_query_rest(q, filter, sort)
}

fn library_query_rest(
    q: &Obj,
    filter: library_query::Filter,
    sort: library_query::Sort,
) -> Result<library_query::Query> {
    let num = |name: &str, default: u64| -> Result<u64> {
        match q.get::<&Arg>(name)? {
            Some(v) => integer(name, v),
            None => Ok(default),
        }
    };
    Ok(library_query::Query {
        filter,
        sort,
        offset: num("offset", 0)?,
        limit: num("limit", 500)? as usize,
        cursor: q
            .get::<&[u8]>("cursor")?
            .map(|c| c.to_vec())
            .filter(|c| !c.is_empty()),
        count: q.get::<bool>("count")?.unwrap_or(false),
        cap: num("cap", 20_000)?,
    })
}

pub fn weights_from_js(a: &Obj) -> Result<Option<Vec<f64>>> {
    let Some(w) = a.get::<Vec<f64>>("weights")? else {
        return Ok(None);
    };
    if w.iter().any(|x| !x.is_finite()) {
        return Err(invalid("after.weights must be finite numbers".into()));
    }
    Ok(Some(w))
}

pub fn resume_from_js(a: &Obj) -> Result<library_search::Resume> {
    if let Some(t) = a.get::<f64>("tied")? {
        let c: &[u8] = a
            .get("cursor")?
            .ok_or_else(|| invalid("after.tied requires cursor".into()))?;
        return Ok(library_search::Resume::Tied(t, c.to_vec()));
    }
    if let Some(b) = a.get::<f64>("below")? {
        return Ok(library_search::Resume::Below(b));
    }
    let score: f64 = a
        .get("score")?
        .ok_or_else(|| invalid("after.score is missing".into()))?;
    let doc = integer(
        "doc",
        a.get::<&Arg>("doc")?
            .ok_or_else(|| invalid("after.doc is missing".into()))?,
    )?;
    Ok(library_search::Resume::Score(score, doc))
}

fn ids_arg(name: &str, v: Option<Vec<&Arg>>) -> Result<Option<Vec<u64>>> {
    v.map(|xs| xs.into_iter().map(|x| integer(name, x)).collect())
        .transpose()
}

fn chips_from_js(a: &Obj) -> Result<Vec<crate::store::world_search::Chip>> {
    use crate::store::world_search::{Chip, Depth};
    let mut chips = Vec::new();
    for chip in a.get::<Vec<&Obj>>("chips")?.unwrap_or_default() {
        let depth = match chip.get::<String>("depth")?.as_deref() {
            Some("directly") => Depth::Directly,
            Some("anyDepth") => Depth::AnyDepth,
            _ => return Err(invalid("chip depth must be directly or anyDepth".into())),
        };
        chips.push(Chip {
            kind: req_integer(chip, "kind")?,
            target: req_integer(chip, "target")?,
            depth,
        });
    }
    Ok(chips)
}

fn selected_from_js(a: &Obj, book: u64) -> Result<crate::store::world_search::Selected> {
    use crate::store::world_search::Selected;
    Ok(match a.get::<String>("selected")?.as_deref() {
        Some("entries") => Selected::Entries(integers(a, "entries")?),
        Some("world") => Selected::World,
        Some("filter") => Selected::Filter {
            clauses: clauses_from_js(a, Scope::book(book))?,
            chips: chips_from_js(a)?,
        },
        _ => return Err(invalid("selected must be entries, world or filter".into())),
    })
}

pub fn clauses_from_js(q: &Obj, scope: Scope) -> Result<Vec<Clause>> {
    let nfields = scope.fields().len() as u64;
    let mut clauses = Vec::new();
    for c in q.get::<Vec<&Obj>>("clauses")?.unwrap_or_default() {
        let text = string(
            "text",
            c.get::<&Arg>("text")?
                .ok_or_else(|| invalid("clause text is missing".into()))?,
        )?;
        let fields = match c.get::<Vec<&Arg>>("fields")? {
            None => None,
            Some(fs) => Some(
                fs.into_iter()
                    .map(|f| {
                        let f = integer("field", f)?;
                        if f >= nfields {
                            return Err(invalid(format!("scope has no field {f}")));
                        }
                        Ok(f as u32)
                    })
                    .collect::<Result<Vec<_>>>()?,
            ),
        };
        clauses.push(Clause {
            text,
            fields,
            negate: c.get::<bool>("negate")?.unwrap_or(false),
            quoted: c.get::<bool>("quoted")?.unwrap_or(false),
        });
    }
    Ok(clauses)
}

pub fn query_from_js(q: &Obj) -> Result<Query> {
    let scope = match q.get::<&Arg>("scope")? {
        None => return Err(invalid("search scope is missing".into())),
        Some(Arg::Text(name)) => match *name {
            "library" => Scope::LIBRARY,
            "tags" => Scope::TAGS,
            "sessions" => Scope::SESSIONS,
            other => return Err(invalid(format!("no search scope {other}"))),
        },
        Some(v) => {
            let o = <&Obj>::of("scope", v)?;
            if let Some(owner) = o.get::<&Arg>("chat")? {
                Scope::chat(integer("chat", owner)?)
            } else if let Some(book) = o.get::<&Arg>("book")? {
                Scope::book(integer("book", book)?)
            } else {
                return Err(invalid(
                    "search scope must be 'library', 'tags', 'sessions', { chat: owner } or { book }"
                        .into(),
                ));
            }
        }
    };
    let clauses = clauses_from_js(q, scope)?;
    let mut filters = Vec::new();
    if let Some(f) = q.get::<&Obj>("filters")? {
        if let Some(t) = ids_arg("allTags", f.get("allTags")?)? {
            filters.push(Filter::AllTags(t));
        }
        if let Some(t) = ids_arg("anyTag", f.get("anyTag")?)? {
            filters.push(Filter::AnyTag(t));
        }
        if let Some(t) = ids_arg("noTag", f.get("noTag")?)? {
            filters.push(Filter::NoTag(t));
        }
        if let Some(t) = ids_arg("ids", f.get("ids")?)? {
            filters.push(Filter::Ids(t));
        }
        if let Some(t) = ids_arg("notIds", f.get("notIds")?)? {
            filters.push(Filter::NotIds(t));
        }
    }
    let limit = match q.get::<&Arg>("limit")? {
        Some(v) => integer("limit", v)? as usize,
        None => return Err(invalid("search limit is missing".into())),
    };
    let (after, weights) = match q.get::<&Obj>("after")? {
        None => (None, None),
        Some(a) => {
            let score: f64 = a
                .get("score")?
                .ok_or_else(|| invalid("after.score is missing".into()))?;
            let doc = integer(
                "doc",
                a.get::<&Arg>("doc")?
                    .ok_or_else(|| invalid("after.doc is missing".into()))?,
            )?;
            (Some(After::Score(score, doc)), weights_from_js(a)?)
        }
    };
    Ok(Query {
        scope,
        clauses,
        filters,
        order: Order::Relevance,
        limit,
        after,
        weights,
        limits: Limits::default(),
    })
}

pub fn library_entities_args(
    ids: Vec<&Arg>,
    only: Option<&Obj>,
) -> Result<(Vec<u64>, Option<library_query::Only>)> {
    let ids = ids
        .into_iter()
        .map(|v| integer("id", v))
        .collect::<Result<Vec<_>>>()?;
    let only = match only {
        None => None,
        Some(o) => {
            let mut fields = Vec::new();
            for v in o.get::<Vec<&Arg>>("fields")?.unwrap_or_default() {
                fields.push(match v {
                    Arg::Text(_) => FieldRef::Key(string("field", v)?),
                    _ => FieldRef::Code(integer("field", v)?),
                });
            }
            let lists = o
                .get::<Vec<&Arg>>("lists")?
                .unwrap_or_default()
                .into_iter()
                .map(|v| integer("list", v))
                .collect::<Result<Vec<_>>>()?;
            Some(library_query::Only { fields, lists })
        }
    };
    Ok((ids, only))
}

pub fn library_keys(keys: Vec<Vec<&Arg>>) -> Result<Vec<(u64, Vec<u8>)>> {
    keys.into_iter()
        .map(|pair| {
            let mut it = pair.into_iter();
            let (Some(t), Some(k), None) = (it.next(), it.next(), it.next()) else {
                return Err(invalid("key must be [type, key]".into()));
            };
            Ok((integer("type", t)?, string("key", k)?))
        })
        .collect()
}

/// `{ message }` probes a stored message. Otherwise the probe is an encoded message's parts (`encodeMessage` in
/// src/chat-codec.js): `flags`, `text`, `speaker`, `values` (`{ field, json }`), and the changes it makes as `produced`
/// (`{ key, value }`, null value = unset), applied after what stored message `changesOf`, if given, holds.
fn identity_probe(p: &Obj) -> Result<crate::store::identity::Probe> {
    use crate::store::identity::{Parts, Probe};
    if let Some(m) = opt_integer(p, "message")? {
        return Ok(Probe::Message(m));
    }
    let mut values = Vec::new();
    for v in p.get::<Vec<&Obj>>("values")?.unwrap_or_default() {
        let f = field_arg(v.get::<&Arg>("field")?.ok_or_else(|| invalid("value field is missing".into()))?)?;
        if let FieldRef::Code(c) = f {
            values.push((c, bytes_of(v, "json")?));
        }
    }
    let mut produced = Vec::new();
    for c in p.get::<Vec<&Obj>>("produced")?.unwrap_or_default() {
        let key = field_arg(c.get::<&Arg>("key")?.ok_or_else(|| invalid("produced key is missing".into()))?)?;
        let value = match c.given("value")? {
                    Some(v) => Some(string("value", v)?),
            _ => None,
        };
        produced.push((key, value));
    }
    let text = match p.given("text")? {
                    Some(v) => Some(string("text", v)?),
        _ => None,
    };
    let name = match p.given("name")? {
        Some(v) => Some(string("name", v)?),
        _ => None,
    };
    let speaker = match opt_integer(p, "speaker") {
        Ok(Some(c)) => Speaker::Character(c),
        _ => {
            let given = p.given("speaker")?.ok_or_else(|| invalid("speaker is missing".into()))?;
            match &string("speaker", given)?[..] {
                b"nobody" => Speaker::Nobody,
                b"unknown" => Speaker::Unknown,
                _ => return Err(invalid("speaker is a character's id, nobody or unknown".into())),
            }
        }
    };
    Ok(Probe::Content {
        parts: Parts {
            flags: req_integer(p, "flags")?,
            speaker,
            name,
            text,
            values,
            holding: produced,
        },
        changes_of: opt_integer(p, "changesOf")?,
    })
}

pub fn chat_query(op: &str, a: &Obj) -> Result<TreeQuery> {
    use crate::store::chat_query as cr;
    let limit = |a: &Obj| -> Result<usize> { Ok(req_integer(a, "limit")? as usize) };
    let query: TreeQuery = match op {
        "messages" => {
            let (ids, binned) = (integers(a, "ids")?, a.get::<bool>("binned")?.unwrap_or(false));
            Box::new(move |s| s.chat_query(|v| cr::messages_with(v, &ids, binned)))
        }
        "children" => {
            let (parent, tree, group, after, from, limit) = (
                opt_integer(a, "parent")?,
                req_integer(a, "tree")?,
                opt_integer(a, "group")?.unwrap_or(0),
                opt_integer(a, "after")?,
                opt_integer(a, "from")?,
                limit(a)?,
            );
            Box::new(move |s| {
                s.chat_query(|v| cr::children(v, parent, tree, group, after, from, limit))
            })
        }
        "rootGroups" => {
            let tree = req_integer(a, "tree")?;
            Box::new(move |s| s.chat_query(|v| cr::root_groups(v, tree)))
        }
        "ranks" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| cr::ranks(v, &ids)))
        }
        "path" | "followed" | "landing" | "branchEnd" => {
            let (tree, at, ses, user) = (
                req_integer(a, "tree")?,
                opt_integer(a, "at")?,
                opt_integer(a, "session")?,
                opt_integer(a, "user")?,
            );
            let op = op.to_owned();
            Box::new(move |s| {
                s.chat_query(|v| match op.as_str() {
                    "path" => cr::path(v, at),
                    "followed" => cr::followed(v, tree, at, ses, user),
                    "branchEnd" => cr::branch_end(v, tree, at, ses, user),
                    _ => cr::landing(v, tree, ses, user),
                })
            })
        }
        "pathEnd" => {
            let (at, limit) = (req_integer(a, "at")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| cr::path_end(v, at, limit)))
        }
        "lineStart" => {
            let at = req_integer(a, "at")?;
            Box::new(move |s| s.chat_query(|v| cr::line_start(v, at)))
        }
        "rootGroup" => {
            let tree = req_integer(a, "tree")?;
            let group = req_integer(a, "group")?;
            Box::new(move |s| s.chat_query(|v| {
                use crate::store::order::{self, List};
                let list = List::roots(tree, group);
                Ok(cr::Js::Obj(vec![("count", cr::Js::Num(order::count(v, list)? as f64)), ("last", order::last(v, list)?.map_or(cr::Js::Null, cr::Js::Big))]))
            }))
        }
        "standin" => {
            let (tree, group) = (req_integer(a, "tree")?, req_integer(a, "group")?);
            Box::new(move |s| {
                s.chat_query(|v| {
                    use crate::store::openings;
                    let held = openings::standin(v, tree, group)?;
                    Ok(held.map_or(cr::Js::Null, cr::Js::Big))
                })
            })
        }
        "openings" => {
            let tree = req_integer(a, "tree")?;
            let cards = integers(a, "cards")?;
            let ids = match a.get::<&Arg>("ids")? {
                Some(_) => integers(a, "ids")?,
                None => Vec::new(),
            };
            let greeting = match opt_integer(a, "greetingCard")? {
                Some(c) => Some((c, req_integer(a, "greetingId")?)),
                None => None,
            };
            let from = opt_integer(a, "from")?.unwrap_or(0);
            let limit = opt_integer(a, "limit")?.unwrap_or(0) as usize;
            Box::new(move |s| s.chat_query(|v| cr::openings(v, tree, &cards, &ids, greeting, from, limit)))
        }
        "dirtyCardIdentities" => {
            Box::new(move |s| s.chat_query(|v| {
                Ok(cr::Js::Arr(crate::store::greeting_index::dirty_identities(v)?.into_iter().map(cr::Js::Big).collect()))
            }))
        }
        "greetingField" => {
            let card = req_integer(a, "card")?;
            let id = req_integer(a, "id")?;
            Box::new(move |s| s.chat_query(|v| {
                crate::store::greeting_index::greeting_field_of(v, card, id).map(|f| f.map_or(cr::Js::Null, |f| cr::Js::Num(f as f64)))
            }))
        }
        "greetingsMatchingText" | "firstMessagesMatchingText" => {
            let card = req_integer(a, "card")?;
            let text = string("text", a.get::<&Arg>("text")?.ok_or_else(|| invalid("text is missing".into()))?)?;
            let first_messages = op == "firstMessagesMatchingText";
            Box::new(move |s| s.chat_query(|v| {
                use crate::store::greeting_index as gi;
                Ok(if first_messages {
                    cr::Js::Arr(gi::matching_first_messages(v, card, &text)?.into_iter().map(|(tree, m)| cr::Js::Obj(vec![("tree", cr::Js::Big(tree)), ("id", cr::Js::Big(m))])).collect())
                } else {
                    cr::Js::Arr(gi::matching_greetings(v, card, &text)?.into_iter().map(|f| cr::Js::Num(f as f64)).collect())
                })
            }))
        }
        "sessions" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| cr::sessions(v, &ids)))
        }
        "sessionInTree" => {
            let (ses, tree) = (req_integer(a, "session")?, req_integer(a, "tree")?);
            Box::new(move |s| {
                s.chat_query(|v| cr::session_in_tree(v, ses, tree))
            })
        }
        "sessionsNamed" => {
            let name = string(
                "name",
                a.get::<&Arg>("name")?
                    .ok_or_else(|| invalid("sessionsNamed: name is missing".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Arr(
                        crate::store::sessions::by_name(v, &name)?
                            .into_iter()
                            .map(cr::Js::Big)
                            .collect(),
                    ))
                })
            })
        }
        "userInTree" => {
            let (user, tree) = (req_integer(a, "user")?, req_integer(a, "tree")?);
            Box::new(move |s| s.chat_query(|v| cr::user_in_tree(v, user, tree)))
        }
        "history" => {
            let (ses, from, limit) = (
                req_integer(a, "session")?,
                opt_integer(a, "from")?.unwrap_or(0),
                limit(a)?,
            );
            Box::new(move |s| {
                s.chat_query(|v| cr::history(v, ses, from, limit))
            })
        }
        "historyStep" => {
            let ses = req_integer(a, "session")?;
            let back: bool = a.get("back")?.unwrap_or(false);
            Box::new(move |s| s.chat_query(|v| cr::history_step(v, ses, back)))
        }
        "draft" => {
            use crate::store::drafts::Owner;
            let owner = match (opt_integer(a, "message")?, opt_integer(a, "tree")?, opt_integer(a, "group")?) {
                (Some(m), None, None) => Owner::Message(m),
                (None, Some(t), None) => Owner::Root(t),
                (None, Some(t), Some(g)) => Owner::Greeting(t, g),
                _ => return Err(invalid("draft read needs message, or tree and optional group".into())),
            };
            Box::new(move |s| s.chat_query(|v| cr::draft(v, owner)))
        }
        "rootGreeting" => {
            let (tree, ses, user) = (req_integer(a, "tree")?, opt_integer(a, "session")?, opt_integer(a, "user")?);
            Box::new(move |s| s.chat_query(|v| cr::root_greeting(v, tree, ses, user)))
        }
        "libraryNamed" => {
            let limit = limit(a)?;
            let on = |list: &str| a.get::<bool>(list).map(|v| v.unwrap_or(false));
            let listed: Vec<_> = library_query::listings(&library_query::Filter {
                characters: on("characters")?,
                personas: on("personas")?,
                histories: on("histories")?,
                ..Default::default()
            })
            .collect();
            let name = string(
                "name",
                a.get::<&Arg>("name")?
                    .ok_or_else(|| invalid("libraryNamed: name is missing".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| cr::library_named(v, &listed, &name, limit))
            })
        }
        "localImportMtimes" => {
            let paths = a
                .get::<Vec<&Arg>>("paths")?
                .ok_or_else(|| invalid("localImportMtimes: paths is missing".into()))?
                .into_iter()
                .map(|v| string("path", v))
                .collect::<Result<Vec<_>>>()?;
            Box::new(move |s| {
                s.chat_query(|v| cr::local_import_mtimes(v, &paths))
            })
        }
        "localImportSkip" => {
            let path = string(
                "path",
                a.get::<&Arg>("path")?
                    .ok_or_else(|| invalid("localImportSkip: path is missing".into()))?,
            )?;
            Box::new(move |s| s.chat_query(|v| cr::local_import_skip(v, &path)))
        }
        "localImportPaths" => {
            let after = match a.get::<&Arg>("after")? {
                Some(v) => Some(string("after", v)?),
                None => None,
            };
            let limit = limit(a)?;
            Box::new(move |s| {
                s.chat_query(|v| cr::local_import_paths(v, after.as_deref(), limit))
            })
        }
        "entityChanges" => {
            let (after, limit) = (opt_integer(a, "after")?.unwrap_or(0), limit(a)?);
            Box::new(move |s| {
                s.chat_query(|v| cr::entity_changes(v, after, limit))
            })
        }
        "messageCount" => {
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| cr::message_count(v, tree, at)))
        }
        "filesNamed" => {
            let (histories, messages) = (integers(a, "histories")?, integers(a, "messages")?);
            Box::new(move |s| s.chat_query(|v| crate::store::message_files::named(v, &histories, &messages)))
        }
        "filesStillNamed" => {
            let files: Vec<Vec<u8>> =
                a.get::<Vec<&Arg>>("files")?.unwrap_or_default().into_iter().map(|f| string("file", f)).collect::<Result<_>>()?;
            Box::new(move |s| s.chat_query(|v| crate::store::message_files::still_named(v, &files)))
        }
        "within" => {
            let (message, at) = (req_integer(a, "message")?, req_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| cr::within(v, message, at)))
        }
        "ids" => {
            let space = req_integer(a, "space")?;
            if space > 2 {
                return Err(invalid(format!("no key space {space}")));
            }
            let keys = byte_list(a, "keys")?;
            Box::new(move |s| {
                s.chat_query(|v| cr::ids_by_keys(v, space as u8, &keys))
            })
        }
        "keyStates" => {
            let space = req_integer(a, "space")?;
            if space > 2 {
                return Err(invalid(format!("no key space {space}")));
            }
            let keys = byte_list(a, "keys")?;
            Box::new(move |s| {
                s.chat_query(|v| cr::key_states(v, space as u8, &keys))
            })
        }
        "nextIds" => Box::new(|s| s.chat_query(cr::next_ids)),
        "bookmarks" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| cr::bookmarks(v, &ids)))
        }
        "treeBookmarks" => {
            let (tree, after, limit) =
                (req_integer(a, "tree")?, opt_integer(a, "after")?, limit(a)?);
            Box::new(move |s| {
                s.chat_query(|v| cr::tree_bookmarks(v, tree, after, limit))
            })
        }
        "treeBookmarksNewest" => {
            let (tree, limit) = (req_integer(a, "tree")?, limit(a)?);
            let before = match a.get::<Vec<&Arg>>("before")? {
                None => None,
                Some(pair) => {
                    let mut it = pair.into_iter();
                    let (Some(tk), Some(b), None) = (it.next(), it.next(), it.next()) else {
                        return Err(invalid("before must be [timeKey, bookmark]".into()));
                    };
                    Some((integer("before", tk)?, integer("before", b)?))
                }
            };
            Box::new(move |s| {
                s.chat_query(|v| cr::tree_bookmarks_newest(v, tree, before, limit))
            })
        }
        "pinnedAbove" => {
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| cr::pinned_above(v, tree, at)))
        }
        // At a message, or at the start of a history.
        "bookmarksAt" => {
            let message = opt_integer(a, "message")?;
            let tree = if message.is_some() { 0 } else { req_integer(a, "tree")? };
            Box::new(move |s| {
                s.chat_query(|v| Ok(cr::Js::Arr(cr::marks_at(v, tree, message)?.into_iter().map(cr::Js::Big).collect())))
            })
        }
        "state" => {
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| cr::state_at(v, tree, at)))
        }
        "stated" => {
            use crate::store::state::Wanted;
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            let every = a.get::<bool>("every")?.unwrap_or(false);
            let wanted = match (a.get::<Vec<&Arg>>("keys")?, a.given("prefix")?) {
                (Some(keys), None) => Wanted::Keys(keys.into_iter().map(field_arg).collect::<Result<_>>()?),
                (None, Some(p)) => Wanted::Prefix(string("prefix", p)?),
                (None, None) => Wanted::All,
                _ => return Err(invalid("stated: give keys or prefix, not both".into())),
            };
            Box::new(move |s| s.chat_query(|v| cr::stated(v, tree, at, &wanted, every)))
        }
        "who" => {
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            Box::new(move |s| s.chat_query(|v| crate::store::who::who_js(v, tree, at)))
        }
        // Messages with a name, picture, tags or favorite mark, at `at` and above, nearest first.
        "describedAbove" => {
            let (tree, at) = (req_integer(a, "tree")?, req_integer(a, "at")?);
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Arr(crate::store::described::above(v, tree, at)?.into_iter().map(cr::Js::Big).collect()))
                })
            })
        }
        // What states `characters` are in and how they hang together with others (`linked`).
        "linkedStates" => {
            let characters = integers(a, "characters")?;
            Box::new(move |s| s.chat_query(|v| crate::store::linked::linked_js(v, &characters)))
        }
        "erased" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| crate::store::who::erased_js(v, &ids)))
        }
        // `described`: those with a name, picture, tags or favorite mark; else those without.
        "matchingStarts" => {
            let described = a.get::<bool>("described")?.unwrap_or(false);
            let mut wanted = Vec::new();
            for v in a.get::<Vec<&Obj>>("state")?.unwrap_or_default() {
                let f = field_arg(v.get::<&Arg>("key")?.ok_or_else(|| invalid("state key is missing".into()))?)?;
                let value = v.get::<&Arg>("value")?.ok_or_else(|| invalid("state value is missing".into()))?;
                wanted.push((f, string("value", value)?));
            }
            Box::new(move |s| s.chat_query(|v| cr::matching_starts(v, &wanted, described)))
        }
        "unused" => {
            let tree = req_integer(a, "tree")?;
            Box::new(move |s| s.chat_query(|v| crate::store::who::unused(v, tree).map(Js::Bool)))
        }
        "bin" => {
            let (after, limit) = (opt_buffer(a, "after")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| crate::store::bin::page(v, after.as_deref(), limit)))
        }
        "binContents" => {
            let thing = |e: &str, m: &str| -> Result<Option<Thing>> {
                Ok(match (opt_integer(a, e)?, opt_integer(a, m)?) {
                    (Some(e), None) => Some(Thing::Entity(e)),
                    (None, Some(m)) => Some(Thing::Line(m)),
                    (None, None) => None,
                    _ => return Err(invalid(format!("binContents: give {e} or {m}, not both"))),
                })
            };
            let item = thing("entity", "message")?
                .ok_or_else(|| invalid("binContents: entity or message is missing".into()))?;
            let (after, limit) = (thing("afterEntity", "afterMessage")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| crate::store::bin::contents(v, item, after, limit)))
        }
        "binnedBelow" => {
            let m = req_integer(a, "message")?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    let lines = crate::store::hidden_lines::below(v, m)?;
                    Ok(cr::Js::Arr(lines.into_iter().map(cr::Js::Big).collect()))
                })
            })
        }
        "stats" => {
            let characters = integers(a, "characters")?;
            Box::new(move |s| s.chat_query(|v| cr::chat_stats(v, &characters)))
        }
        "itemization" => {
            let m = req_integer(a, "message")?;
            Box::new(move |s| s.chat_query(|v| cr::itemization(v, m)))
        }
        "itemized" => {
            let (after, limit) = (opt_integer(a, "after")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| cr::itemized(v, after, limit)))
        }
        "tokenCache" => {
            let (table, identity, hashes) = (
                req_integer(a, "table")?,
                bytes_of(a, "identity")?,
                byte_list(a, "hashes")?,
            );
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Arr(
                        crate::store::token_cache::get(v, table, &identity, &hashes)?
                            .into_iter()
                            .map(|found| match found {
                                Some((used, value)) => cr::Js::Obj(vec![
                                    ("used", cr::Js::Num(used as f64)),
                                    ("value", cr::Js::Bytes(value)),
                                ]),
                                None => cr::Js::Null,
                            })
                            .collect(),
                    ))
                })
            })
        }
        "tokenCacheCount" => {
            let table = req_integer(a, "table")?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Num(
                        crate::store::token_cache::count(v, table)? as f64
                    ))
                })
            })
        }
        "bookmarksNamed" => {
            let tree = req_integer(a, "tree")?;
            let name = string(
                "name",
                a.get::<&Arg>("name")?
                    .ok_or_else(|| invalid("bookmarksNamed: name is missing".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| cr::bookmarks_named(v, tree, &name))
            })
        }
        "subtreeDrops" => {
            let (tree, roots) = (req_integer(a, "tree")?, integers(a, "roots")?);
            let keep = match a.get::<Vec<&Arg>>("keep")? {
                Some(list) => list
                    .into_iter()
                    .map(|v| integer("keep", v))
                    .collect::<Result<Vec<_>>>()?,
                None => Vec::new(),
            };
            let root = a.get::<bool>("root")?.unwrap_or(false);
            Box::new(move |s| {
                s.chat_query(|v| cr::subtree_drops(v, tree, &roots, &keep, root))
            })
        }
        "identities" => {
            let mut probes = Vec::new();
            for p in a.get::<Vec<&Obj>>("probes")?.ok_or_else(|| invalid("probes is missing".into()))? {
                probes.push(identity_probe(p)?);
            }
            Box::new(move |s| {
                s.chat_query(|v| crate::store::identity::identities(v, probes.clone()))
            })
        }
        "sameMessages" => {
            let (tree, parent, identity) = (req_integer(a, "tree")?, opt_integer(a, "parent")?, bytes_of(a, "identity")?);
            Box::new(move |s| {
                s.chat_query(|v| {
                    Ok(cr::Js::Arr(
                        crate::store::identity::same(v, tree, parent, &identity)?
                            .into_iter()
                            .map(cr::Js::Big)
                            .collect(),
                    ))
                })
            })
        }
        "produced" => {
            let ms = integers(a, "messages")?;
            Box::new(move |s| s.chat_query(|v| cr::produced(v, &ms)))
        }
        "activeChanges" => {
            let m = req_integer(a, "message")?;
            Box::new(move |s| s.chat_query(|v| cr::active_changes(v, m)))
        }
        "pendingDelete" => {
            let tree = req_integer(a, "tree")?;
            Box::new(move |s| {
                s.chat_query(|v| Ok(cr::Js::Bool(crate::store::prune::pending_in(v, tree)?)))
            })
        }
        // Groups of ends, latest first: of a history, of the lines of one through message `through`, with `character` in
        // them, or all.
        "ends" => {
            use crate::store::ends::Scope;
            let scope = match (opt_integer(a, "tree")?, opt_integer(a, "through")?, opt_integer(a, "character")?) {
                (None, None, None) => Scope::All,
                (Some(tree), None, None) => Scope::History(tree),
                (Some(tree), Some(m), None) => Scope::Line(tree, m),
                (None, None, Some(c)) => Scope::Character(c),
                _ => return Err(invalid("ends: give tree, tree and through, or character".into())),
            };
            let (before, limit) = (cursor::<3>(a, "before")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| cr::ends(v, scope, before, limit)))
        }
        "endGroup" => {
            let (tree, split) = (req_integer(a, "tree")?, opt_integer(a, "split")?);
            let character = opt_integer(a, "character")?;
            let (before, limit) = (cursor::<2>(a, "before")?, limit(a)?);
            Box::new(move |s| s.chat_query(|v| cr::end_group(v, tree, split, character, before, limit)))
        }
        // How many lines go through a state besides the one that ends at `end`.
        "otherLines" => {
            let (tree, at) = (req_integer(a, "tree")?, opt_integer(a, "at")?);
            let end = opt_integer(a, "end")?;
            Box::new(move |s| {
                s.chat_query(|v| Ok(Js::Num(crate::store::ends::other_lines(v, tree, at, end)? as f64)))
            })
        }
        "sessionsIn" => {
            let tree = req_integer(a, "tree")?;
            Box::new(move |s| s.chat_query(|v| cr::sessions_in(v, tree)))
        }
        "sent" => {
            let (owner, keys) = (req_integer(a, "owner")?, byte_list(a, "keys")?);
            Box::new(move |s| s.chat_query(|v| cr::sent(v, owner, &keys)))
        }
        other => return Err(invalid(format!("no chat read {other}"))),
    };
    Ok(query)
}

fn edge_arg(a: &Obj, name: &str) -> Result<Option<crate::store::places::Edge>> {
    a.given(name)?
        .map(|v| {
            let edge = <&Obj>::of(name, v)?;
            Ok((req_integer(edge, "position")?, req_integer(edge, "place")?))
        })
        .transpose()
}

pub fn world_query(op: &str, a: &Obj) -> Result<TreeQuery> {
    use crate::store::books as b;
    use crate::store::history as h;
    use crate::store::places as p;
    let query: TreeQuery = match op {
        "books" => {
            let after = a
                .given("after")?
                .map(|v| {
                    let last = <&Obj>::of("after", v)?;
                    let name = last.given("name")?.ok_or_else(|| invalid("after has no name".into()))?;
                    Ok((string("name", name)?, req_integer(last, "id")?))
                })
                .transpose()?;
            let limit = req_integer(a, "limit")? as usize;
            Box::new(move |s| {
                s.chat_query(|v| b::books_page(v, after.as_ref().map(|(name, id)| (&name[..], *id)), limit))
            })
        }
        "booksNamed" => {
            let name = string("name", a.given("name")?.ok_or_else(|| invalid("name is missing".into()))?)?;
            Box::new(move |s| s.chat_query(|v| b::named_js(v, &name)))
        }
        "entries" => {
            let (book, after, before, limit) = (
                req_integer(a, "book")?,
                edge_arg(a, "after")?,
                edge_arg(a, "before")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| p::entries_page(v, book, after, before, limit))
            })
        }
        "matching" => {
            let (book, after, limit) =
                (req_integer(a, "book")?, edge_arg(a, "after")?, req_integer(a, "limit")? as usize);
            Box::new(move |s| s.chat_query(|v| crate::store::matching::matching(v, book, after, limit)))
        }
        "places" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| p::places_js(v, &ids)))
        }
        "entryPlaces" => {
            let entries = integers(a, "entries")?;
            Box::new(move |s| s.chat_query(|v| p::entry_places(v, &entries)))
        }
        "entryChangeCount" => {
            let entry = req_integer(a, "entry")?;
            Box::new(move |s| {
                s.chat_query(|v| Ok(Js::Num(h::entry_change_count(v, entry)? as f64)))
            })
        }
        "items" => {
            let (entity, list, after, before, limit) = (
                req_integer(a, "entity")?,
                req_integer(a, "list")?,
                opt_integer(a, "after")?,
                opt_integer(a, "before")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| b::items_page(v, entity, list, after, before, limit))
            })
        }
        "itemPositions" => {
            let (entity, list, items) = (
                req_integer(a, "entity")?,
                req_integer(a, "list")?,
                integers(a, "items")?,
            );
            Box::new(move |s| {
                s.chat_query(|v| b::item_positions(v, entity, list, &items))
            })
        }
        "resolved" => {
            let ids = integers(a, "ids")?;
            Box::new(move |s| s.chat_query(|v| b::resolved(v, &ids)))
        }
        "multiLinks" => {
            let (after, limit) = (opt_integer(a, "after")?, req_integer(a, "limit")? as usize);
            Box::new(move |s| {
                s.chat_query(|v| b::multi_links_page(v, after, limit))
            })
        }
        "numbers" => {
            let book = req_integer(a, "book")?;
            Box::new(move |s| s.chat_query(|v| b::book_numbers(v, book)))
        }
        "linkers" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| b::linkers_page(v, book, after, limit))
            })
        }
        "chatLinks" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| crate::store::state::chat_links_page(v, book, after, limit))
            })
        }
        "choosers" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| crate::store::choices::choosers_page(v, book, after, limit))
            })
        }
        "choices" => {
            let owners = integers(a, "owners")?;
            Box::new(move |s| {
                s.chat_query(|v| crate::store::choices::choices(v, &owners))
            })
        }
        "worldbuildingOverview" | "worldbuildingStep" | "worldbuildingBacklinks" => {
            use crate::store::overview;
            let book = req_integer(a, "book")?;
            let kind = opt_integer(a, "groupBy")?;
            let backlinked_entry = opt_integer(a, "entry")?;
            let text = |name: &str| -> Result<Option<String>> {
                match a.given(name)? {
                    Some(js_value) =>
                    {
                        String::from_utf8(string(name, js_value)?)
                            .map(Some)
                            .map_err(|_| invalid(format!("{name} must be UTF-8 text")))
                    }
                    _ => Ok(None),
                }
            };
            let (columns, rows) = (integers(a, "regionColumns")?, integers(a, "regionRows")?);
            if columns.len() != rows.len() {
                return Err(invalid(
                    "regionColumns and regionRows must have the same length".into(),
                ));
            }
            let regions: Vec<overview::RegionLayout> = columns
                .into_iter()
                .zip(rows)
                .map(|(columns, rows)| overview::RegionLayout { columns, rows })
                .collect();
            if op == "worldbuildingBacklinks" {
                let Some(entry) = backlinked_entry else {
                    return Err(invalid("worldbuildingBacklinks: entry is missing".into()));
                };
                let characters = req_integer(a, "cardTextCharacters")? as usize;
                let (default_end_rank, max_cards) = (req_integer(a, "defaultEndRank")?, req_integer(a, "maxCards")?);
                let mut loaded_ranges = Vec::new();
                for range in a.get::<Vec<&Obj>>("loadedRanges")?.unwrap_or_default() {
                    loaded_ranges.push(overview::LoadedRange {
                        kind: req_integer(range, "kind")?,
                        first_rank: req_integer(range, "firstRank")?,
                        end_rank: req_integer(range, "endRank")?,
                        step_landed_on: match range.given("stepLandedOn")? {
                    Some(js_value) =>
                            {
                                Some(
                                    String::from_utf8(string("stepLandedOn", js_value)?)
                                        .map_err(|_| invalid("stepLandedOn must be UTF-8 text".into()))?,
                                )
                            }
                            _ => None,
                        },
                    });
                }
                Box::new(move |store| {
                    store
                        .chat_query(|view| {
                            let layout = overview::OverviewLayout {
                                regions_by_nesting_level: &regions,
                                card_text_characters: characters,
                            };
                            overview::read_backlinks(view, book, entry, &layout, &loaded_ranges, default_end_rank, max_cards)
                        })
                })
            } else {
                let grouping = match (backlinked_entry, kind) {
                    (None, kind) => overview::Grouping::World { book, kind },
                    (Some(entry), Some(kind)) => overview::Grouping::Backlinks { book, kind, entry },
                    (Some(_), None) => {
                        return Err(invalid("entry requires groupBy".into()));
                    }
                };
                if op == "worldbuildingOverview" {
                    let (first_rank, end_rank, step_landed_on) = (
                        req_integer(a, "firstRank")?,
                        req_integer(a, "endRank")?,
                        text("stepLandedOn")?,
                    );
                    let characters = req_integer(a, "cardTextCharacters")? as usize;
                    let sort = match text("sort")? {
                        None => None,
                        Some(name) => {
                            let sort = crate::store::sorts::Sort::named(&name)
                                .ok_or_else(|| invalid(format!("unknown sort {name}")))?;
                            if !matches!(grouping, overview::Grouping::World { kind: None, .. }) {
                                return Err(invalid("sort requires an ungrouped read (no entry or groupBy)".into()));
                            }
                            Some((sort, a.get::<bool>("descending")?.unwrap_or(false)))
                        }
                    };
                    Box::new(move |store| {
                        store
                            .chat_query(|view| {
                                let layout = overview::OverviewLayout {
                                    regions_by_nesting_level: &regions,
                                    card_text_characters: characters,
                                };
                                if let Some((sort, descending)) = sort {
                                    return overview::read_sorted_overview(
                                        view, book, &layout, sort, descending, first_rank, end_rank,
                                    );
                                }
                                overview::read_overview(
                                    view,
                                    grouping,
                                    &layout,
                                    first_rank,
                                    end_rank,
                                    step_landed_on.as_deref(),
                                )
                            })
                    })
                } else {
                    let from = text("from")?;
                    let by = match a.given("by")? {
                    Some(js_value) =>
                        {
                            Some(signed("by", js_value)?)
                        }
                        _ => None,
                    };
                    let step = match (by, text("to")?.as_deref()) {
                        (Some(steps), None) => overview::OverviewStep::InReadingOrder(steps),
                        (None, Some("parent")) => overview::OverviewStep::ToParent,
                        (None, Some("firstChild")) => overview::OverviewStep::ToFirstChild,
                        _ => {
                            return Err(invalid(
                                "worldbuildingStep needs `by` (integer) or `to` (parent or firstChild)"
                                    .into(),
                            ));
                        }
                    };
                    Box::new(move |store| {
                        store
                            .chat_query(|view| {
                                overview::step_in_reading_order(view, grouping, &regions, from.as_deref(), step)
                            })
                    })
                }
            }
        }
        "worldbuildingRelationEdit" => {
            use crate::store::relations;
            let book = req_integer(a, "book")?;
            let change: Option<String> = a.get("change")?;
            let weak: Option<bool> = a.get("weak")?;
            let change = match change.as_deref() {
                Some("add") => relations::RelationChange::Add {
                    weak: weak.unwrap_or(false),
                },
                Some("move") => relations::RelationChange::Move {
                    new_target: req_integer(a, "newTarget")?,
                },
                Some("remove") => relations::RelationChange::Remove,
                Some("setWeak") => relations::RelationChange::SetWeak(
                    weak.ok_or_else(|| invalid("setWeak: weak is missing".into()))?,
                ),
                _ => return Err(invalid("change must be add, move, remove or setWeak".into())),
            };
            let edit = relations::RelationEdit {
                entry: req_integer(a, "entry")?,
                kind: req_integer(a, "kind")?,
                target: req_integer(a, "target")?,
                change,
                after: opt_integer(a, "after")?,
                before: opt_integer(a, "before")?,
            };
            let over: Option<String> = a.get("over")?;
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        relations::relation_edit(view, book, &edit, over.as_deref().map(str::as_bytes))
                    })
            })
        }
        "worldbuildingUnreachableAmong" => {
            use crate::store::chat_query::Js;
            use crate::store::relations;
            let (book, changed, limit) = (
                req_integer(a, "book")?,
                integers(a, "entries")?,
                req_integer(a, "limit")? as usize,
            );
            let id_text = |entity: u64| Js::Text(entity.to_string().into_bytes());
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        let found = relations::unreachable_among(view, book, &changed, limit)?;
                        Ok(Js::Arr(
                            found
                                .into_iter()
                                .map(|unreachable| {
                                    Js::Obj(vec![
                                        ("entry", id_text(unreachable.entry)),
                                        ("kind", id_text(unreachable.kind)),
                                        (
                                            "entries",
                                            Js::Arr(unreachable.entries.into_iter().map(id_text).collect()),
                                        ),
                                    ])
                                })
                                .collect(),
                        ))
                    })
            })
        }
        "worldbuildingRelationKindRetained" => {
            use crate::store::chat_query::Js;
            use crate::store::relations;
            let (book, kind) = (req_integer(a, "book")?, req_integer(a, "kind")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| Ok(Js::Bool(relations::relation_kind_retained(view, book, kind)?)))
            })
        }
        "worldbuildingRelationKindInUse" => {
            use crate::store::chat_query::Js;
            use crate::store::relations;
            let (book, kind) = (req_integer(a, "book")?, req_integer(a, "kind")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| Ok(Js::Bool(relations::relation_kind_in_use(view, book, kind)?)))
            })
        }
        "worldbuildingSourcesTargeting" | "worldbuildingLiveEntriesOf" => {
            use crate::store::relations;
            let (book, entities) = (req_integer(a, "book")?, integers(a, "entities")?);
            if op == "worldbuildingSourcesTargeting" {
                let limit = req_integer(a, "limit")? as usize;
                Box::new(move |store| {
                    store
                        .chat_query(|view| relations::sources_targeting(view, book, &entities, limit))
                })
            } else {
                Box::new(move |store| {
                    store
                        .chat_query(|view| relations::live_entries_of_world(view, book, &entities))
                })
            }
        }
        "worldbuildingKindMergeRewrites" => {
            use crate::store::relations;
            let (book, merged, into, limit) = (
                req_integer(a, "book")?,
                req_integer(a, "kind")?,
                req_integer(a, "into")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        relations::rewrites_merging_relation_kind(view, book, merged, into, limit)
                    })
            })
        }
        "worldbuildingNameSuggestion" | "worldbuildingNameSuggestionChunk" => {
            use crate::store::name_suggestion;
            let book = req_integer(a, "book")?;
            if op == "worldbuildingNameSuggestion" {
                Box::new(move |store| {
                    store
                        .chat_query(|view| name_suggestion::read_suggestion(view, book))
                })
            } else {
                let limit = req_integer(a, "limit")? as usize;
                Box::new(move |store| {
                    store
                        .chat_query(|view| name_suggestion::job_chunk(view, book, limit))
                })
            }
        }
        "worldbuildingPendingJobs" => {
            use crate::store::relations;
            Box::new(move |store| {
                store
                    .chat_query(relations::pending_worldbuilding_jobs)
            })
        }
        "worldbuildingBulkChunk" => {
            use crate::store::world_bulk::{BulkAction, BulkQuery};
            let book = req_integer(a, "book")?;
            let kind_and_target = || -> Result<(u64, u64)> { Ok((req_integer(a, "kind")?, req_integer(a, "target")?)) };
            let action = match a.get::<String>("action")?.as_deref() {
                Some("delete") => BulkAction::Delete,
                Some("set") => BulkAction::Set,
                Some("moveTo") => {
                    let (kind, target) = kind_and_target()?;
                    BulkAction::MoveTo { kind, target }
                }
                Some("alsoPutIn") => {
                    let (kind, target) = kind_and_target()?;
                    BulkAction::AlsoPutIn { kind, target }
                }
                _ => return Err(invalid("bulk action must be delete, set, moveTo or alsoPutIn".into())),
            };
            let query = BulkQuery {
                book,
                selected: selected_from_js(a, book)?,
                except: integers(a, "except")?.into_iter().collect(),
                cursor: match a.given("cursor")? {
                    Some(v) => Some(
                        String::from_utf8(string("cursor", v)?).map_err(|_| invalid("cursor must be UTF-8 text".into()))?,
                    ),
                    _ => None,
                },
                limit: req_integer(a, "limit")? as usize,
                walk_steps: req_integer(a, "walkSteps")? as usize,
                action,
            };
            Box::new(move |store| store.world_bulk_chunk(&query))
        }
        "worldbuildingSelectionCount" => {
            let book = req_integer(a, "book")?;
            let selected = selected_from_js(a, book)?;
            let except: std::collections::HashSet<u64> = integers(a, "except")?.into_iter().collect();
            let cap = req_integer(a, "cap")? as usize;
            let walk_steps = req_integer(a, "walkSteps")? as usize;
            Box::new(move |store| store.world_selection_count(book, &selected, &except, cap, walk_steps))
        }
        "worldbuildingResults" => {
            use crate::store::world_search::ResultsQuery;
            let book = req_integer(a, "book")?;
            let chips = chips_from_js(a)?;
            let from = match a.given("from")? {
                Some(cursor) => Some(
                    String::from_utf8(string("cursor", cursor)?)
                        .map_err(|_| invalid("cursor must be UTF-8 text".into()))?,
                ),
                _ => None,
            };
            let query = ResultsQuery {
                book,
                grouping_kind: opt_integer(a, "groupBy")?,
                card_text_characters: req_integer(a, "cardTextCharacters")? as usize,
                clauses: clauses_from_js(a, Scope::book(book))?,
                chips,
                from,
                pages: req_integer(a, "pages")? as usize,
                limit: req_integer(a, "limit")? as usize,
                walk_steps: req_integer(a, "walkSteps")? as usize,
            };
            Box::new(move |store| store.world_results(&query))
        }
        "worldbuildingCells" => {
            use crate::store::world_cells::{AxisFilter, CellAsk, CellsQuery, Is};
            use crate::store::world_search::Depth;
            let book = req_integer(a, "book")?;
            let mut cells = Vec::new();
            for cell in a.get::<Vec<&Obj>>("cells")?.unwrap_or_default() {
                let mut filters = Vec::new();
                for filter in cell.get::<Vec<&Obj>>("filters")?.unwrap_or_default() {
                    let is = match filter.get::<String>("is")?.as_deref() {
                        Some("any") => Is::Any,
                        Some("none") => Is::No,
                        Some("directly") => Is::Target(req_integer(filter, "target")?, Depth::Directly),
                        Some("anyDepth") => Is::Target(req_integer(filter, "target")?, Depth::AnyDepth),
                        _ => return Err(invalid("cell filter must be any, none, directly or anyDepth".into())),
                    };
                    filters.push(AxisFilter {
                        kind: req_integer(filter, "kind")?,
                        is,
                    });
                }
                cells.push(CellAsk {
                    filters,
                    limit: req_integer(cell, "limit")? as usize,
                });
            }
            let query = CellsQuery {
                book,
                grouping_kind: opt_integer(a, "groupBy")?,
                card_text_characters: req_integer(a, "cardTextCharacters")? as usize,
                clauses: clauses_from_js(a, Scope::book(book))?,
                chips: chips_from_js(a)?,
                cells,
                count_up_to: req_integer(a, "countUpTo")? as usize,
                walk_steps: req_integer(a, "walkSteps")? as usize,
            };
            Box::new(move |store| store.world_cells(&query))
        }
        "worldbuildingFind" => {
            let (book, limit) = (req_integer(a, "book")?, req_integer(a, "limit")? as usize);
            let clauses = clauses_from_js(a, Scope::book(book))?;
            Box::new(move |store| store.world_find(book, &clauses, limit))
        }
        "worldbuildingRelationsRetained" => {
            use crate::store::relations;
            let (book, entity) = (req_integer(a, "book")?, req_integer(a, "entity")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| relations::relations_retained(view, book, entity))
            })
        }
        "worldbuildingEntry" => {
            let (book, entity) = (req_integer(a, "book")?, req_integer(a, "entry")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| crate::store::entry_page::read_entry(view, book, entity))
            })
        }
        "worldbuildingLabels" => {
            let (book, entities) = (req_integer(a, "book")?, integers(a, "entities")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| crate::store::entry_page::labels(view, book, &entities))
            })
        }
        "worldbuildingPictures" => {
            let (book, entities) = (req_integer(a, "book")?, integers(a, "entities")?);
            Box::new(move |store| {
                store
                    .chat_query(|view| crate::store::entry_page::pictures(view, book, &entities))
            })
        }
        "worldbuildingPositionAfter" => {
            let (book, after) = (req_integer(a, "book")?, opt_integer(a, "after")?);
            let first = a.get::<bool>("first")?.unwrap_or(false);
            Box::new(move |store| {
                store
                    .chat_query(|view| match (first, after) {
                        (true, _) => crate::store::entry_page::position_first(view, book),
                        (false, after) => crate::store::entry_page::position_after(view, book, after),
                    })
            })
        }
        "worldbuildingSorted" => {
            let (book, first_rank, limit) = (
                req_integer(a, "book")?,
                req_integer(a, "firstRank")?,
                req_integer(a, "limit")? as usize,
            );
            let name = a.get::<String>("sort")?.ok_or_else(|| invalid(format!("{op}: sort is missing")))?;
            let sort = crate::store::sorts::Sort::named(&name).ok_or_else(|| invalid(format!("unknown sort {name}")))?;
            let descending = a.get::<bool>("descending")?.unwrap_or(false);
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        let found =
                            crate::store::sorts::from_rank(view, book, sort, descending, first_rank, limit)?;
                        Ok(crate::store::chat_query::Js::Arr(
                            found.into_iter().map(crate::store::chat_query::Js::Big).collect(),
                        ))
                    })
            })
        }
        "worldbuildingRelationOrders" => {
            let (book, limit) = (req_integer(a, "book")?, req_integer(a, "limit")? as usize);
            let after = match opt_integer(a, "afterKind")? {
                Some(kind) => Some((kind, req_integer(a, "afterTarget")?)),
                None => None,
            };
            Box::new(move |store| {
                store
                    .chat_query(|view| crate::store::relations::relation_orders(view, book, after, limit))
            })
        }
        "worldbuildingRelationsOfNewEntry" => {
            let (book, kind, target) = (
                req_integer(a, "book")?,
                req_integer(a, "kind")?,
                req_integer(a, "target")?,
            );
            Box::new(move |store| {
                store
                    .chat_query(|view| {
                        crate::store::relations::relations_of_new_entry(view, book, kind, target)
                    })
            })
        }
        "resolving" => {
            let book = req_integer(a, "book")?;
            Box::new(move |s| s.chat_query(|v| b::resolving_page(v, book)))
        }
        "textLinkCandidates" => {
            let (book, entry, max_reads) = (
                req_integer(a, "book")?,
                req_integer(a, "entry")?,
                req_integer(a, "maxReads")? as usize,
            );
            let texts = a
                .get::<Vec<String>>("texts")?
                .ok_or_else(|| invalid(format!("{op}: texts are missing")))?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    crate::store::references::link_candidates(v, book, entry, &texts, max_reads)
                })
            })
        }
        "worldbuildingKeySuggestions" => {
            let (book, limit) = (req_integer(a, "book")?, req_integer(a, "limit")? as usize);
            let typed = string(
                "typed",
                a.get::<&Arg>("typed")?
                    .ok_or_else(|| invalid(format!("{op}: typed is missing")))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::key_suggestions(v, book, &typed, limit))
            })
        }
        "worldbuildingKeyEntries" => {
            let (book, entry, limit) = (
                req_integer(a, "book")?,
                req_integer(a, "entry")?,
                req_integer(a, "limit")? as usize,
            );
            let key_text = string(
                "key",
                a.get::<&Arg>("key")?
                    .ok_or_else(|| invalid(format!("{op}: key is missing")))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::entries_with_key(v, book, entry, &key_text, limit))
            })
        }
        "mentionCandidates" => {
            use crate::store::references as r;
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            let mut names = Vec::new();
            for name in a
                .get::<Vec<&Obj>>("names")?
                .ok_or_else(|| invalid(format!("{op}: names is missing")))?
            {
                let text = string(
                    "text",
                    name.get::<&Arg>("text")?
                        .ok_or_else(|| invalid("name text is missing".into()))?,
                )?;
                let regex_flags = name.get::<String>("regexFlags")?;
                names.push(r::MentionName { text, regex_flags });
            }
            Box::new(move |s| {
                s.chat_query(|v| r::mention_candidates(v, book, &names, after, limit))
            })
        }
        "entryTexts" => {
            let (book, entries) = (req_integer(a, "book")?, integers(a, "entries")?);
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::entry_texts(v, book, &entries))
            })
        }
        "bookStats" => {
            let (book, entries) = (req_integer(a, "book")?, integers(a, "entries")?);
            Box::new(move |s| {
                s.chat_query(|v| crate::store::references::stats(v, book, &entries))
            })
        }
        "history" => {
            let (entity, before, limit) = (
                req_integer(a, "entity")?,
                opt_integer(a, "before")?,
                req_integer(a, "limit")? as usize,
            );
            let slot = match a.given("field")? {
                    Some(v) => {
                    Some(field_arg(v)?)
                }
                _ => None,
            };
            Box::new(move |s| {
                s.chat_query(|v| h::history_page(v, entity, slot.as_ref(), before, limit))
            })
        }
        "historyValue" => {
            let (entity, id) = (req_integer(a, "entity")?, req_integer(a, "id")?);
            let f = field_arg(
                a.get::<&Arg>("field")?
                    .ok_or_else(|| invalid("historyValue: field is missing".into()))?,
            )?;
            Box::new(move |s| {
                s.chat_query(|v| h::history_value(v, entity, &f, id))
            })
        }
        "entryChangesSince" => {
            let (entity, since) = (req_integer(a, "entity")?, req_integer(a, "since")?);
            let session = opt_integer(a, "session")?;
            Box::new(move |s| {
                s.chat_query(|v| h::changes_since(v, entity, since, session))
            })
        }
        "deletedIn" => {
            let (book, set) = (req_integer(a, "book")?, req_integer(a, "set")?);
            let limit = req_integer(a, "limit")? as usize;
            Box::new(move |s| s.chat_query(|v| h::deleted_in(v, book, set, limit)))
        }
        "lastChanges" => {
            let entities = integers(a, "entities")?;
            Box::new(move |s| {
                s.chat_query(|v| {
                    let mut out = Vec::with_capacity(entities.len());
                    for &e in &entities {
                        out.push(crate::store::chat_query::Js::Big(h::last_change(v, e)?));
                    }
                    Ok(crate::store::chat_query::Js::Arr(out))
                })
            })
        }
        "historyFields" => {
            let (entity, limit) = (req_integer(a, "entity")?, req_integer(a, "limit")? as usize);
            let after = match a.get::<&Arg>("after")? {
                Some(Arg::Null) => Some(None),
                Some(v) => Some(Some(field_arg(v)?)),
                None => None,
            };
            Box::new(move |s| {
                s.chat_query(|v| h::history_fields(v, entity, after.clone(), limit))
            })
        }
        "deleted" => {
            let (book, after, limit) = (
                req_integer(a, "book")?,
                opt_integer(a, "after")?,
                req_integer(a, "limit")? as usize,
            );
            Box::new(move |s| {
                s.chat_query(|v| h::deleted_page(v, book, after, limit))
            })
        }
        other => return Err(invalid(format!("no world read {other}"))),
    };
    Ok(query)
}
