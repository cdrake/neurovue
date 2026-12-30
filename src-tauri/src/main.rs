// A release build is a windowed app: without this, Windows opens a console window
// beside it, and closing that quits NeuroVue.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    neurovue_lib::run()
}
