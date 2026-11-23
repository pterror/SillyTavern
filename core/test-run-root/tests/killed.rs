use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use st_test_run_root::run_root;

const HOLDER_OUT: &str = "ST_TEST_HOLDER_OUT";
const NEXT_RUN: &str = "ST_TEST_NEXT_RUN";

fn this_test_binary(test: &str) -> Command {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.args(["--ignored", "--exact", test, "--nocapture", "--test-threads=1"]);
    command.env_remove("ST_TEST_RUN_ROOT").stdout(Stdio::null());
    command
}

fn eventually(what: &str, done: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < until, "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn running(pid: u32) -> bool {
    fs::read_to_string(format!("/proc/{pid}/stat"))
        .is_ok_and(|stat| !stat[stat.rfind(')').unwrap() + 2..].starts_with('Z'))
}

/// A run that makes a temp dir in its root, starts a process of the run, and then hangs until it is killed.
#[test]
#[ignore = "run by the tests below"]
#[allow(clippy::zombie_processes, reason = "the process is left of the run on purpose")]
fn holds_its_run_root() {
    let Some(out) = std::env::var_os(HOLDER_OUT) else {
        return;
    };
    let root = run_root();
    fs::create_dir(root.join("a-test-dir")).unwrap();
    let left: Child = Command::new("sleep")
        .arg("1000")
        .env("ST_TEST_RUN_ROOT", root)
        .spawn()
        .unwrap();
    fs::write(
        PathBuf::from(&out).with_extension("tmp"),
        format!("{}\n{}", root.display(), left.id()),
    )
    .unwrap();
    fs::rename(PathBuf::from(&out).with_extension("tmp"), &out).unwrap();
    loop {
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// A run that opens its root, tells it, and ends.
#[test]
#[ignore = "run by the tests below"]
fn opens_a_run_root() {
    if let Some(out) = std::env::var_os(NEXT_RUN) {
        fs::write(out, run_root().to_str().unwrap()).unwrap();
    }
}

#[cfg(target_os = "linux")]
#[test]
fn a_killed_run_leaves_nothing_once_the_next_run_starts() {
    let out = run_root().join("holder-out");
    let mut holder = this_test_binary("holds_its_run_root")
        .env(HOLDER_OUT, &out)
        .spawn()
        .unwrap();
    eventually("the run never told its root", || out.exists());
    let told = fs::read_to_string(&out).unwrap();
    let (held, left) = told.split_once('\n').unwrap();
    let (held, left) = (Path::new(held).to_path_buf(), left.parse::<u32>().unwrap());
    assert!(held.join("a-test-dir").is_dir());
    assert_ne!(held, run_root());

    holder.kill().unwrap();
    holder.wait().unwrap();
    assert!(
        held.exists() && running(left),
        "nothing is removed before the next run starts"
    );

    let next = this_test_binary("opens_a_run_root")
        .env(NEXT_RUN, run_root().join("next-out"))
        .status()
        .unwrap();
    assert!(next.success());
    assert!(!held.exists(), "the next run removes the killed run's root");
    eventually("the next run kills what was left of the killed run", || !running(left));
}

#[test]
fn a_run_removes_its_root_when_it_ends() {
    let out = run_root().join("ended-out");
    assert!(
        this_test_binary("opens_a_run_root")
            .env(NEXT_RUN, &out)
            .status()
            .unwrap()
            .success()
    );
    let held = fs::read_to_string(&out).unwrap();
    assert_ne!(Path::new(&held), run_root());
    assert!(!Path::new(&held).exists());
}
