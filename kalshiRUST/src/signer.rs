//! Kalshi request signing (RSA or Ed25519 keys) with the private key parsed once per process. Reading the PEM file and parsing the RSA key
//! on every order put a disk read and a key check (most of a millisecond to a few) ahead of each order sent.
use base64::Engine as _;
use ring::signature::{Ed25519KeyPair, RsaKeyPair, RSA_PSS_SHA256};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

enum Key {
    Rsa(RsaKeyPair),
    Ed25519(Ed25519KeyPair),
}

fn keys() -> &'static Mutex<HashMap<String, Arc<Key>>> {
    static KEYS: OnceLock<Mutex<HashMap<String, Arc<Key>>>> = OnceLock::new();
    KEYS.get_or_init(Default::default)
}

fn load(pem_path: &str) -> Result<Arc<Key>, String> {
    if let Some(k) = keys().lock().unwrap().get(pem_path) {
        return Ok(k.clone());
    }
    let pem = std::fs::read_to_string(pem_path).map_err(|e| format!("{}: {}", pem_path, e))?;
    let clean = pem.lines().filter(|l| !l.starts_with("-----")).collect::<String>();
    let der = base64::engine::general_purpose::STANDARD.decode(clean.trim()).map_err(|e| e.to_string())?;
    let key = Arc::new(parse(&pem, &der).map_err(|e| format!("invalid private key at {}: {}", pem_path, e))?);
    keys().lock().unwrap().insert(pem_path.to_string(), key.clone());
    Ok(key)
}

fn parse(pem: &str, der: &[u8]) -> Result<Key, String> {
    if pem.contains("BEGIN RSA PRIVATE KEY") {
        return RsaKeyPair::from_der(der).map(Key::Rsa).map_err(|e| format!("{:?}", e));
    }
    if let Ok(k) = Ed25519KeyPair::from_pkcs8_maybe_unchecked(der) {
        return Ok(Key::Ed25519(k));
    }
    RsaKeyPair::from_pkcs8(der).map(Key::Rsa).map_err(|e| format!("{:?}", e))
}

/// Base64 signature of `msg` with the key at `pem_path`: RSA-PSS SHA-256, or Ed25519 over the message itself.
pub fn sign(pem_path: &str, msg: &str) -> Result<String, String> {
    let sig = match load(pem_path)?.as_ref() {
        Key::Ed25519(k) => k.sign(msg.as_bytes()).as_ref().to_vec(),
        Key::Rsa(k) => {
            let mut sig = vec![0; k.public().modulus_len()];
            k.sign(&RSA_PSS_SHA256, &ring::rand::SystemRandom::new(), msg.as_bytes(), &mut sig).map_err(|e| format!("{:?}", e))?;
            sig
        }
    };
    Ok(base64::engine::general_purpose::STANDARD.encode(&sig))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_key_file_is_an_error_not_a_panic() {
        assert!(sign("/nonexistent/key.pem", "x").is_err());
    }

    /// The RFC 8410 example key, with and without its header lines.
    const ED25519_LINE: &str = "MC4CAQAwBQYDK2VwBCIEINTuctv5E1hK1bbY8fdp+K06/nwoy/HU++CXqI9EdVhC";

    #[test]
    fn an_ed25519_key_signs_with_or_without_its_header_lines() {
        use ring::signature::{KeyPair, UnparsedPublicKey, ED25519};
        let der = base64::engine::general_purpose::STANDARD.decode(ED25519_LINE).unwrap();
        let public = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&der).unwrap().public_key().as_ref().to_vec();
        let msg = "1700000000000GET/trade-api/v2/portfolio/balance";
        for (name, pem) in [("bare", format!("{}\n", ED25519_LINE)), ("full", format!("-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n", ED25519_LINE))] {
            let path = std::env::temp_dir().join(format!("kalshirust_signer_{}_{}.pem", name, std::process::id()));
            std::fs::write(&path, pem).unwrap();
            let sig = sign(path.to_str().unwrap(), msg).unwrap();
            std::fs::remove_file(&path).ok();
            let sig = base64::engine::general_purpose::STANDARD.decode(sig).unwrap();
            assert!(UnparsedPublicKey::new(&ED25519, &public).verify(msg.as_bytes(), &sig).is_ok());
        }
    }

    #[test]
    fn an_rsa_key_still_signs() {
        let path = std::env::temp_dir().join(format!("kalshirust_signer_rsa_{}.pem", std::process::id()));
        let made = std::process::Command::new("openssl").args(["genrsa", "-traditional", "-out", path.to_str().unwrap(), "2048"]).output();
        if !made.is_ok_and(|o| o.status.success()) {
            return;
        }
        let sig = sign(path.to_str().unwrap(), "x");
        std::fs::remove_file(&path).ok();
        assert_eq!(base64::engine::general_purpose::STANDARD.decode(sig.unwrap()).unwrap().len(), 256);
    }
}
