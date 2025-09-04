use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::fs;
use vtracer::{convert_image_to_svg, ColorMode, Config, Hierarchical};

#[derive(Debug, Serialize, Deserialize)]
struct ConversionConfig {
    color_mode: String,        // "color" | "bw"
    hierarchical: String,      // "stacked" | "cutout"
    mode: String,              // "pixel" | "polygon" | "spline" (kept for UI; ignored here)
    filter_speckle: i32,
    color_precision: i32,
    layer_difference: i32,
    corner_threshold: i32,
    length_threshold: f64,
    max_iterations: i32,
    splice_threshold: i32,
    path_precision: Option<u32>,
}

impl Default for ConversionConfig {
    fn default() -> Self {
        Self {
            color_mode: "color".to_string(),
            hierarchical: "stacked".to_string(),
            mode: "spline".to_string(), // not used here, vtracer defaults to spline
            filter_speckle: 4,
            color_precision: 6,
            layer_difference: 16,
            corner_threshold: 60,
            length_threshold: 4.0,
            max_iterations: 10,
            splice_threshold: 45,
            path_precision: Some(2),
        }
    }
}

#[tauri::command]
async fn convert_to_svg(
    image_data: String,
    config: Option<ConversionConfig>,
) -> Result<String, String> {
    let config = config.unwrap_or_default();

    // Ensure temp dir exists
    let temp_dir = std::env::temp_dir().join("svg-forge-temp");
    fs::create_dir_all(&temp_dir).map_err(|e| format!("Failed to create temp dir: {}", e))?;

    // Unique filename
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| format!("Time error: {}", e))?
        .as_millis();

    // Pick extension from data URI
    let lower = image_data.to_ascii_lowercase();
    let ext = if lower.contains("image/png") {
        "png"
    } else if lower.contains("image/jpeg") || lower.contains("image/jpg") {
        "jpg"
    } else if lower.contains("image/webp") {
        "webp"
    } else if lower.contains("image/bmp") {
        "bmp"
    } else {
        "png"
    };

    // Extract base64 payload
    let b64 = if let Some(idx) = image_data.find("base64,") {
        &image_data[idx + 7..]
    } else {
        image_data.as_str()
    };

    let bytes = STANDARD
        .decode(b64)
        .map_err(|e| format!("Failed to decode base64: {}", e))?;

    let input_path = temp_dir.join(format!("input_{}.{}", ts, ext));
    let output_path = temp_dir.join(format!("output_{}.svg", ts));

    fs::write(&input_path, bytes).map_err(|e| format!("Failed to write temp image: {}", e))?;

    // Map user config to vtracer enums
    let color_mode = match config.color_mode.as_str() {
        "bw" => ColorMode::Binary,
        _ => ColorMode::Color,
    };
    let hierarchical = match config.hierarchical.as_str() {
        "cutout" => Hierarchical::Cutout,
        _ => Hierarchical::Stacked,
    };

    // Start from defaults (keeps default mode = spline) and set other fields
    let mut vtracer_config = Config::default();
    vtracer_config.color_mode = color_mode;
    vtracer_config.hierarchical = hierarchical;
    vtracer_config.filter_speckle = config.filter_speckle as usize;
    vtracer_config.color_precision = config.color_precision;
    vtracer_config.layer_difference = config.layer_difference;
    vtracer_config.corner_threshold = config.corner_threshold;
    vtracer_config.length_threshold = config.length_threshold;
    vtracer_config.max_iterations = config.max_iterations as usize;
    vtracer_config.splice_threshold = config.splice_threshold;
    vtracer_config.path_precision = config.path_precision;

    convert_image_to_svg(&input_path, &output_path, vtracer_config)
        .map_err(|e| format!("Conversion failed: {}", e))?;

    let svg_content = fs::read_to_string(&output_path)
        .map_err(|e| format!("Failed to read SVG: {}", e))?;

    // Cleanup
    let _ = fs::remove_file(&input_path);
    let _ = fs::remove_file(&output_path);

    Ok(svg_content)
}

#[tauri::command]
async fn save_svg(svg_content: String, file_path: String) -> Result<(), String> {
    fs::write(&file_path, svg_content).map_err(|e| format!("Failed to save file: {}", e))?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![convert_to_svg, save_svg])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}