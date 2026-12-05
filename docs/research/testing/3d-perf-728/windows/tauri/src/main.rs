use std::env;
use std::error::Error;
use std::fs;
use std::io;
use std::time::{Duration, Instant};
use tauri::http::StatusCode;
use tauri::utils::config::FrontendDist;
use tauri::webview::{NewWindowResponse, PermissionResponse};
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

const PACKAGED: &str = "https://tauri.localhost/";
const LOOPBACK: &str = "http://127.0.0.1:5190/";

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = env::args().skip(1).collect();
    let (origin, inspect) = match args.as_slice() {
        [] => (PACKAGED, false),
        [flag] if flag == "--bench" => (PACKAGED, true),
        [flag] if flag == "--bench-loopback" => (LOOPBACK, true),
        _ => return Err("Usage: wotb-tauri-probe [--bench | --bench-loopback]".into()),
    };
    for key in [
        "WEBVIEW2_USER_DATA_FOLDER",
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER",
    ] {
        if env::var_os(key).is_some() {
            return Err(format!("Remove the WebView2 override before capture: {key}").into());
        }
    }

    let context = tauri::generate_context!();
    if !matches!(
        &context.config().build.frontend_dist,
        Some(FrontendDist::Directory(_))
    ) {
        return Err(
            "frontendDist must identify an embedded directory relative to tauri.conf.json".into(),
        );
    }
    let profile = tempfile::Builder::new().prefix("wotb-tauri-").tempdir()?;
    let profile_path = profile.path().to_owned();
    println!("rootPid={}", std::process::id());
    println!("profile={}", profile_path.display());
    let trusted = Url::parse(origin)?;
    let entry = if origin == LOOPBACK {
        WebviewUrl::External(trusted.clone())
    } else {
        WebviewUrl::App("index.html".into())
    };
    let app = tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", entry)
                .title("WotBTools Tauri Probe")
                .inner_size(1280.0, 720.0)
                .use_https_scheme(true)
                .data_directory(profile_path)
                .disable_drag_drop_handler()
                .additional_browser_args(if inspect {
                    "--remote-debugging-address=127.0.0.1 --remote-debugging-port=0"
                } else {
                    ""
                })
                .on_navigation(move |url| {
                    url.origin() == trusted.origin()
                        && url.username().is_empty()
                        && url.password().is_none()
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_permission_request(|_, _| PermissionResponse::Deny)
                .on_web_resource_request(|request, response| {
                    // Tauri 默认向找不到的资源返回带 HTML CSP 的 index.html。
                    // 保留 Vue history 路由的回退，缺失的模块、WASM 和 API 返回 404。
                    let path = request.uri().path();
                    let resource = path.starts_with("/assets/")
                        || path.starts_with("/wasm/")
                        || path.starts_with("/api/")
                        || path
                            .rsplit('/')
                            .next()
                            .is_some_and(|name| name.contains('.') && name != "index.html");
                    if resource && response.headers().contains_key("content-security-policy") {
                        *response.status_mut() = StatusCode::NOT_FOUND;
                        *response.body_mut() = Vec::new().into();
                    }
                })
                .build()?;
            Ok(())
        })
        .build(context)?;
    let code = app.run_return(|_, _| {});
    // WebView2 子进程在事件循环退出后才释放 UDF 文件。只重试本进程创建的目录。
    let directory = profile.keep();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        match fs::remove_dir_all(&directory) {
            Ok(()) => break,
            Err(e) if e.kind() == io::ErrorKind::NotFound => break,
            Err(e)
                if matches!(e.raw_os_error(), Some(5 | 32 | 33 | 145))
                    && Instant::now() < deadline =>
            {
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return Err(format!("Failed to clean {}: {e}", directory.display()).into()),
        }
    }
    if code != 0 {
        return Err(format!("Tauri exited with status {code}").into());
    }
    Ok(())
}
