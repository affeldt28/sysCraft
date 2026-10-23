use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Decision {
    pub id: u64,
    pub duration: String,
    pub origin: String,
    pub scenario: String,
    pub scope: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub value: String,
    #[serde(default)]
    pub simulated: bool,
    #[serde(default)]
    pub until: Option<String>,
}
impl Decision {
    pub fn valid(&self) -> bool {
        self.id <= 9_007_199_254_740_991
            && [
                (&self.duration, 100),
                (&self.origin, 100),
                (&self.scenario, 500),
                (&self.scope, 100),
                (&self.kind, 100),
                (&self.value, 200),
            ]
            .iter()
            .all(|(s, n)| s.len() <= *n && !s.chars().any(char::is_control))
            && self
                .until
                .as_ref()
                .is_none_or(|v| v.len() <= 100 && !v.chars().any(char::is_control))
    }
}
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Health {
    NotConfigured,
    Unavailable,
    Unauthorized,
    InvalidResponse,
    Reachable,
}
