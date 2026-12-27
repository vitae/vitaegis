/// Supabase REST sink and config source for the HUD at vitaegis.com/kalshirust.
/// Writes go to kalshirust_events; the mode (NORMAL / RISK) is read from kalshirust_config.
use serde_json::Value;

/// Tables a second bot host keeps its own copy of, as kalshirust2_*; everything else is market data the main bot writes.
const OWN_TABLES: [&str; 5] = ["kalshirust_config", "kalshirust_events", "kalshirust_orders", "kalshirust_app_trades", "kalshirust_combos"];

fn owns(path: &str) -> bool {
    OWN_TABLES.contains(&path.split('?').next().unwrap_or(path))
}

/// The path a host writes to or reads from: a second host's own tables, or the shared ones.
fn records_path(second: bool, path: &str) -> String {
    if second && owns(path) {
        path.replacen("kalshirust_", "kalshirust2_", 1)
    } else {
        path.to_string()
    }
}

#[derive(Clone)]
pub struct Supa {
    client: reqwest::Client,
    url: String,
    key: String,
    /// KALSHIRUST_RECORDS=2: this host records apart from the main bot and leaves market data to it.
    second: bool,
}

impl Supa {
    /// None when Supabase is not configured; the bot then runs without telemetry.
    pub fn from_env(client: &reqwest::Client) -> Option<Self> {
        let url = std::env::var("SUPABASE_URL").or_else(|_| std::env::var("NEXT_PUBLIC_SUPABASE_URL")).ok()?;
        let key = std::env::var("SUPABASE_SERVICE_ROLE_KEY").ok()?;
        if url.is_empty() || key.is_empty() {
            return None;
        }
        let second = std::env::var("KALSHIRUST_RECORDS").is_ok_and(|v| v.trim() == "2");
        Some(Self { client: client.clone(), url: url.trim_end_matches('/').to_string(), key, second })
    }

    fn req(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("{}/rest/v1/{}", self.url, records_path(self.second, path)))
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
        if rows.is_empty() || (self.second && !owns(table)) {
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
        if rows.is_empty() || (self.second && !owns(table)) {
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

    /// The HUD's settled strike crosses per window (close time, crosses), newest first, after filling in the latest windows.
    pub async fn window_chop(&self, limit: u32) -> Result<Vec<(i64, u32)>, String> {
        let r = self.req(reqwest::Method::POST, "rpc/kalshirust_chop_refresh").json(&serde_json::json!({ "p_days": 8 })).send().await.map_err(|e| e.to_string())?;
        if !r.status().is_success() {
            return Err(format!("refresh {}", r.status()));
        }
        let r = self.req(reqwest::Method::GET, &format!("kalshirust_window_chop?select=close_time,crosses&order=close_time.desc&limit={}", limit)).send().await.map_err(|e| e.to_string())?;
        if !r.status().is_success() {
            return Err(format!("read {}", r.status()));
        }
        let rows: Vec<Value> = r.json().await.map_err(|e| e.to_string())?;
        Ok(rows.iter().filter_map(|w| {
            let at = chrono::DateTime::parse_from_rfc3339(w["close_time"].as_str()?).ok()?.timestamp();
            Some((at, w["crosses"].as_u64()? as u32))
        }).collect())
    }

    /// Delete rows of `table` older than `ts` (RFC 3339).
    pub async fn delete_before(&self, table: &str, ts: &str) -> Result<(), String> {
        if self.second && !owns(table) {
            return Ok(());
        }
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
        if self.second {
            return;
        }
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
        if self.second && !owns(path) {
            return None;
        }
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

    /// This host's bet size set from the HUD (real_flat_dollars on its own config table). The outer None is a failed read,
    /// which leaves the current size alone; Some(None) is no size set; Some(Some(d)) is d dollars, 1 to 1000.
    pub async fn flat_dollars(&self) -> Option<Option<f64>> {
        let v: Value = self
            .req(reqwest::Method::GET, "kalshirust_config?id=eq.1&select=real_flat_dollars")
            .send()
            .await
            .ok()?
            .json()
            .await
            .ok()?;
        let d = v.get(0)?.get("real_flat_dollars")?;
        Some(d.as_f64().or_else(|| d.as_str().and_then(|s| s.parse().ok())).filter(|d| *d >= 1.0 && *d <= 1000.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_host_reads_and_writes_its_own_tables() {
        assert_eq!(records_path(true, "kalshirust_events"), "kalshirust2_events");
        assert_eq!(records_path(true, "kalshirust_config?id=eq.1&select=mode"), "kalshirust2_config?id=eq.1&select=mode");
        assert_eq!(records_path(true, "kalshirust_orders?status=eq.pending"), "kalshirust2_orders?status=eq.pending");
        assert_eq!(records_path(true, "kalshirust_combos?on_conflict=id"), "kalshirust2_combos?on_conflict=id");
    }

    #[test]
    fn market_data_and_the_main_host_keep_the_shared_tables() {
        assert_eq!(records_path(true, "kalshirust_ticks_1s"), "kalshirust_ticks_1s");
        assert_eq!(records_path(true, "kalshirust_combo_picks?hit=is.null"), "kalshirust_combo_picks?hit=is.null");
        assert_eq!(records_path(false, "kalshirust_events"), "kalshirust_events");
    }
}
