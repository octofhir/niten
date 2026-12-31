//! The same executable handles an Explorer double-click and a terminal session.
use std::{
    env,
    io::{self, IsTerminal},
    ptr::{null, null_mut},
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};
use windows_sys::{
    Win32::{
        Foundation::{HWND, LPARAM, WPARAM},
        System::{
            Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize},
            Console::{GetConsoleProcessList, GetConsoleWindow},
            LibraryLoader::GetModuleHandleW,
        },
        UI::{Controls::EM_SETSEL, Shell::ShellExecuteW, WindowsAndMessaging::*},
    },
    w,
};

static DESKTOP: AtomicBool = AtomicBool::new(false);
static ADDRESS: OnceLock<String> = OnceLock::new();

pub fn prepare() -> bool {
    // Keep the console attached so the validation workers inherit it. Hiding a
    // shared console would also hide the shell which started us.
    let mut pid = 0;
    let private = unsafe { GetConsoleProcessList(&mut pid, 1) == 1 };
    let automatic = private
        && env::args_os().len() == 1
        && env::var("NITEN_NO_OPEN").as_deref() != Ok("1")
        && io::stdin().is_terminal()
        && io::stdout().is_terminal()
        && io::stderr().is_terminal();
    let desktop = automatic || env::args_os().skip(1).any(|arg| arg == "--desktop");
    if desktop && private {
        unsafe { ShowWindow(GetConsoleWindow(), SW_HIDE) };
    }
    DESKTOP.store(desktop, Ordering::Relaxed);
    desktop
}

pub fn graphical() -> bool {
    DESKTOP.load(Ordering::Relaxed)
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

pub fn open(url: &str) -> bool {
    // The listener constructs this URL. Do not read it back from a window.
    unsafe {
        let com = CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
        let result = ShellExecuteW(
            null_mut(),
            w!("open"),
            wide(url).as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        );
        if com >= 0 {
            CoUninitialize();
        }
        result as isize > 32
    }
}

pub fn error(message: &str) {
    unsafe {
        MessageBoxW(
            null_mut(),
            wide(message).as_ptr(),
            w!("Niten could not start"),
            MB_ICONERROR,
        );
    }
}

pub fn show(url: String, quit: impl FnOnce() + Send + 'static) -> Result<(), String> {
    ADDRESS
        .set(url)
        .map_err(|_| "The Niten window is already open.")?;
    std::thread::Builder::new()
        .name("Niten launcher".into())
        .spawn(move || {
            // DialogBox runs its own UI message loop on this thread.
            let result = unsafe {
                DialogBoxParamW(
                    GetModuleHandleW(null()),
                    std::ptr::without_provenance(100),
                    null_mut(),
                    Some(dialog),
                    0,
                )
            };
            if result == -1 {
                error("The Niten window could not open. Extract all files and try again.");
            }
            quit();
        })
        .map(|_| ())
        .map_err(|e| format!("The Niten window could not open. {e}"))
}

// Control IDs match windows.rc. Win32 invokes this procedure on the UI thread.
unsafe extern "system" fn dialog(hwnd: HWND, message: u32, wparam: WPARAM, _: LPARAM) -> isize {
    let Some(address) = ADDRESS.get() else {
        return 0;
    };
    let id = (wparam & 0xffff) as i32;
    unsafe {
        match message {
            WM_INITDIALOG => {
                let icon = LoadIconW(GetModuleHandleW(null()), std::ptr::without_provenance(1));
                SendMessageW(hwnd, WM_SETICON, ICON_BIG as _, icon as _);
                SetDlgItemTextW(hwnd, 101, wide(address).as_ptr());
            }
            WM_COMMAND if id == IDOK => {
                if !open(address) {
                    MessageBoxW(
                        hwnd,
                        w!("Choose Copy address and paste it into your browser."),
                        w!("Open Niten in your browser"),
                        MB_ICONINFORMATION,
                    );
                }
            }
            WM_COMMAND if id == 102 => {
                let field = GetDlgItem(hwnd, 101);
                SendMessageW(field, EM_SETSEL, 0, -1);
                SendMessageW(field, WM_COPY, 0, 0);
                SetDlgItemTextW(hwnd, 102, w!("Copied"));
                SetTimer(hwnd, 102, 2000, None);
            }
            WM_TIMER if wparam == 102 => {
                KillTimer(hwnd, 102);
                SetDlgItemTextW(hwnd, 102, w!("Copy &address"));
            }
            WM_COMMAND if id == IDCANCEL => {
                ShowWindow(hwnd, SW_MINIMIZE);
            }
            WM_COMMAND if id == 103 => {
                EndDialog(hwnd, 1);
            }
            WM_CLOSE => {
                EndDialog(hwnd, 1);
            }
            _ => return 0,
        }
    }
    1
}
