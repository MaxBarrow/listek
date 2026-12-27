// Na Windows nespouštět konzolové okno v release buildu.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    listek_lib::run()
}
