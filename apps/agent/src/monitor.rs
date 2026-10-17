use serde_json::{Value, json};
use std::{
    sync::{Arc, RwLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use sysinfo::{Disks, Networks, System};

#[derive(Clone, Default)]
pub struct Monitor(pub Arc<RwLock<Option<Value>>>);
impl Monitor {
    pub fn start() -> Self {
        let monitor = Self::default();
        let target = monitor.clone();
        // Sampling has its own blocking worker; HTTP handlers only read cached data.
        tokio::task::spawn_blocking(move || {
            let mut system = System::new();
            system.refresh_cpu_all();
            let mut networks = Networks::new_with_refreshed_list();
            let mut disks = Disks::new_with_refreshed_list();
            let mut previous = Instant::now();
            loop {
                std::thread::sleep(Duration::from_secs(2));
                if Arc::strong_count(&target.0) == 1 {
                    break;
                }
                let elapsed = previous.elapsed().as_secs_f64();
                previous = Instant::now();
                system.refresh_cpu_usage();
                system.refresh_memory();
                networks.refresh(true);
                disks.refresh(true);
                let disk_rows: Vec<Value> = disks.iter().map(|disk| json!({
                    "device":disk.name().to_string_lossy(), "mount_point":disk.mount_point().to_string_lossy(),
                    "filesystem":disk.file_system().to_string_lossy(), "total_bytes":disk.total_space(),
                    "available_bytes":disk.available_space(), "used_bytes":disk.total_space().saturating_sub(disk.available_space()),
                })).collect();
                let root = disks
                    .iter()
                    .find(|disk| disk.mount_point() == std::path::Path::new("/"));
                let (rx, tx) = networks
                    .iter()
                    .filter(|(name, _)| !name.starts_with("lo"))
                    .fold((0_u64, 0_u64), |(rx, tx), (_, net)| {
                        (
                            rx.saturating_add(net.received()),
                            tx.saturating_add(net.transmitted()),
                        )
                    });
                let timestamp = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64;
                let data = json!({
                    "info": {"hostname":System::host_name(), "os":System::long_os_version(), "kernel":System::kernel_version(),
                        "architecture":std::env::consts::ARCH, "cpu_model":system.cpus().first().map(|cpu|cpu.brand()), "logical_cpus":system.cpus().len(),
                        "total_memory_bytes":system.total_memory(), "available_memory_bytes":system.available_memory(), "uptime_seconds":System::uptime(), "agent_version":env!("CARGO_PKG_VERSION")},
                    "metrics":{"timestamp":timestamp,"cpu_percent":if sysinfo::IS_SUPPORTED_SYSTEM {Some(f64::from(system.global_cpu_usage()))}else{None},
                        "memory_percent":percent(system.total_memory().saturating_sub(system.available_memory()),system.total_memory()),
                        "memory_used_bytes":system.total_memory().saturating_sub(system.available_memory()), "memory_total_bytes":system.total_memory(),
                        "disk_percent":root.and_then(|disk|percent(disk.total_space().saturating_sub(disk.available_space()),disk.total_space())),
                        "network_rx_bytes_per_second":rx as f64 / elapsed,"network_tx_bytes_per_second":tx as f64 / elapsed},
                    "disks":disk_rows,
                });
                if let Ok(mut cached) = target.0.write() {
                    *cached = Some(data);
                }
            }
        });
        monitor
    }
    pub fn read(&self, field: &str) -> Option<Value> {
        self.0.read().ok()?.as_ref()?.get(field).cloned()
    }
}
pub fn percent(used: u64, total: u64) -> Option<f64> {
    (total > 0).then(|| (used as f64 / total as f64 * 100.0).clamp(0.0, 100.0))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn handles_missing_and_overflowed_measurements() {
        assert_eq!(percent(1, 0), None);
        assert_eq!(percent(1, 4), Some(25.0));
        assert_eq!(percent(5, 4), Some(100.0));
    }
}
