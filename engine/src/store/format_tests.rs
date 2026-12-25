//! Stores in another format than this engine's.
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use super::bin_tests::{SMALL, library, pool, temp_dir};
use super::*;
use crate::keyspace::run::FORMAT;

fn open(dir: &Path) -> StoreResult<Store> {
    Store::open_in(dir, SMALL, pool())
}

/// A closed store with a run if `flushed`, else with everything in its log only.
fn made(name: &str, flushed: bool) -> PathBuf {
    let dir = temp_dir(name);
    let roomy = Pool::new(16 << 20, 64 << 10, 4, 1, 2, 2);
    let s = Store::open_in(&dir, StoreConfig::default(), roomy).unwrap();
    s.commit_wait(library()).unwrap();
    if flushed {
        s.inner.ks.freeze_at(s.durable_end());
        s.inner.ks.wait_flushed().unwrap();
    }
    s.abandon();
    drop(s);
    assert_eq!(!runs(&dir).is_empty(), flushed);
    dir
}

fn runs(dir: &Path) -> Vec<PathBuf> {
    let files = fs::read_dir(dir.join("runs")).map(|d| d.map(|f| f.unwrap().path()).collect::<Vec<_>>());
    files.unwrap_or_default().into_iter().filter(|f| f.extension().is_some_and(|e| e == "run")).collect()
}

fn files(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut all = BTreeMap::new();
    for f in fs::read_dir(dir).unwrap() {
        let path = f.unwrap().path();
        if path.is_dir() {
            all.extend(files(&path));
        } else {
            all.insert(path.clone(), fs::read(path).unwrap());
        }
    }
    all
}

/// Makes the footers of the runs in `dir` those of `format`.
fn restamp(dir: &Path, format: u8) {
    for path in runs(dir) {
        let mut b = fs::read(&path).unwrap();
        let footer = b.len() - 64;
        b[footer + 7] = format;
        let crc = crc32c::crc32c(&b[footer..footer + 56]);
        b[footer + 56..footer + 60].copy_from_slice(&crc.to_le_bytes());
        fs::write(&path, b).unwrap();
    }
}

fn assert_refused(dir: &Path, why: &str) {
    let before = files(dir);
    for read_only in [false, true] {
        let opened = if read_only { Store::open_read_only(dir, SMALL, pool()) } else { open(dir) };
        let said = opened.err().expect("refused").to_string();
        assert!(said.contains(why) && said.contains(&format!("only format {FORMAT}")), "{said}");
    }
    assert!(files(dir) == before, "{why}: something was changed");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_store_that_names_another_format_is_refused_untouched() {
    for flushed in [false, true] {
        for format in [FORMAT - 1, FORMAT + 1] {
            let dir = made("format-named", flushed);
            fs::write(dir.join("format"), format!("{format}\n")).unwrap();
            assert_refused(&dir, &format!("in format {format}"));
        }
    }
}

#[test]
fn a_store_from_before_formats_were_named_is_refused_untouched() {
    let dir = made("format-runs", true);
    fs::remove_file(dir.join("format")).unwrap();
    restamp(&dir, 5);
    // What an engine that is stopped at any time may leave: a run being written, and a bulk load being put in place.
    fs::write(dir.join("runs/run-0000000000000009-0000000000000009.tmp"), b"half").unwrap();
    fs::create_dir(dir.join(bulk::LOAD_DIR)).unwrap();
    fs::write(dir.join(bulk::LOAD_DIR).join("part-0000.run"), b"half").unwrap();
    assert_refused(&dir, "in format 5");

    let dir = made("format-log", false);
    fs::remove_file(dir.join("format")).unwrap();
    assert_refused(&dir, "doesn't name");
}

#[test]
fn a_new_store_names_its_format_and_a_lost_name_is_written_again() {
    let dir = made("format-lost", true);
    let name = dir.join("format");
    assert_eq!(fs::read_to_string(&name).unwrap(), format!("{FORMAT}\n"));
    for lost in [None, Some(&b"\0\0"[..])] {
        match lost {
            None => fs::remove_file(&name).unwrap(),
            Some(b) => fs::write(&name, b).unwrap(),
        }
        drop(open(&dir).unwrap());
        assert_eq!(fs::read_to_string(&name).unwrap(), format!("{FORMAT}\n"));
    }
    fs::remove_dir_all(&dir).unwrap();
}
