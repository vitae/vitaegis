#![allow(dead_code)]
use std::io::Read;
use std::path::PathBuf;

pub fn golden(path: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("golden").join(path)
}

pub fn fixture(path: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures").join(path)
}

pub fn gunzip(path: &str) -> Vec<u8> {
    let mut raw = Vec::new();
    flate2::read::GzDecoder::new(std::fs::File::open(golden(path)).unwrap()).read_to_end(&mut raw).unwrap();
    raw
}

pub fn rows(raw: &[u8]) -> Vec<serde_json::Value> {
    std::str::from_utf8(raw).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

pub fn json(path: &str) -> serde_json::Value {
    serde_json::from_slice(&std::fs::read(golden(path)).unwrap()).unwrap()
}

pub fn sha256_hex(raw: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, raw).as_ref().iter().map(|b| format!("{:02x}", b)).collect()
}
