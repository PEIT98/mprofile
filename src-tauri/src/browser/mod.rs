// Browser profile detection module
// Supports Chrome and Edge (Chromium-based browsers)

pub mod chromium;

use serde::{Deserialize, Serialize};

/// Represents a browser type
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum BrowserType {
    Chrome,
    Edge,
}

impl BrowserType {
    #[allow(dead_code)]
    pub fn display_name(&self) -> &str {
        match self {
            BrowserType::Chrome => "Chrome",
            BrowserType::Edge => "Edge",
        }
    }
}

/// Represents a browser profile
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserProfile {
    pub id: String,
    pub name: String,
    pub browser: BrowserType,
    pub user_email: Option<String>,
    pub avatar_icon: Option<String>,
    pub path: String,
}

/// Detect all profiles from all supported browsers
pub fn detect_all_profiles() -> Vec<BrowserProfile> {
    let mut profiles = Vec::new();

    // Detect Chrome profiles
    if let Some(chrome_profiles) = chromium::detect_profiles(BrowserType::Chrome) {
        profiles.extend(chrome_profiles);
    }

    // Detect Edge profiles
    if let Some(edge_profiles) = chromium::detect_profiles(BrowserType::Edge) {
        profiles.extend(edge_profiles);
    }

    profiles
}
