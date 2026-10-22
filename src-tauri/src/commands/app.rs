use serde::Serialize;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppVersion {
    pub name: &'static str,
    pub version: &'static str,
}

pub fn current_version() -> AppVersion {
    AppVersion {
        name: env!("CARGO_PKG_NAME"),
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
pub fn app_version() -> AppVersion {
    current_version()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_package_metadata() {
        let v = current_version();
        assert_eq!(v.name, "threshold-sql");
        assert_eq!(v.version, env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn serializes_camel_case() {
        let json = serde_json::to_value(current_version()).unwrap();
        assert!(json.get("name").is_some() && json.get("version").is_some());
    }
}
