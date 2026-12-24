//! Waking JavaScript when a port's queue stops being empty: a byte on a socket pair, or a call where there are none.

/// A thread-safe `JSCallback`. Calling it after its JavaScript is gone crashes the process.
pub type WakeFn = extern "C" fn();

pub enum Wake {
    #[cfg(unix)]
    Socket(unix::Socket),
    Call(WakeFn),
}

impl Wake {
    pub fn wake(&self) {
        match self {
            #[cfg(unix)]
            Wake::Socket(s) => s.wake(),
            Wake::Call(f) => f(),
        }
    }
}

#[cfg(unix)]
pub mod unix {
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd, RawFd};
    use std::sync::Arc;

    pub struct Socket(Arc<OwnedFd>);

    #[cfg(any(target_os = "linux", target_os = "android"))]
    fn pair() -> io::Result<(OwnedFd, OwnedFd)> {
        connected(libc::SOCK_STREAM | libc::SOCK_CLOEXEC | libc::SOCK_NONBLOCK)
    }

    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    fn pair() -> io::Result<(OwnedFd, OwnedFd)> {
        let (a, b) = connected(libc::SOCK_STREAM)?;
        for fd in [&a, &b] {
            let on: libc::c_int = 1;
            // SAFETY: the descriptor is open, and `on` lives through the call.
            let ok = unsafe {
                libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) != -1
                    && libc::fcntl(fd.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) != -1
                    && libc::setsockopt(
                        fd.as_raw_fd(),
                        libc::SOL_SOCKET,
                        libc::SO_NOSIGPIPE,
                        (&raw const on).cast(),
                        size_of::<libc::c_int>() as libc::socklen_t,
                    ) != -1
            };
            if !ok {
                return Err(io::Error::last_os_error());
            }
        }
        Ok((a, b))
    }

    fn connected(kind: libc::c_int) -> io::Result<(OwnedFd, OwnedFd)> {
        let mut fds = [0; 2];
        // SAFETY: `fds` has room for the two descriptors, which are ours alone once it succeeds.
        unsafe {
            if libc::socketpair(libc::AF_UNIX, kind, 0, fds.as_mut_ptr()) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok((OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])))
        }
    }

    #[cfg(any(target_os = "linux", target_os = "android"))]
    const FLAGS: libc::c_int = libc::MSG_NOSIGNAL;
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    const FLAGS: libc::c_int = 0;

    impl Socket {
        /// The engine's end, and JavaScript's, which JavaScript closes. `gone` runs on a thread of its own once either is
        /// closed: JavaScript that ends without a word, as a terminated worker's does, still closes its end.
        pub fn new(gone: impl FnOnce() + Send + 'static) -> io::Result<(Socket, RawFd)> {
            let (ours, theirs) = pair()?;
            let ours = Arc::new(ours);
            let watched = ours.clone();
            std::thread::Builder::new().name("st-port".into()).spawn(move || {
                // POLLHUP is always reported on Linux, but on macOS only if asked for.
                let mut poll = libc::pollfd { fd: watched.as_raw_fd(), events: libc::POLLHUP, revents: 0 };
                // SAFETY: `poll` is one entry and lives through the call; `watched` keeps the descriptor open.
                while unsafe { libc::poll(&raw mut poll, 1, -1) } < 1 {}
                drop(watched);
                gone();
            })?;
            Ok((Socket(ours), theirs.into_raw_fd()))
        }

        pub fn wake(&self) {
            // It can only fail if JavaScript's end is gone, or full of wakes that JavaScript hasn't read.
            // SAFETY: the byte lives through the call.
            unsafe { libc::send(self.0.as_raw_fd(), [1u8].as_ptr().cast(), 1, FLAGS) };
        }
    }

    impl Drop for Socket {
        fn drop(&mut self) {
            // Ends the thread that watches it.
            // SAFETY: the descriptor is open.
            unsafe { libc::shutdown(self.0.as_raw_fd(), libc::SHUT_RDWR) };
        }
    }
}
