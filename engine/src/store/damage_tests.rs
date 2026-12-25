use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;

use super::damage::BatchItem;
use super::kinds::Cur;
use super::*;
use crate::log::DamagedFile;

fn temp_dir(name: &str) -> PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = st_test_run_root::run_root().join(format!(
        "st-engine-damage-{}-{name}-{}",
        std::process::id(),
        N.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = fs::remove_dir_all(&dir);
    dir
}

const SMALL: StoreConfig = StoreConfig {
    log: log::Config {
        block_size: 256,
        file_target: 4096,
    },
    ks: KsConfig {
        log_bytes: 8 << 10,
        fan_in: 3,
        block_size: 256,
        max_frozen: 1,
    },
    live_fraction: 0.5,
    relocate_bytes: 1024,
};

/// Never flushed before it's closed, so all of its log is replayed after a crash.
const UNFLUSHED: StoreConfig = StoreConfig {
    ks: KsConfig {
        log_bytes: 16 << 20,
        ..SMALL.ks
    },
    ..SMALL
};

const FIELD: FieldRef = FieldRef::Code(1);
const CARDS: u64 = 100;

fn rec(kind: &str, values: Vec<Value>) -> Record {
    Record::new(kind_by_name(kind).unwrap(), values).unwrap()
}

fn card_text(e: u64) -> Vec<u8> {
    format!("card {e} {}", "x".repeat(300)).into_bytes()
}

fn create(e: u64) -> Record {
    let key = format!("card-{e}").into_bytes();
    rec(
        "entityCreate",
        vec![Value::Id(e), Value::UInt(0), Value::Text(key), Value::F64(1.0)],
    )
}

fn set_text(e: u64, t: Vec<u8>) -> Record {
    rec(
        "textValue",
        vec![
            Value::Sel(0, e),
            Value::Field(FIELD),
            Value::Text(t),
            Value::Absent,
            Value::Absent,
        ],
    )
}

const CHAT: u64 = 9_000_000;

fn message(m: u64) -> Record {
    rec(
        "messageAppend",
        vec![
            Value::Id(m),
            if m == 1 { Value::Absent } else { Value::Id(m - 1) },
            Value::Id(CHAT),
            Value::Id(1),
            Value::Absent,
            Value::Time(1_700_000_000_000 + m as i64),
            Value::Text(card_text(m)),
            Value::UInt(0),
            Value::Absent,
            Value::Id(1),
            Value::Absent,
        ],
    )
}

fn open(dir: &Path, cfg: StoreConfig) -> Store {
    Store::open_in(dir, cfg, small_pool()).unwrap()
}

fn small_pool() -> Arc<Pool> {
    Pool::new(16 << 20, 64 << 10, 4, 1, 2, 2)
}

fn filled(dir: &Path, cfg: StoreConfig) -> Store {
    let s = open(dir, cfg);
    for e in 1..=CARDS {
        s.commit_wait_current(vec![create(e), set_text(e, card_text(e))])
            .unwrap();
    }
    s
}

fn text_at(s: &Store, e: u64) -> u64 {
    s.derived(|v| {
        let head = v.get(&key::field(key::HEAD, e, &FIELD))?.unwrap();
        match Cur::parse(&head)? {
            Cur::Text(h) => Ok(h.full.pos),
            _ => panic!("card {e} has no text"),
        }
    })
    .unwrap()
}

fn read_text(s: &Store, e: u64) -> StoreResult<Vec<u8>> {
    s.text(e, &FIELD).map(Option::unwrap)
}

fn offset_of(pos: u64) -> u64 {
    pos & ((1 << log::FILE_SHIFT) - 1)
}

fn flip(path: &Path, at: u64, mask: u8) {
    let mut bytes = fs::read(path).unwrap();
    bytes[at as usize] ^= mask;
    fs::write(path, bytes).unwrap();
}

/// Deletes what damage could be repaired from.
fn unprotect(s: &Store) {
    s.inner.check_act.wait_idle();
    s.inner.protect_act.wait_idle();
    let dir = &s.inner.dir;
    for n in [names(dir, "parity-"), names(dir, "copy-")].concat() {
        fs::remove_file(dir.join(n)).unwrap();
    }
}

/// Turns an `x` well inside the text of the record at `pos` into a `y`, beyond repair, and gives the block it is in.
fn damage_text(s: &Store, pos: u64) -> u64 {
    unprotect(s);
    let at = offset_of(pos) + 200;
    let path = s.log().file_path(file_of(pos));
    assert_eq!(fs::read(&path).unwrap()[at as usize], b'x');
    flip(&path, at, 1);
    s.log().forget_records();
    at / 256 * 256
}

fn sums_path(s: &Store, file: u64) -> PathBuf {
    let path = s.log().file_path(file);
    let name = path.file_name().unwrap().to_str().unwrap();
    path.with_file_name(name.replace("log-", "sums-").replace(".blk", ".crc"))
}

fn names(dir: &Path, prefix: &str) -> Vec<String> {
    let mut all: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| n.starts_with(prefix))
        .collect();
    all.sort();
    all
}

fn drop_sums(dir: &Path) {
    for n in names(dir, "sums-") {
        fs::remove_file(dir.join(n)).unwrap();
    }
}

fn assert_damaged<T: std::fmt::Debug>(result: StoreResult<T>, s: &Store, file: u64, offset: u64) {
    let name = s.log().file_name(file);
    match result {
        Err(StoreError::Log(LogError::Damaged { file, offset: at })) => {
            assert_eq!((file, at), (name, offset));
        }
        other => panic!("expected damage in {name} at {offset}, got {other:?}"),
    }
}

fn wait_checked(s: &Store) {
    s.wait_ready().unwrap();
    s.inner.check_act.kick();
    s.inner.check_act.wait_idle();
}

/// A store without its checksum files and what could repair it, one text of its first files damaged.
fn damaged_unchecked(dir: &Path) -> (u64, u64) {
    let s = filled(dir, SMALL);
    let pos = text_at(&s, 10);
    s.close();
    damage_text(&s, pos);
    drop(s);
    drop_sums(dir);
    (10, pos)
}

#[test]
fn every_finished_file_gets_its_checksums() {
    let dir = temp_dir("sums");
    let s = filled(&dir, SMALL);
    s.close();
    let logs = names(&dir, "log-");
    let expected: Vec<String> = logs[..logs.len() - 1]
        .iter()
        .map(|n| n.replace("log-", "sums-").replace(".blk", ".crc"))
        .collect();
    assert!(expected.len() > 5);
    assert_eq!(names(&dir, "sums-"), expected);
    let contents = |dir: &Path| -> Vec<Vec<u8>> {
        let names = names(dir, "sums-");
        names.iter().map(|n| fs::read(dir.join(n)).unwrap()).collect()
    };
    let written = contents(&dir);
    drop(s);
    drop_sums(&dir);
    let s = open(&dir, SMALL);
    wait_checked(&s);
    assert_eq!(written, contents(&dir), "from a full check, not from the writes");
    assert_eq!(s.damaged_log_files(), []);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_bulk_load_gets_its_checksums() {
    let dir = temp_dir("bulk");
    let s = open(&dir, SMALL);
    let mut l = s.loader().unwrap();
    let recs = (1..=CARDS).flat_map(|e| [create(e), set_text(e, card_text(e))]);
    l.add(recs.collect::<Vec<_>>()).unwrap();
    l.finish().unwrap();
    let pos = text_at(&s, 10);
    assert_eq!(read_text(&s, 10).unwrap(), card_text(10));
    let block = damage_text(&s, pos);
    assert_damaged(read_text(&s, 10), &s, file_of(pos), block);
    s.commit_wait_current(vec![set_text(200, card_text(200))]).unwrap();
    assert_eq!(read_text(&s, 200).unwrap(), card_text(200));
    s.close();
    assert_eq!(names(&dir, "sums-").len(), names(&dir, "log-").len() - 1);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn damage_after_the_check_loses_only_its_block() {
    let dir = temp_dir("after");
    let s = filled(&dir, SMALL);
    let pos = text_at(&s, 10);
    let neighbors: Vec<u64> = (1..=CARDS)
        .filter(|e| *e != 10 && file_of(text_at(&s, *e)) == file_of(pos))
        .collect();
    assert!(neighbors.len() > 3);
    s.close();
    let block = damage_text(&s, pos);
    drop(s);
    let s = open(&dir, SMALL);
    assert_damaged(read_text(&s, 10), &s, file_of(pos), block);
    assert_damaged(s.read(pos), &s, file_of(pos), block);
    assert_damaged(s.feed(pos, 5), &s, file_of(pos), block);
    for e in neighbors {
        assert_eq!(read_text(&s, e).unwrap(), card_text(e));
    }
    let found = DamagedFile {
        file: s.log().file_name(file_of(pos)),
        records: None,
        at_least: false,
        offsets: vec![block],
    };
    assert_eq!(s.damaged_log_files(), [found]);
    assert!(!s.is_unverified(pos).unwrap());
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn damage_in_the_growing_file_is_found() {
    let dir = temp_dir("growing");
    let s = filled(&dir, SMALL);
    let last = file_of(s.durable_end() - 1);
    let in_last = |s: &Store| (1..=CARDS).rev().find(|e| file_of(text_at(s, *e)) == last);
    let (e, pos) = in_last(&s).map(|e| (e, text_at(&s, e))).expect("a text in the last file");
    let block = damage_text(&s, pos);
    assert_damaged(read_text(&s, e), &s, last, block);
    assert_eq!(read_text(&s, 1).unwrap(), card_text(1));
    s.commit_wait_current(vec![set_text(200, card_text(200))]).unwrap();
    assert_eq!(read_text(&s, 200).unwrap(), card_text(200));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn damage_before_the_check_stays_readable_and_known() {
    let dir = temp_dir("before");
    let (e, pos) = damaged_unchecked(&dir);
    let file = file_of(pos);
    let s = open(&dir, SMALL);
    wait_checked(&s);
    let (mut records, mut from) = (0, log::position(file, 0));
    while file_of(from) == file {
        let (batch, next) = s.log().iterate_file(from, 256).unwrap();
        records += batch.len() as u64;
        from = next;
    }
    let found = DamagedFile {
        file: s.log().file_name(file),
        records: Some(records),
        at_least: false,
        offsets: Vec::new(),
    };
    assert_eq!(s.damaged_log_files(), [found.clone()]);
    let wrong = read_text(&s, e).unwrap();
    assert_ne!(wrong, card_text(e));
    assert!(s.is_unverified(pos).unwrap());
    let sums = fs::read(sums_path(&s, file)).unwrap();
    drop(s);

    let s = open(&dir, SMALL);
    assert_eq!(read_text(&s, e).unwrap(), wrong);
    assert_eq!(s.damaged_log_files(), [found]);
    assert_eq!(fs::read(sums_path(&s, file)).unwrap(), sums);
    s.close();

    let block = damage_text(&s, pos + 1);
    drop(s);
    let s = open(&dir, SMALL);
    assert_damaged(read_text(&s, e), &s, file, block);
    for other in (1..=CARDS).filter(|o| *o != e && file_of(text_at(&s, *o)) == file) {
        assert_eq!(read_text(&s, other).unwrap(), card_text(other));
    }
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn undecodable_records_of_an_unverified_file_are_errors() {
    let dir = temp_dir("undecodable");
    let (e, pos) = damaged_unchecked(&dir);
    let s = open(&dir, SMALL);
    let path = s.log().file_path(file_of(pos));
    drop(s);
    let mut bytes = fs::read(&path).unwrap();
    bytes[offset_of(pos) as usize] = 0xff;
    bytes[offset_of(pos) as usize + 1] = 0xff;
    fs::write(&path, bytes).unwrap();
    drop_sums(&dir);
    let s = open(&dir, SMALL);
    assert_damaged(read_text(&s, e), &s, file_of(pos), offset_of(pos));
    let found = &s.damaged_log_files()[0];
    assert!(found.at_least && found.records.is_some(), "{found:?}");
    assert_eq!(read_text(&s, 90).unwrap(), card_text(90));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_panic_over_an_unverified_record_is_an_error() {
    let dir = temp_dir("panic");
    let (_, pos) = damaged_unchecked(&dir);
    let s = open(&dir, SMALL);
    let read: StoreResult<()> = s.derived(|v| {
        v.record(pos)?;
        unreachable!("another kind than the one looked for")
    });
    assert_damaged(read, &s, file_of(pos), offset_of(pos));
    assert_eq!(read_text(&s, 90).unwrap(), card_text(90));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn invalid_checksum_files_are_made_again_from_a_full_check() {
    let dir = temp_dir("invalid");
    let s = filled(&dir, SMALL);
    let pos = text_at(&s, 10);
    s.close();
    let path = sums_path(&s, file_of(pos));
    let other = fs::read(sums_path(&s, file_of(pos) + 1)).unwrap();
    drop(s);
    let good = fs::read(&path).unwrap();
    let mut flipped = good.clone();
    flipped[60] ^= 4;
    let mut newer = good.clone();
    newer[8] = 2;
    let end = newer.len() - 4;
    let crc = crc32c::crc32c(&newer[..end]).to_le_bytes();
    newer[end..].copy_from_slice(&crc);
    let bad = [
        None,
        Some(Vec::new()),
        Some(good[..good.len() / 2].to_vec()),
        Some(flipped),
        Some(other),
        Some(newer),
    ];
    let put = |bad: &Option<Vec<u8>>| match bad {
        Some(b) => fs::write(&path, b).unwrap(),
        None => fs::remove_file(&path).unwrap(),
    };
    for (i, b) in bad.iter().enumerate() {
        put(b);
        let s = open(&dir, SMALL);
        assert_eq!(read_text(&s, 10).unwrap(), card_text(10));
        wait_checked(&s);
        assert_eq!(fs::read(&path).unwrap(), good, "case {i}");
        assert_eq!(s.damaged_log_files(), []);
        s.close();
        if i + 1 == bad.len() {
            damage_text(&s, pos);
        }
    }
    for (i, b) in bad.iter().enumerate() {
        put(b);
        let s = open(&dir, SMALL);
        wait_checked(&s);
        assert!(s.is_unverified(pos).unwrap(), "case {i} took damaged bytes for good");
    }
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn leftover_checksum_files_are_removed() {
    let dir = temp_dir("leftover");
    let s = filled(&dir, SMALL);
    s.close();
    let kept = names(&dir, "sums-");
    let tail = sums_path(&s, file_of(s.durable_end() - 1));
    let gone = sums_path(&s, 5000);
    drop(s);
    let torn = dir.join(kept[0].replace(".crc", ".tmp"));
    for p in [&gone, &torn, &tail] {
        fs::write(p, b"x").unwrap();
    }
    let s = open(&dir, SMALL);
    wait_checked(&s);
    assert!(!tail.exists());
    assert_eq!(names(&dir, "sums-"), kept);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

fn commit_soon_dead(s: &Store) {
    for i in 0..30 {
        let favs = (0..300).map(|e| rec("fav", vec![Value::Id(e % 5 + 1), Value::Bit(i % 2 == 0)]));
        s.commit_wait_current(favs.collect()).unwrap();
    }
}

/// Records that are soon replaced, and among them the text of card 10, none cleaned yet. Gives the text's position.
fn mostly_dead(dir: &Path) -> (Store, u64) {
    let s = open(dir, SMALL);
    s.inner.clean.lock().unwrap().stop = true;
    s.commit_wait_current(vec![set_text(10, card_text(10))])
        .unwrap();
    commit_soon_dead(&s);
    let pos = text_at(&s, 10);
    s.close();
    (s, pos)
}

fn clean_all(s: &Store) {
    commit_soon_dead(s);
    s.inner.ks.freeze_at(s.durable_end());
    s.inner.ks.wait_flushed().unwrap();
    for _ in 0..10 {
        s.clean().unwrap();
        s.inner.ks.freeze_at(s.durable_end());
        s.inner.ks.wait_flushed().unwrap();
    }
}

#[test]
fn cleaning_copies_an_undamaged_text() {
    let dir = temp_dir("clean-good");
    let (s, pos) = mostly_dead(&dir);
    drop(s);
    let s = open(&dir, SMALL);
    clean_all(&s);
    assert!(!s.log().file_path(file_of(pos)).exists());
    assert_ne!(text_at(&s, 10), pos);
    assert_eq!(read_text(&s, 10).unwrap(), card_text(10));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn cleaning_keeps_a_file_damaged_after_its_check() {
    let dir = temp_dir("clean-after");
    let (s, pos) = mostly_dead(&dir);
    let file = file_of(pos);
    let block = damage_text(&s, pos);
    drop(s);
    let before = fs::read(dir.join(log::file_name(&SMALL.log, file))).unwrap();
    let s = open(&dir, SMALL);
    clean_all(&s);
    assert!(s.stats().cleaned_files > 2, "{:?}", s.stats());
    assert_eq!(fs::read(s.log().file_path(file)).unwrap(), before);
    assert_eq!(text_at(&s, 10), pos, "the damaged record wasn't copied");
    assert_damaged(read_text(&s, 10), &s, file, block);
    s.close();
    let logs = names(&dir, "log-");
    for n in names(&dir, "sums-") {
        assert!(logs.contains(&n.replace("sums-", "log-").replace(".crc", ".blk")));
    }
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn cleaning_gives_up_on_a_file_whose_records_cant_be_copied() {
    let dir = temp_dir("clean-fails");
    let (s, pos) = mostly_dead(&dir);
    drop(s);
    let s = open(&dir, SMALL);
    // Before the opening's own cleaning gets to the file.
    s.inner.clean.lock().unwrap().stop = true;
    s.wait_ready().unwrap();
    s.clean().unwrap();
    let file = file_of(pos);
    {
        let mut c = s.inner.clean.lock().unwrap();
        (c.file, c.relocating, c.stop) = (Some((file, pos)), true, false);
    }
    s.inner.relocated()(Err(StoreError::Entry("made up".into())));
    clean_all(&s);
    assert!(s.log().file_path(file).exists());
    assert!(s.stats().cleaned_files > 2, "{:?}", s.stats());
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn cleaning_keeps_a_file_damaged_before_its_check() {
    let dir = temp_dir("clean-before");
    let (s, pos) = mostly_dead(&dir);
    let file = file_of(pos);
    damage_text(&s, pos);
    drop(s);
    drop_sums(&dir);
    let before = fs::read(dir.join(log::file_name(&SMALL.log, file))).unwrap();
    let s = open(&dir, SMALL);
    let wrong = read_text(&s, 10).unwrap();
    clean_all(&s);
    assert!(s.stats().cleaned_files > 2, "{:?}", s.stats());
    assert_eq!(fs::read(s.log().file_path(file)).unwrap(), before);
    assert_eq!(text_at(&s, 10), pos, "the unverified record wasn't copied");
    assert_eq!(read_text(&s, 10).unwrap(), wrong);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_batch_gives_damage_per_card() {
    let dir = temp_dir("batch");
    let s = filled(&dir, SMALL);
    let pos = text_at(&s, 10);
    let created = s
        .derived(|v| {
            let b = v.get(&key::id(key::ENTITY, 20))?.unwrap();
            Ok(library::parse_host(&b)?.0.pos)
        })
        .unwrap();
    s.close();
    let block = damage_text(&s, pos);
    flip(
        &s.log().file_path(file_of(created)),
        offset_of(created) + 3,
        1,
    );
    drop(s);
    let s = open(&dir, SMALL);
    let ids: Vec<u64> = (1..=50).collect();
    let only = library_query::Only {
        fields: vec![FIELD],
        lists: Vec::new(),
    };
    for only in [None, Some(&only)] {
        let got = s.library_entities_with(&ids, only).unwrap();
        assert_eq!(got.len(), ids.len());
        let mut whole = 0;
        for (e, item) in ids.iter().zip(got) {
            match item {
                BatchItem::Read(card) => {
                    let card = card.unwrap();
                    assert_eq!(card.id, *e);
                    assert_eq!(card.values, [(FIELD, library_query::Stored::Text(card_text(*e)))]);
                    whole += 1;
                }
                BatchItem::Damaged { id, .. } => assert_eq!(id, *e),
                other => panic!("card {e}: {other:?}"),
            }
        }
        assert!((40..=48).contains(&whole), "{whole}");
        let one = s.library_entities_with(&[10], only).unwrap().pop().unwrap();
        let name = s.log().file_name(file_of(pos));
        assert!(
            matches!(&one, BatchItem::Damaged { id: 10, file, offset } if *file == name && *offset == block),
            "{one:?}"
        );
    }
    let keys = s.library_keys(&ids).unwrap();
    assert!(matches!(&keys[19], BatchItem::Damaged { id: 20, .. }), "{:?}", keys[19]);
    assert!(matches!(&keys[40], BatchItem::Read(Some(_))));
    assert_damaged(s.library_entities(&ids), &s, file_of(pos), block);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_batch_marks_unverified_cards() {
    let dir = temp_dir("batch-unverified");
    let (_, pos) = damaged_unchecked(&dir);
    let s = open(&dir, SMALL);
    let ids: Vec<u64> = (1..=CARDS).collect();
    for (e, item) in ids.iter().zip(s.library_entities_with(&ids, None).unwrap()) {
        let in_file = file_of(text_at(&s, *e)) == file_of(pos);
        match item {
            BatchItem::Unverified(Some(card)) => assert_eq!(card.id, *e),
            BatchItem::Read(Some(_)) => assert!(!in_file, "card {e}"),
            other => panic!("card {e}: {other:?}"),
        }
    }
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_batch_gives_damage_per_message() {
    use super::chat_query::{Js, messages};
    let dir = temp_dir("messages");
    let s = super::bin_tests::with_histories(open(&dir, SMALL), [CHAT]);
    let user = Value::Sel(chat::KEYED_USER, 1);
    s.commit_wait_current(vec![rec("keyMap", vec![user, Value::Bytes(b"user-1".to_vec())])])
        .unwrap();
    for m in 1..=50 {
        s.commit_wait_current(vec![message(m)]).unwrap();
    }
    let pos = s
        .derived(|v| Ok(chat::message_entry(v, 10)?.unwrap().0.pos))
        .unwrap();
    s.close();
    let block = damage_text(&s, pos);
    drop(s);
    let s = open(&dir, SMALL);
    let ids: Vec<u64> = (1..=50).collect();
    let Js::Arr(got) = s.derived(|v| messages(v, &ids)).unwrap() else {
        panic!("not a list")
    };
    assert_eq!(got.len(), 50);
    let Js::Obj(mut damaged) = super::damage::damaged_js(10, s.log().file_name(file_of(pos)), block) else {
        panic!("not an object")
    };
    damaged.extend([("owner", Js::Big(CHAT)), ("parent", Js::Big(9)), ("replies", Js::Num(1.0))]);
    assert_eq!(got[9], Js::Obj(damaged));
    assert_eq!(s.derived(|v| chat::path_to(v, Some(10))).unwrap(), (1..=10).collect::<Vec<_>>());
    let whole = got.iter().filter(|m| match m {
        Js::Obj(fields) => fields.iter().any(|(k, _)| *k == "texts"),
        _ => false,
    });
    assert!(whole.count() >= 47);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_change_that_needs_a_damaged_text_is_refused() {
    let dir = temp_dir("edit");
    let s = filled(&dir, SMALL);
    let pos = text_at(&s, 10);
    s.close();
    let block = damage_text(&s, pos);
    drop(s);
    let s = open(&dir, SMALL);
    let edit = rec(
        "textEdit",
        vec![
            Value::Sel(0, 10),
            Value::Field(FIELD),
            Value::UInt(0),
            Value::UInt(0),
            Value::Text(b"new ".to_vec()),
            Value::Absent,
            Value::Absent,
        ],
    );
    for change in [edit, set_text(10, card_text(11))] {
        let refused = s.commit_wait_current(vec![change]);
        assert_damaged(refused, &s, file_of(pos), block);
    }
    assert_damaged(read_text(&s, 10), &s, file_of(pos), block);
    s.commit_wait_current(vec![set_text(11, card_text(12))]).unwrap();
    assert_eq!(read_text(&s, 11).unwrap(), card_text(12));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn damage_in_data_to_replay_refuses_to_open() {
    for checked in [false, true] {
        let dir = temp_dir("replay");
        let s = filled(&dir, UNFLUSHED);
        let pos = text_at(&s, 10);
        wait_checked(&s);
        s.abandon();
        let block = damage_text(&s, pos);
        let name = s.log().file_name(file_of(pos));
        std::mem::forget(s);
        if !checked {
            drop_sums(&dir);
        }
        let s = open(&dir, UNFLUSHED);
        let why = s.wait_ready().unwrap_err().to_string();
        assert!(why.contains(&format!("{name} is damaged at byte ")), "{why}");
        let at: u64 = why.split("at byte ").nth(1).unwrap().split(':').next().unwrap().parse().unwrap();
        assert!(at <= block + 255 && at + 512 > block, "{why}: damage in block {block}");
        assert!(s.commit_wait_current(vec![set_text(1, card_text(1))]).is_err());
        drop(s);
        fs::remove_dir_all(&dir).unwrap();
    }
}

/// Like `damage_text`, but leaves what it can be repaired from.
fn damage_text_repairably(s: &Store, pos: u64) {
    let at = offset_of(pos) + 200;
    let path = s.log().file_path(file_of(pos));
    assert_eq!(fs::read(&path).unwrap()[at as usize], b'x');
    flip(&path, at, 1);
}

fn assert_repaired(s: &Store, files: &[u64]) {
    let repaired = s.repaired_log_files();
    let names: Vec<String> = files.iter().map(|f| s.log().file_name(*f)).collect();
    assert_eq!(repaired.iter().map(|r| r.file.clone()).collect::<Vec<_>>(), names);
    assert!(repaired.iter().all(|r| r.written && r.blocks > 0), "{repaired:?}");
    assert_eq!(s.damaged_log_files(), []);
}

#[test]
fn damaged_texts_are_repaired_in_all_log_files() {
    let dir = temp_dir("repair");
    let s = filled(&dir, SMALL);
    let files: std::collections::BTreeMap<u64, u64> =
        (1..=CARDS).map(|e| text_at(&s, e)).map(|pos| (file_of(pos), pos)).collect();
    wait_checked(&s);
    s.close();
    assert_eq!(names(&dir, "parity-").len(), names(&dir, "log-").len() - 1);
    assert_eq!(names(&dir, "copy-").len(), 1);
    let before: Vec<Vec<u8>> = files.keys().map(|f| fs::read(s.log().file_path(*f)).unwrap()).collect();
    for pos in files.values() {
        damage_text_repairably(&s, *pos);
    }
    drop(s);
    let s = open(&dir, SMALL);
    for e in 1..=CARDS {
        assert_eq!(read_text(&s, e).unwrap(), card_text(e));
    }
    assert_repaired(&s, &files.keys().copied().collect::<Vec<_>>());
    s.close();
    let after: Vec<Vec<u8>> = files.keys().map(|f| fs::read(s.log().file_path(*f)).unwrap()).collect();
    assert!(before == after, "not written back");
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn missing_extra_blocks_are_made_in_the_background() {
    let dir = temp_dir("unprotected");
    let s = filled(&dir, SMALL);
    let pos = text_at(&s, 10);
    wait_checked(&s);
    s.close();
    let expected = names(&dir, "parity-");
    unprotect(&s);
    drop(s);
    let s = open(&dir, SMALL);
    wait_checked(&s);
    s.inner.protect_act.wait_idle();
    assert_eq!(names(&dir, "parity-"), expected);
    assert_eq!(names(&dir, "copy-").len(), 1);
    damage_text_repairably(&s, pos);
    assert_eq!(read_text(&s, 10).unwrap(), card_text(10));
    assert_repaired(&s, &[file_of(pos)]);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn damage_in_data_to_replay_is_repaired() {
    let dir = temp_dir("replay-repair");
    let s = filled(&dir, UNFLUSHED);
    let positions = [text_at(&s, 10), text_at(&s, CARDS)];
    wait_checked(&s);
    s.abandon();
    for pos in positions {
        damage_text_repairably(&s, pos);
    }
    drop(s);
    let s = open(&dir, UNFLUSHED);
    s.wait_ready().unwrap();
    for e in 1..=CARDS {
        assert_eq!(read_text(&s, e).unwrap(), card_text(e));
    }
    assert_repaired(&s, &positions.map(file_of));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn cleaning_repairs_a_file_and_removes_all_that_belongs_to_it() {
    let dir = temp_dir("clean-repair");
    let (s, pos) = mostly_dead(&dir);
    damage_text_repairably(&s, pos);
    drop(s);
    let s = open(&dir, SMALL);
    clean_all(&s);
    wait_checked(&s);
    assert!(!s.log().file_path(file_of(pos)).exists());
    assert_eq!(read_text(&s, 10).unwrap(), card_text(10));
    assert_repaired(&s, &[file_of(pos)]);
    s.close();
    let logs = names(&dir, "log-");
    let protected: Vec<String> = logs[..logs.len() - 1]
        .iter()
        .map(|n| n.replace("log-", "parity-").replace(".blk", ".ecc"))
        .collect();
    assert_eq!(names(&dir, "parity-"), protected);
    assert_eq!(names(&dir, "copy-").len(), 1);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_bulk_load_is_protected() {
    let dir = temp_dir("bulk-repair");
    let s = open(&dir, SMALL);
    let mut l = s.loader().unwrap();
    let recs = (1..=CARDS).flat_map(|e| [create(e), set_text(e, card_text(e))]);
    l.add(recs.collect::<Vec<_>>()).unwrap();
    l.finish().unwrap();
    wait_checked(&s);
    s.inner.protect_act.wait_idle();
    let positions = [text_at(&s, 10), text_at(&s, CARDS)];
    for (pos, e) in positions.into_iter().zip([10, CARDS]) {
        damage_text_repairably(&s, pos);
        assert_eq!(read_text(&s, e).unwrap(), card_text(e));
    }
    assert_repaired(&s, &positions.map(file_of));
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

fn wait_for(what: &str, done: impl Fn() -> bool) {
    let until = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while !done() {
        assert!(std::time::Instant::now() < until, "{what}");
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
}

/// The damaged data is never read by anything else, and the extra blocks are damaged in another file.
#[test]
fn the_full_check_repairs_an_open_store() {
    let dir = temp_dir("full-check");
    let s = filled(&dir, SMALL);
    // Closing doesn't wait until all of the log is protected.
    wait_checked(&s);
    s.inner.protect_act.wait_idle();
    s.close();
    let original = contents(&dir);
    let s = open(&dir, SMALL);
    wait_checked(&s);
    s.inner.protect_act.wait_idle();
    let (log, ecc) = (dir.join(&names(&dir, "log-")[1]), dir.join(&names(&dir, "parity-")[3]));
    flip(&log, 700, 1);
    let middle = fs::metadata(&ecc).unwrap().len() / 2;
    flip(&ecc, middle, 1);
    s.check_now();
    wait_for("it doesn't finish", || !s.is_checking_now());
    wait_for("the extra blocks weren't made again", || contents(&dir) == original);
    assert_eq!(s.log().repaired_files()[0].offsets, [512]);
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}

/// The files of the log and what protects them.
fn contents(dir: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    let kinds = ["log-", "sums-", "parity-", "copy-"];
    let names = kinds.iter().flat_map(|k| names(dir, k));
    names
        .filter_map(|n| Some((n.clone(), fs::read(dir.join(n)).ok()?)))
        .collect()
}

/// Before its first piece, between two, and when the round is done.
#[test]
fn closing_doesnt_wait_for_the_full_check() {
    let dir = temp_dir("full-check-close");
    filled(&dir, SMALL).close();
    for phase in 0..3 {
        let s = open(&dir, SMALL);
        s.wait_ready().unwrap();
        if phase > 0 {
            s.check_now();
        }
        if phase == 2 {
            wait_for("it doesn't finish", || !s.is_checking_now());
        }
        let started = std::time::Instant::now();
        s.close();
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "phase {phase}");
        let _ = fs::remove_file(dir.join(crate::full_check::NAME));
    }
    fs::remove_dir_all(&dir).unwrap();
}

fn run_files(dir: &Path) -> std::collections::BTreeMap<String, Vec<u8>> {
    let runs = dir.join("runs");
    let names = names(&runs, "run-").into_iter();
    names.map(|n| (n.clone(), fs::read(runs.join(n)).unwrap())).collect()
}

/// Runs that lost their extra blocks, and damage that nothing reads.
#[test]
fn an_open_store_protects_its_runs_and_checks_them() {
    let dir = temp_dir("runs");
    // Without merges: one still due at closing would be made after opening, and change which runs there are.
    let cfg = StoreConfig { ks: KsConfig { fan_in: 1000, ..SMALL.ks }, ..SMALL };
    filled(&dir, cfg).close();
    let original = run_files(&dir);
    let runs: Vec<&String> = original.keys().filter(|n| n.ends_with(".run")).collect();
    assert_eq!(original.len(), 2 * runs.len());
    for (name, _) in original.iter().filter(|(n, _)| n.ends_with(".ecc")) {
        fs::remove_file(dir.join("runs").join(name)).unwrap();
    }
    let s = open(&dir, cfg);
    wait_checked(&s);
    assert!(run_files(&dir) == original, "some runs have no extra blocks or others");

    flip(&dir.join("runs").join(runs[0]), 70, 1);
    s.check_now();
    wait_for("it doesn't finish", || !s.is_checking_now());
    assert!(run_files(&dir) == original, "the run wasn't repaired");
    let repaired = s.repaired_run_files();
    assert_eq!((repaired.len(), &repaired[0].file, &repaired[0].offsets[..]), (1, runs[0], &[64][..]));
    assert_eq!(s.damaged_run_files(), []);
    s.close();
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_bulk_load_has_a_protected_run() {
    let dir = temp_dir("bulk-run");
    let s = open(&dir, SMALL);
    let mut l = s.loader().unwrap();
    l.add((1..=CARDS).flat_map(|e| [create(e), set_text(e, card_text(e))])).unwrap();
    l.finish().unwrap();
    s.abandon();
    drop(s);
    let original = run_files(&dir);
    let eccs: Vec<&String> = original.keys().filter(|n| n.ends_with(".ecc")).collect();
    assert_eq!(original.len(), 2 * eccs.len());
    // Those that a run gets later are made from the run as it is installed.
    for name in eccs {
        fs::remove_file(dir.join("runs").join(name)).unwrap();
    }
    let s = open(&dir, SMALL);
    wait_checked(&s);
    assert!(run_files(&dir) == original);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

/// Damages the records at `positions` in the log of `s`, and opens it again.
pub(super) fn damaged(s: Store, dir: &Path, positions: Vec<u64>) -> Store {
    s.close();
    unprotect(&s);
    for pos in positions {
        flip(&s.log().file_path(file_of(pos)), offset_of(pos) + 3, 1);
    }
    s.log().forget_records();
    drop(s);
    open(dir, SMALL)
}

/// Where the log has the values of `e`.
pub(super) fn records_of(s: &Store, e: u64) -> Vec<u64> {
    let of = |structure: u64| {
        let p = key::id(structure, e);
        s.scan(&p, &key::prefix_end(&p), usize::MAX).unwrap()
    };
    let mut out = vec![library::parse_host(&of(key::ENTITY)[0].1).unwrap().0.pos];
    for (_, v) in of(key::HEAD) {
        out.push(match Cur::parse(&v).unwrap() {
            Cur::Text(h) | Cur::Json(h) => h.full.pos,
            Cur::Whole(l) => l.pos,
        });
    }
    for structure in [key::HASH, key::FAV, key::DATA_SIZE, key::CREATE_DATE, key::ITEM_AT] {
        for (_, v) in of(structure) {
            // Before the location `ITEM_AT` has the position in the list.
            let l = if structure == key::ITEM_AT { library::parse_position(&v).unwrap().1 } else { super::kinds::parse_loc(&v).unwrap() };
            out.push(l.pos);
        }
    }
    out
}

fn found(s: &Store, word: &str) -> Vec<u64> {
    let filter = library_query::Filter { characters: true, personas: true, histories: true, ..Default::default() };
    let q = library_query::Query {
        filter,
        sort: library_query::Sort::Key { sort: library::BY_NAME, desc: false },
        offset: 0,
        limit: 10,
        cursor: None,
        count: true,
        cap: 1000,
    };
    let clause = crate::search::query::Clause { text: word.as_bytes().to_vec(), fields: None, negate: false, quoted: false };
    let ordered = library_search::Ordered::Relevance { after: None, weights: None };
    s.library_search(&q, &[clause], ordered).unwrap().ids
}

#[test]
fn a_lorebook_whose_name_is_damaged_goes_to_the_bin_comes_back_and_is_renamed() {
    use super::bin::Thing;
    use super::bin_tests::{binned, restored};
    const LORE: u64 = 700;
    let dir = temp_dir("bin-lorebook");
    let s = open(&dir, SMALL);
    let made = rec("entityCreate", vec![Value::Id(LORE), Value::UInt(books::BOOK), Value::Text(b"700".to_vec()), Value::F64(1.0)]);
    s.commit_wait_current(vec![made, set_text(LORE, b"Lore".to_vec())]).unwrap();
    for e in 21..=40 {
        s.commit_wait_current(vec![create(e), set_text(e, card_text(e))]).unwrap();
    }
    let listed = |s: &Store| {
        let p = key::of(books::BOOKS);
        s.scan(&p, &key::prefix_end(&p), usize::MAX).unwrap()
    };
    let before = listed(&s);
    let positions = records_of(&s, LORE);
    let s = damaged(s, &dir, positions);
    let item = Thing::Entity(LORE);
    s.commit_wait_current(vec![binned(item, None, 7)]).unwrap();
    assert_eq!(listed(&s), vec![]);
    s.commit_wait_current(vec![restored(item)]).unwrap();
    assert_eq!(listed(&s), before);
    s.commit_wait_current(vec![set_text(LORE, b"Lamps".to_vec())]).unwrap();
    let after = listed(&s);
    assert_eq!(after.len(), 1);
    assert_ne!(after, before);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn a_damaged_character_goes_to_the_bin_comes_back_and_is_erased() {
    use super::bin::Thing;
    use super::bin_tests::{assert_same, binned, emptied, entries, restored, settle};
    const LORE: u64 = 700;
    const TAG: u64 = 701;
    const DESCRIPTION: FieldRef = FieldRef::Code(10);
    let set = |e: u64, f: FieldRef, t: Vec<u8>| rec("textValue", vec![Value::Sel(0, e), Value::Field(f), Value::Text(t), Value::Absent, Value::Absent]);
    let made = |e: u64, kind: u64, k: &str| rec("entityCreate", vec![Value::Id(e), Value::UInt(kind), Value::Text(k.into()), Value::F64(1.0)]);
    let dir = temp_dir("bin");
    let s = open(&dir, SMALL);
    s.commit_wait_current(vec![made(LORE, books::BOOK, "700"), made(TAG, library::TAG, "tag"), made(CHAT, library::HISTORY, "chat")]).unwrap();
    for e in 1..=20 {
        let mut card = vec![
            create(e),
            set_text(e, format!("name{e}").into_bytes()),
            set(e, DESCRIPTION, format!("word{e} {}", "x".repeat(300)).into_bytes()),
            rec("cardHash", vec![Value::Id(e), Value::UInt(1), Value::Bytes(vec![e as u8; 32])]),
            rec("fav", vec![Value::Id(e), Value::Bit(true)]),
            rec("tagAssign", vec![Value::Id(e), Value::Id(TAG), Value::Bit(true)]),
        ];
        card.extend(super::books_tests::link(e, 0, 1, LORE));
        s.commit_wait_current(card).unwrap();
    }
    let mut said = message(1);
    said.values[chat::APPEND_SPEAKER] = Value::Id(10);
    s.commit_wait_current(vec![rec("keyMap", vec![Value::Sel(chat::KEYED_USER, 1), Value::Bytes(b"u".to_vec())]), said]).unwrap();
    for e in 21..=40 {
        s.commit_wait_current(vec![create(e), set_text(e, card_text(e))]).unwrap();
    }
    assert_eq!(found(&s, "word10"), [10]);
    // Deleting it writes its type and key again. The number in a link is a random slot.
    let comparable = |s: &Store| {
        let mut all = entries(s);
        all.retain(|k, _| !k.starts_with(&key::id(key::ENTITY, 10)));
        for (_, v) in all.iter_mut().filter(|(k, _)| k.starts_with(&key::of(books::LINKED))) {
            *v = books::linked_bytes(books::parse_linked(v).unwrap().0, None);
        }
        all
    };
    let before = comparable(&s);
    let positions = records_of(&s, 10);
    let s = damaged(s, &dir, positions);
    assert!(matches!(s.library_entities_with(&[10], None).unwrap()[0], BatchItem::Damaged { id: 10, .. }));
    let item = Thing::Entity(10);
    s.commit_wait_current(vec![binned(item, None, 7)]).unwrap();
    assert_eq!(found(&s, "word10"), Vec::<u64>::new());
    assert_eq!(s.library_ids(&[(0, b"card-10".to_vec())]).unwrap(), [None]);
    assert_eq!(s.library_by_hash(1, &[10; 32], 5).unwrap(), Vec::<u64>::new());
    s.derived(|v| {
        assert_eq!(library::counter(v, &library::count_key(&library::Scope::All, library::Listed::Character, true))?, 19);
        assert!(!books::links_any(v, 10, &[library::uvarint(LORE)])?);
        Ok(())
    })
    .unwrap();

    s.commit_wait_current(vec![restored(item)]).unwrap();
    assert_same(&before, &comparable(&s), "after restoring");
    assert_eq!(found(&s, "word10"), [10]);

    s.commit_wait_current(vec![binned(item, None, 8)]).unwrap();
    s.commit_wait_current(vec![emptied(item)]).unwrap();
    settle(&s);
    assert_eq!(found(&s, "word10"), Vec::<u64>::new());
    s.derived(|v| {
        assert_eq!(library::entity_info(v, 10)?, None);
        let super::chat_query::Js::Arr(erased) = who::erased_js(v, &[10])? else { unreachable!() };
        assert!(matches!(&erased[0], super::chat_query::Js::Obj(o) if o[0].1 == super::chat_query::Js::Text(b"card-10".to_vec())), "{erased:?}");
        for structure in [key::HEAD, key::HASH, key::FAV, key::ITEM, key::ITEM_AT, unreadable::LEFT] {
            let p = key::id(structure, 10);
            assert_eq!(v.scan(&p, &key::prefix_end(&p), 9)?, vec![], "{structure}");
        }
        Ok(())
    })
    .unwrap();
    drop(s);
    let s = open(&dir, SMALL);
    assert_eq!(found(&s, "word10"), Vec::<u64>::new());
    // In the block of a damaged value
    assert_eq!(found(&s, "word11"), [11]);
    assert_eq!(found(&s, "word15"), [15]);
    drop(s);
    fs::remove_dir_all(&dir).unwrap();
}
