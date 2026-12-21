/// Supabase REST sink and config source for the HUD at vitaegis.com/kalshirust.
/// Writes go to kalshirust_events; the mode (NORMAL / RISK) is read from kalshirust_config.
use serde_json::Value;

#[derive(Clone)]
pub struct Supa {
    client: reqwest::Client,
    url: String,
    key: String,
}

impl Supa {
    /// None when Supabase is not configured; the bot then runs without telemetry.
    pub fn from_env(client: &reqwest::Client) -> Option<Self> {
        let url = std::env::var("SUPABASE_URL").or_else(|_| std::env::var("NEXT_PUBLIC_SUPABASE_URL")).ok()?;
        let key = std::env::var("SUPABASE_SERVICE_ROLE_KEY").ok()?;
        if url.is_empty() || key.is_empty() {
            return None;
        }
        Some(Self { client: client.clone(), url: url.trim_end_matches('/').to_string(), key })
    }

    fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("{}/rest/v1/{}", self.url, path))
            .header("apikey", &self.key)
            .header("Authorization", format!("Bearer {}", self.key))
            .header("Content-Type", "application/json")
    }

    /// Fire-and-forget insert; failures are logged, never fatal.
    pub fn event(&self, row: Value) {
        let me = self.clone();
        tokio::spawn(async move {
            let resp = me.req(reqwest::Method::POST, "kalshirust_events").header("Prefer", "return=minimal").json(&row).send().await;
            match resp {
                Ok(r) if !r.status().is_success() => {
                    let status = r.status();
                    let body = r.text().await.unwrap_or_default();
                    eprintln!("[!] Supabase insert {}: {}", status, body.chars().take(200).collect::<String>());
                }
                Err(e) => eprintln!("[!] Supabase insert failed: {}", e),
                _ => {}
            }
        });
    }

    /// Insert many rows in one request and wait for the result.
    pub async fn insert_many(&self, rows: &[Value]) -> Result<(), String> {
        self.insert_into("kalshirust_events", rows, false).await
    }

    /// Insert many rows into `table`; with `skip_dupes`, rows whose primary key exists are skipped.
    pub async fn insert_into(&self, table: &str, rows: &[Value], skip_dupes: bool) -> Result<(), String> {
        if rows.is_empty() {
            return Ok(());
        }
        let r = self
            .req(reqwest::Method::POST, table)
            .header("Prefer", if skip_dupes { "return=minimal,resolution=ignore-duplicates" } else { "return=minimal" })
            .json(rows)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if r.status().is_success() {
            Ok(())
        } else {
            let status = r.status();
            Err(format!("{} {}", status, r.text().await.unwrap_or_default().chars().take(200).collect::<String>()))
        }
    }

    /// Insert or update rows of `table` by `conflict` (the primary key column).
    pub async fn upsert_into(&self, table: &str, rows: &[Value], conflict: &str) -> Result<(), String> {
        if rows.is_empty() {
            return Ok(());
        }
        let r = self
            .req(reqwest::Method::POST, &format!("{}?on_conflict={}", table, conflict))
            .header("Prefer", "return=minimal,resolution=merge-duplicates")
            .json(rows)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if r.status().is_success() {
            Ok(())
        } else {
            let status = r.status();
            Err(format!("{} {}", status, r.text().await.unwrap_or_default().chars().take(200).collect::<String>()))
        }
    }

    /// Delete rows of `table` older than `ts` (RFC 3339).
    pub async fn delete_before(&self, table: &str, ts: &str) -> Result<(), String> {
        let r = self
            .req(reqwest::Method::DELETE, &format!("{}?ts=lt.{}", table, ts.replace('+', "%2B")))
            .header("Prefer", "return=minimal")
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if r.status().is_success() {
            Ok(())
        } else {
            Err(format!("{}", r.status()))
        }
    }

    /// Delete every row with the given source (used to replace a previous backtest).
    pub async fn delete_source(&self, source: &str) -> Result<(), String> {
        let r = self
            .req(reqwest::Method::DELETE, &format!("kalshirust_events?source=eq.{}", source))
            .header("Prefer", "return=minimal")
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if r.status().is_success() {
            Ok(())
        } else {
            Err(format!("{}", r.status()))
        }
    }

    /// Fire-and-forget update of kalshirust_config row 1 (host heartbeat).
    pub fn patch_config(&self, row: Value) {
        let me = self.clone();
        tokio::spawn(async move {
            let _ = me.req(reqwest::Method::PATCH, "kalshirust_config?id=eq.1").header("Prefer", "return=minimal").json(&row).send().await;
        });
    }

    /// Fire-and-forget Realtime Broadcast: open HUD tabs get the payload without a database write.
    pub fn broadcast(&self, topic: &str, event: &str, payload: &Value) {
        let me = self.clone();
        let body = serde_json::json!({ "messages": [{ "topic": topic, "event": event, "payload": payload }] });
        tokio::spawn(async move {
            let _ = me
                .client
                .post(format!("{}/realtime/v1/api/broadcast", me.url))
                .header("apikey", &me.key)
                .header("Authorization", format!("Bearer {}", me.key))
                .json(&body)
                .send()
                .await;
        });
    }

    /// Listens for open HUD tabs until the process ends.
    pub fn watch(&self, viewers: std::sync::Arc<crate::watch::Viewers>) -> impl std::future::Future<Output = ()> {
        crate::watch::run(viewers, self.url.clone(), self.key.clone())
    }

    /// Rows from a PostgREST path, or None on any failure.
    pub async fn get_json(&self, path: &str) -> Option<Value> {
        let resp = self.req(reqwest::Method::GET, path).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.json().await.ok()
    }

    /// Update the rows a PostgREST path selects and return them, or None on any failure.
    pub async fn patch_returning(&self, path: &str, row: Value) -> Option<Value> {
        let resp = self.req(reqwest::Method::PATCH, path).header("Prefer", "return=representation").json(&row).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.json().await.ok()
    }

    /// Current mode from kalshirust_config, or None on any failure.
    pub async fn mode(&self) -> Option<String> {
        let v: Value = self
            .req(reqwest::Method::GET, "kalshirust_config?id=eq.1&select=mode")
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;
        v.get(0)?.get("mode")?.as_str().map(|s| s.to_string())
    }
}
