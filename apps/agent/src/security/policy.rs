use crate::error::ApiError;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub name: String,
    pub remediation: bool,
    pub appsec: String,
    pub failure_policy: String,
    pub trusted_proxy_networks: Vec<String>,
    #[serde(default)]
    pub remediation_exclusions: Vec<String>,
    #[serde(default)]
    pub detection_allowlist: Vec<String>,
    #[serde(default)]
    pub administration_networks: Vec<String>,
    #[serde(default)]
    pub route_allowlist: Vec<String>,
    #[serde(default)]
    pub secure_headers: bool,
    #[serde(default)]
    pub rate_average: u32,
    #[serde(default)]
    pub rate_burst: u32,
}
impl Policy {
    pub fn validate(&self) -> Result<(), ApiError> {
        if self.name.is_empty()
            || self.name.len() > 100
            || !["disabled", "blocking"].contains(&self.appsec.as_str())
            || !["open", "closed"].contains(&self.failure_policy.as_str())
            || self.trusted_proxy_networks.len() > 100
        {
            return Err(ApiError::Validation);
        }
        let mut nets = vec![];
        for value in &self.trusted_proxy_networks {
            let net = value
                .parse::<ipnet::IpNet>()
                .map_err(|_| ApiError::Validation)?;
            if net.addr().to_canonical() != net.addr()
                || net.prefix_len() == 0
                || net.trunc().to_string() != *value
                || nets
                    .iter()
                    .any(|n: &ipnet::IpNet| n.contains(&net.addr()) || net.contains(&n.addr()))
            {
                return Err(ApiError::Validation);
            }
            nets.push(net);
        }
        if self.appsec == "blocking" && !self.remediation {
            return Err(ApiError::Validation);
        }
        for values in [
            &self.remediation_exclusions,
            &self.detection_allowlist,
            &self.administration_networks,
            &self.route_allowlist,
        ] {
            validate_networks(values)?;
        }
        if self.rate_average > 10000
            || self.rate_burst > 20000
            || (self.rate_average > 0 && self.rate_burst < self.rate_average)
        {
            return Err(ApiError::Validation);
        }
        Ok(())
    }
    pub fn middleware(&self, server: &str) -> Result<Value, ApiError> {
        self.validate()?;
        let host = crate::hosting::label_name(server, "security");
        let mut value = json!({"http":{"middlewares":{"syscraft-security":{"plugin":{"syscraftcrowdsec":{
         "clientTrustedIPs":self.remediation_exclusions,"enabled":true,"logLevel":"ERROR","crowdsecMode":"stream","crowdsecLapiHost":format!("{host}:8080"),
         "crowdsecLapiKeyFile":"/var/lib/traefik/syscraft-bouncer.key","forwardedHeadersTrustedIPs":self.trusted_proxy_networks,
         "streamStartupBlock":self.failure_policy=="closed","updateIntervalSeconds":10,"updateMaxFailure":if self.failure_policy=="closed"{0}else{-1},
         "crowdsecAppsecEnabled":self.appsec=="blocking","crowdsecAppsecHost":format!("{host}:7422"),
         "crowdsecAppsecFailureBlock":self.failure_policy=="closed","crowdsecAppsecUnreachableBlock":self.failure_policy=="closed",
         "crowdsecAppsecUnreadableBodyBlock":true,"crowdsecAppsecBodyLimit":10485760
        }}}}}});
        if self.secure_headers {
            value["http"]["middlewares"]["syscraft-headers"] = json!({"headers":{"contentTypeNosniff":true,"customFrameOptionsValue":"SAMEORIGIN","referrerPolicy":"strict-origin-when-cross-origin"}});
        }
        if self.rate_average > 0 {
            value["http"]["middlewares"]["syscraft-rate"] =
                json!({"rateLimit":{"average":self.rate_average,"burst":self.rate_burst}});
            if !self.trusted_proxy_networks.is_empty() {
                value["http"]["middlewares"]["syscraft-rate"]["rateLimit"]["sourceCriterion"] =
                    json!({"ipStrategy":{"excludedIPs":self.trusted_proxy_networks}});
            }
        }
        if !self.route_allowlist.is_empty() {
            value["http"]["middlewares"]["syscraft-route-allowlist"] = json!({"ipAllowList":{"sourceRange":self.route_allowlist,"ipStrategy":{"excludedIPs":self.trusted_proxy_networks}}});
        }
        Ok(value)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Configuration {
    pub policy: Policy,
    pub revision: u32,
    pub exclusions: Vec<String>,
    pub protected_sites: Vec<String>,
    pub protect_all: bool,
}
pub const PLUGIN_MODULE: &str = "github.com/maxlerebourg/crowdsec-bouncer-traefik-plugin";
pub const PLUGIN_VERSION: &str = "v1.7.1";

pub fn network(value: &str) -> Result<ipnet::IpNet, ApiError> {
    if let Ok(ip) = value.parse::<std::net::IpAddr>() {
        return Ok(ipnet::IpNet::from(ip));
    }
    value
        .parse::<ipnet::IpNet>()
        .map_err(|_| ApiError::Validation)
}
fn validate_networks(values: &[String]) -> Result<(), ApiError> {
    if values.len() > 100 {
        return Err(ApiError::Validation);
    }
    let mut parsed = vec![];
    for value in values {
        let net = network(value)?;
        if net.prefix_len() == 0
            || super::management::normalize(value)? != *value
            || parsed
                .iter()
                .any(|n: &ipnet::IpNet| n.contains(&net.addr()) || net.contains(&n.addr()))
        {
            return Err(ApiError::Validation);
        }
        parsed.push(net);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_unsafe_trust_and_keeps_failure_policy_explicit() {
        let mut policy = Policy {
            name: "Standard".into(),
            remediation: true,
            appsec: "disabled".into(),
            failure_policy: "closed".into(),
            remediation_exclusions: vec![],
            detection_allowlist: vec![],
            administration_networks: vec![],
            route_allowlist: vec![],
            secure_headers: false,
            rate_average: 0,
            rate_burst: 0,
            trusted_proxy_networks: vec!["0.0.0.0/0".into()],
        };
        assert!(policy.validate().is_err());
        policy.trusted_proxy_networks = vec!["::ffff:0:0/96".into()];
        assert!(policy.validate().is_err());
        policy.trusted_proxy_networks = vec![];
        let value = policy.middleware("server").unwrap();
        assert_eq!(
            value["http"]["middlewares"]["syscraft-security"]["plugin"]["syscraftcrowdsec"]["updateMaxFailure"],
            0
        );
        assert!(!value.to_string().contains("bouncer_key"));
        policy.trusted_proxy_networks = vec!["198.51.100.0/24".into()];
        policy.rate_average = 100;
        policy.rate_burst = 200;
        let value = policy.middleware("server").unwrap();
        assert_eq!(
            value["http"]["middlewares"]["syscraft-rate"]["rateLimit"]["sourceCriterion"]["ipStrategy"]
                ["excludedIPs"],
            json!(["198.51.100.0/24"])
        );
    }
}
