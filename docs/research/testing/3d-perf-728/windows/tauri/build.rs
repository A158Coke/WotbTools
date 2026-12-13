fn main() {
    println!("cargo:rerun-if-changed=../../../../../../common/assets/icon.ico");
    tauri_build::build();
}
