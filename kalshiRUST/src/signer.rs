//! Kalshi request signing with the private key parsed once per process. Reading the PEM file and parsing the RSA key
//! on every order put a disk read and a key check (most of a millisecond to a few) ahead of each order sent.
use base64::Engine as _;
use ring::signature::{RsaKeyPair, RSA_PSS_SHA256};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

fn keys() -> &'static Mutex<HashMap<String, Arc<RsaKeyPair>>> {
    static KEYS: OnceLock<Mutex<HashMap<String, Arc<RsaKeyPair>>>> = OnceLock::new();
    KEYS.get_or_init(Default::default)
}

fn load(pem_path: &str) -> Result<Arc<RsaKeyPair>, String> {
    if let Some(k) = keys().lock().unwrap().get(pem_path) {
        return Ok(k.clone());
    }
    let pem = std::fs::read_to_string(pem_path).map_err(|e| format!("{}: {}", pem_path, e))?;
    let clean = pem.lines().filter(|l| !l.starts_with("-----")).collect::<String>();
    let der = base64::engine::general_purpose::STANDARD.decode(clean.trim()).map_err(|e| e.to_string())?;
    let key = if pem.contains("BEGIN RSA PRIVATE KEY") { RsaKeyPair::from_der(&der) } else { RsaKeyPair::from_pkcs8(&der) }
        .map_err(|e| format!("invalid private key at {}: {:?}", pem_path, e))?;
    let key = Arc::new(key);
    keys().lock().unwrap().insert(pem_path.to_string(), key.clone());
    Ok(key)
}

/// Base64 RSA-PSS SHA-256 signature of `msg` with the key at `pem_path`.
pub fn sign(pem_path: &str, msg: &str) -> Result<String, String> {
    let key = load(pem_path)?;
    let mut sig = vec![0; key.public().modulus_len()];
    key.sign(&RSA_PSS_SHA256, &ring::rand::SystemRandom::new(), msg.as_bytes(), &mut sig).map_err(|e| format!("{:?}", e))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&sig))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_key_file_is_an_error_not_a_panic() {
        assert!(sign("/nonexistent/key.pem", "x").is_err());
    }
}
