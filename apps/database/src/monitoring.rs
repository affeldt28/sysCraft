//! Cheap samples; absent engine counters remain null, never synthetic zeroes.
use crate::{DatabaseError, client::Client};
use serde::Serialize;
use sqlx::Row;
#[derive(Debug, Serialize)]
pub struct Metrics {
    pub uptime_seconds: Option<f64>,
    pub active_connections: i64,
    pub maximum_connections: i64,
    pub database_bytes: Option<i64>,
    pub transactions: Option<i64>,
    pub slow_queries: Option<i64>,
}
impl Client {
    pub async fn metrics(&mut self) -> Result<Metrics, DatabaseError> {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            match self {
                Client::Postgres(c) => {
                    let row = sqlx::query("SELECT EXTRACT(EPOCH FROM now()-pg_postmaster_start_time())::float8 AS uptime, (SELECT count(*) FROM pg_stat_activity)::int8 AS connections, current_setting('max_connections')::int8 AS maximum, (SELECT sum(xact_commit+xact_rollback)::int8 FROM pg_stat_database) AS transactions")
                        .fetch_one(&mut **c).await.map_err(DatabaseError::from)?;
                    Ok(Metrics { uptime_seconds: row.try_get("uptime").map_err(DatabaseError::from)?, active_connections: row.try_get("connections").map_err(DatabaseError::from)?, maximum_connections: row.try_get("maximum").map_err(DatabaseError::from)?, database_bytes: None, transactions: row.try_get("transactions").map_err(DatabaseError::from)?, slow_queries: None })
                }
                Client::Mariadb(c) => {
                    let rows = sqlx::query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Slow_queries')")
                        .fetch_all(&mut **c).await.map_err(DatabaseError::from)?;
                    let mut values = std::collections::BTreeMap::new();
                    for row in rows {
                        let key: String = row.try_get(0).map_err(DatabaseError::from)?;
                        let val: String = row.try_get(1).map_err(DatabaseError::from)?;
                        values.insert(
                            key,
                            val.parse::<i64>().map_err(|_| DatabaseError::Unavailable)?,
                        );
                    }
                    let maximum: i64 = sqlx::query_scalar("SELECT CAST(@@max_connections AS SIGNED)").fetch_one(&mut **c).await.map_err(DatabaseError::from)?;
                    Ok(Metrics { uptime_seconds: values.get("Uptime").map(|v| *v as f64), active_connections: *values.get("Threads_connected").ok_or(DatabaseError::Unavailable)?, maximum_connections: maximum, database_bytes: None, transactions: None, slow_queries: values.get("Slow_queries").copied() })
                }
            }
        }).await.map_err(|_| DatabaseError::Timeout)?
    }
}
