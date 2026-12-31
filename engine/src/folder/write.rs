//! Commit one reviewed source file. The HTTP client never chooses either
//! the path or the bytes used here. The caller holds the folder session lock.
use std::path::Path;

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(super) fn replace(_: &Path, _: &str, _: &str, _: &str) -> Result<(), String> {
    Err(
        "This system supports folder review only. Download the FSH and review it in your editor."
            .into(),
    )
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(super) fn replace(
    root: &Path,
    relative: &str,
    before: &str,
    after: &str,
) -> Result<(), String> {
    unix::apply(root, relative, before, after, || {})
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod unix {
    use super::*;
    use crate::folder::scan::anchored_dir;
    use rustix::fs::{self, AtFlags, FileType, FlockOperation, Mode, OFlags, RenameFlags, Stat};
    use std::{fs::File, io::Write, os::unix::fs::FileExt};

    const UNSAFE: &str =
        "Choose a writable FSH file you own in input/fsh. Links are not supported.";
    const STALE: &str =
        "The source changed during review. Reopen the folder and review the change again.";
    const SAVE: &str = "Could not save the FSH file safely. Check permissions and free disk space.";

    #[cfg(target_os = "macos")]
    fn metadata(source: &File, draft: &File) -> rustix::io::Result<()> {
        let state = fs::copyfile_state_alloc()?;
        // SAFETY: the state is freshly allocated, used once and freed here
        // regardless of the result. Both descriptors remain open throughout.
        unsafe {
            let copy = fs::fcopyfile(
                source,
                draft,
                state,
                fs::CopyfileFlags::ACL | fs::CopyfileFlags::XATTR,
            );
            fs::copyfile_state_free(state)?;
            copy
        }
    }

    #[cfg(target_os = "linux")]
    fn metadata(source: &File, draft: &File) -> rustix::io::Result<()> {
        // Linux limits both the name list and each value to 64 KiB.
        // Never transfer capabilities or other privileged metadata to new data.
        let mut names = vec![0u8; 65536];
        let mut buf = vec![0u8; 65536];
        let n = fs::flistxattr(source, names.as_mut_slice())?;
        for name in names[..n]
            .split(|b| *b == 0)
            .filter(|name| !name.is_empty())
        {
            let len = fs::fgetxattr(source, name, buf.as_mut_slice())?;
            if name.starts_with(b"user.") || name == b"system.posix_acl_access" {
                fs::fsetxattr(draft, name, &buf[..len], fs::XattrFlags::empty())?;
            } else {
                let mut existing = vec![0u8; 65536];
                let size = fs::fgetxattr(draft, name, existing.as_mut_slice())?;
                if name != b"security.selinux" || existing[..size] != buf[..len] {
                    return Err(rustix::io::Errno::PERM);
                }
            }
        }
        Ok(())
    }

    fn same(a: &Stat, b: &Stat) -> bool {
        a.st_dev == b.st_dev && a.st_ino == b.st_ino
    }

    fn matches(dir: &File, name: &str, file: &File, expected: &str, original: &Stat) -> bool {
        let mut buf = vec![0; expected.len()];
        file.read_exact_at(&mut buf, 0).is_ok()
            && buf == expected.as_bytes()
            && fs::fstat(file).is_ok_and(|s| {
                s.st_size == expected.len() as i64
                    && s.st_mode == original.st_mode
                    && s.st_uid == original.st_uid
                    && s.st_gid == original.st_gid
                    && s.st_nlink == 1
                    && fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)
                        .is_ok_and(|entry| same(&entry, &s))
            })
    }

    pub(super) fn apply(
        root: &Path,
        relative: &str,
        before: &str,
        after: &str,
        before_exchange: impl FnOnce(),
    ) -> Result<(), String> {
        if !relative.starts_with("input/fsh/")
            || !relative.to_ascii_lowercase().ends_with(".fsh")
            || relative.contains(['\\', ':'])
            || relative.chars().any(char::is_control)
            || relative
                .split('/')
                .any(|s| s.is_empty() || s.starts_with('.'))
        {
            return Err(UNSAFE.into());
        }
        let (folder, name) = relative.rsplit_once('/').ok_or(UNSAFE)?;
        let parent = root.join(folder);
        let dir = anchored_dir(&parent).map_err(|_| UNSAFE)?;
        let pinned = fs::fstat(&dir).map_err(|_| UNSAFE)?;
        let connected = || {
            anchored_dir(&parent)
                .ok()
                .and_then(|d| fs::fstat(d).ok())
                .is_some_and(|s| same(&s, &pinned))
        };
        let saved = fs::statat(&dir, name, AtFlags::SYMLINK_NOFOLLOW).map_err(|_| STALE)?;
        if FileType::from_raw_mode(saved.st_mode) != FileType::RegularFile
            || saved.st_uid != rustix::process::getuid().as_raw()
            || saved.st_nlink != 1
            || saved.st_mode & 0o200 == 0
            || saved.st_mode & 0o7000 != 0
        {
            return Err(UNSAFE.into());
        }
        let flags = OFlags::RDWR | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
        let source = File::from(fs::openat(&dir, name, flags, Mode::empty()).map_err(|_| UNSAFE)?);
        fs::flock(&source, FlockOperation::NonBlockingLockExclusive).map_err(
            |_| "Another editor is using this file. Try again after it finishes saving.",
        )?;
        if !fs::fstat(&source).is_ok_and(|s| same(&s, &saved))
            || !matches(&dir, name, &source, before, &saved)
        {
            return Err(STALE.into());
        }
        let tmp = format!(".niten-{:016x}.tmp", getrandom::u64().map_err(|_| SAVE)?);
        let mut draft = File::from(
            fs::openat(
                &dir,
                tmp.as_str(),
                flags | OFlags::CREATE | OFlags::EXCL,
                Mode::RUSR | Mode::WUSR,
            )
            .map_err(|_| SAVE)?,
        );

        let swap = || fs::renameat_with(&dir, tmp.as_str(), &dir, name, RenameFlags::EXCHANGE);
        let save = (|| -> Result<(), String> {
            fs::flock(&draft, FlockOperation::NonBlockingLockExclusive).map_err(|_| SAVE)?;
            draft.write_all(after.as_bytes()).map_err(|_| SAVE)?;
            fs::fchmod(&draft, Mode::from_raw_mode(saved.st_mode)).map_err(|_| SAVE)?;
            metadata(&source, &draft)
                .map_err(|_| "Could not preserve file attributes. Export your edits instead.")?;
            draft.sync_all().map_err(|_| SAVE)?;
            if !matches(&dir, &tmp, &draft, after, &saved) {
                return Err(SAVE.into());
            }
            if !connected() || !matches(&dir, name, &source, before, &saved) {
                return Err(STALE.into());
            }
            before_exchange();
            // Unlike a replacing rename, an exchange retains whatever was
            // actually there. A competing save in the final gap is reversible.
            swap().map_err(
                |_| "This folder does not support a safe file exchange. No changes were saved.",
            )?;
            if !connected()
                || !matches(&dir, &tmp, &source, before, &saved)
                || !matches(&dir, name, &draft, after, &saved)
            {
                if !matches(&dir, name, &draft, after, &saved) || swap().is_err() {
                    return Err(format!(
                        "Concurrent changes detected. Inspect {name} and {tmp} in {folder} before editing again."
                    ));
                }
                return Err(STALE.into());
            }
            Ok(())
        })();

        // Delete only our own staging file, or the verified displaced source
        // after a successful exchange. Leave any unexpected version recoverable.
        let clean = if save.is_ok() {
            matches(&dir, &tmp, &source, before, &saved)
        } else {
            fs::fstat(&draft).is_ok_and(|s| {
                fs::statat(&dir, tmp.as_str(), AtFlags::SYMLINK_NOFOLLOW)
                    .is_ok_and(|entry| same(&s, &entry))
            })
        };
        if clean {
            fs::unlinkat(&dir, tmp.as_str(), AtFlags::empty()).map_err(|_| {
                format!("Check {name} and the temporary copy {tmp} in {folder} before continuing.")
            })?;
        } else if save.is_ok() {
            return Err(format!(
                "Another editor changed the previous file. Review {tmp} in {folder} before continuing."
            ));
        }
        let _ = fs::fsync(&dir);
        save
    }
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{MetadataExt, PermissionsExt, symlink},
    };
    const SRC: &str = "input/fsh/profiles/Clinic Patient.fsh";
    const BEFORE: &str = "\u{feff}Profile: ClinicPatient\r\n* name 1..* // имя\r\n";
    const AFTER: &str = "\u{feff}Profile: ClinicPatient\r\n* name 1..* MS // имя\r\n";

    fn fixture() -> (tempfile::TempDir, std::path::PathBuf) {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("input/fsh/profiles")).unwrap();
        fs::write(root.join(SRC), BEFORE).unwrap();
        (folder, root)
    }

    #[test]
    fn atomic_save_and_restore_preserve_bytes_and_permissions() {
        let (_folder, root) = fixture();
        let path = root.join(SRC);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let sibling = root.join("input/fsh/shared.fsh");
        fs::write(&sibling, "RuleSet: Shared").unwrap();
        let previous = fs::File::open(&path).unwrap();
        replace(&root, SRC, BEFORE, AFTER).unwrap();
        let saved = fs::metadata(&path).unwrap();
        assert_ne!(saved.ino(), previous.metadata().unwrap().ino());
        assert_eq!(saved.mode() & 0o777, 0o640);
        assert_eq!(fs::read_to_string(&path).unwrap(), AFTER);
        assert!(replace(&root, SRC, BEFORE, "stale").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), AFTER);
        replace(&root, SRC, AFTER, BEFORE).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), BEFORE);
        assert_eq!(fs::read_to_string(&sibling).unwrap(), "RuleSet: Shared");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn file_attributes_survive_a_save() {
        use rustix::fs::{XattrFlags, fgetxattr, fsetxattr};
        let (_folder, root) = fixture();
        let file = root.join(SRC);
        let key = "user.niten";
        fsetxattr(
            fs::File::open(&file).unwrap(),
            key,
            b"tag",
            XattrFlags::empty(),
        )
        .unwrap();
        replace(&root, SRC, BEFORE, AFTER).unwrap();
        let mut value = [0u8; 16];
        let n = fgetxattr(fs::File::open(file).unwrap(), key, &mut value[..]).unwrap();
        assert_eq!(&value[..n], b"tag");
    }

    #[test]
    fn read_only_source_is_not_replaced_even_in_a_writable_directory() {
        let (_folder, root) = fixture();
        let file = root.join(SRC);
        fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();
        assert!(replace(&root, SRC, BEFORE, AFTER).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), BEFORE);
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, 0o444);
    }

    #[test]
    fn traversal_or_linked_sources_cannot_modify_other_files() {
        let (_folder, root) = fixture();
        let external = root.join("external.fsh");
        fs::write(&external, BEFORE).unwrap();
        for other in [
            "external.fsh",
            "input/fsh/../../external.fsh",
            "input/fsh/../external.fsh",
        ] {
            assert!(replace(&root, other, BEFORE, AFTER).is_err());
        }
        let path = root.join(SRC);
        fs::remove_file(&path).unwrap();
        symlink(&external, &path).unwrap();
        assert!(replace(&root, SRC, BEFORE, AFTER).is_err());
        fs::remove_file(&path).unwrap();
        fs::hard_link(&external, &path).unwrap();
        assert!(replace(&root, SRC, BEFORE, AFTER).is_err());
        fs::remove_file(&path).unwrap();
        symlink(&root, root.join("input/fsh/linked")).unwrap();
        assert!(replace(&root, "input/fsh/linked/external.fsh", BEFORE, AFTER).is_err());
        assert_eq!(fs::read_to_string(external).unwrap(), BEFORE);
    }

    #[test]
    fn protects_a_competing_editor_save_in_the_final_exchange_window() {
        let (_folder, root) = fixture();
        let path = root.join(SRC);
        let incoming = root.join("draft");
        fs::write(&incoming, "another editor").unwrap();
        let result = unix::apply(&root, SRC, BEFORE, AFTER, || {
            fs::rename(&incoming, &path).unwrap();
        });
        assert!(result.unwrap_err().contains("changed"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "another editor");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn refuses_a_detached_directory_and_leaves_replacement_alone() {
        let (_folder, root) = fixture();
        let dir = root.join("input/fsh/profiles");
        let moved = root.join("moved");
        let result = unix::apply(&root, SRC, BEFORE, AFTER, || {
            fs::rename(&dir, &moved).unwrap();
            fs::create_dir(&dir).unwrap();
            fs::write(root.join(SRC), "replacement").unwrap();
        });
        assert!(result.unwrap_err().contains("changed"));
        assert_eq!(fs::read_to_string(root.join(SRC)).unwrap(), "replacement");
        assert_eq!(
            fs::read_to_string(moved.join("Clinic Patient.fsh")).unwrap(),
            BEFORE
        );
        assert_eq!(fs::read_dir(moved).unwrap().count(), 1);
    }
}
